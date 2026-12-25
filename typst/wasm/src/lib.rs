//! In-memory Typst compiler for pdf-lib.

use std::collections::HashMap;
use std::sync::{LazyLock, OnceLock};

#[cfg(not(all(target_arch = "wasm32", feature = "direct-wasm")))]
use typst::LibraryExt;
use typst::comemo::Track;
use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::engine::{Engine, Route, Sink, Traced};
use typst::foundations::{
    Bytes, Content, Datetime, Duration, NativeElement, Packed, SequenceElem, StyleChain, Styles,
    Target, TargetElem,
};
use typst::introspection::EmptyIntrospector;
use typst::layout::{Abs, Axes, BlockElem, Point, Region};
use typst::model::{ParElem, PdfMarkerTag};
use typst::syntax::{FileId, RootedPath, Source, Span, VirtualPath, VirtualRoot};
use typst::text::{
    BottomEdge, Font, FontBook, FontFamily, FontList, FontStyle, FontWeight, TextElem, TextSize,
    TopEdge,
};
use typst::utils::{LazyHash, Protected};
use typst::{Library, World};
#[cfg(all(target_arch = "wasm32", not(feature = "direct-wasm")))]
use typst::{
    foundations::{Context, LocatableSelector, Scope},
    introspection::Introspector,
    routines::SpanMode,
    syntax::SyntaxMode,
};
use typst::{
    introspection::{Location, Locator, LocatorLink},
    layout::Size,
    text::{BottomEdgeMetric, FontVariant, TopEdgeMetric},
};
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;
#[cfg(target_arch = "wasm32")]
use {
    js_sys::{Array, ArrayTuple, Date, Error, JsString, Uint8Array},
    serde_json::{Value, json},
    std::fmt::Write,
    typst::{WorldExt, diag::Severity, syntax::DiagSpan},
    wasm_bindgen::prelude::*,
};

#[cfg(any(not(target_arch = "wasm32"), feature = "direct-wasm"))]
mod direct;

/// Drop cross-document memoization without reloading WASM or the font book.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn clear_layout_cache() {
    typst::comemo::evict(0);
}

#[cfg(not(target_arch = "wasm32"))]
pub mod worker;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance)]
    fn now() -> f64;
}

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static ALLOCATOR: talc::wasm::WasmDynamicTalc = talc::wasm::new_wasm_dynamic_allocator();

/// Apply the same PDF tag as Typst's outline to manually laid out entries.
#[typst::foundations::func]
fn pdf_lib_toc(body: Content) -> Content {
    PdfMarkerTag::Outline(body)
}

// Typst's layout() sees the available region, not the final size of a
// breakable block. Paint behind each finished fragment without reflowing it.
#[typst::foundations::func]
fn pdf_lib_background(paint: Content, body: Content) -> Content {
    let layers = Packed::new(SequenceElem::new(vec![paint, body]));
    BlockElem::multi_layouter(layers, |layers, engine, locator, styles, regions| {
        let mut locators = locator.split();
        let mut frames = typst_layout::layout_fragment(
            engine,
            &layers.children[1],
            locators.next(&"body"),
            styles,
            regions,
        )?;
        for (index, frame) in frames.iter_mut().enumerate() {
            if frame.width() <= Abs::zero() || frame.height() <= Abs::zero() {
                continue;
            }
            let region = Region::new(frame.size(), Axes::splat(true));
            let background = typst_layout::layout_frame(
                engine,
                &layers.children[0],
                locators.next(&index),
                styles,
                region,
            )?;
            frame.prepend_frame(Point::zero(), background);
        }
        Ok(frames)
    })
    .pack()
}

#[cfg(all(target_arch = "wasm32", feature = "direct-wasm"))]
static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(direct::library);
#[cfg(not(all(target_arch = "wasm32", feature = "direct-wasm")))]
static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(|| {
    let mut library = Library::builder([typst_pdf::FORMAT]).build();
    library.global.scope_mut().define_func::<pdf_lib_toc>();
    library
        .global
        .scope_mut()
        .define_func::<pdf_lib_background>();
    LazyHash::new(library)
});
static MAIN: LazyLock<FileId> = LazyLock::new(|| {
    RootedPath::new(VirtualRoot::Project, VirtualPath::new("/main.typ").unwrap()).intern()
});

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Compiler {
    fonts: Vec<Font>,
    book: LazyHash<FontBook>,
}

impl Compiler {
    fn from_bytes(faces: impl IntoIterator<Item = Vec<u8>>) -> Self {
        let fonts: Vec<_> = faces
            .into_iter()
            .flat_map(|bytes| Font::iter(Bytes::new(bytes)))
            .collect();
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Self { fonts, book }
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Compiler {
    #[wasm_bindgen(constructor)]
    pub fn new(fonts: Array<Uint8Array>) -> Self {
        Self::from_bytes(fonts.iter().map(|bytes| bytes.to_vec()))
    }

    /// Share immutable bundled faces, keeping document fonts first and local.
    #[cfg(feature = "direct-wasm")]
    pub fn with_fonts(&self, supplied: Array<Uint8Array>) -> Self {
        let fonts: Vec<_> = supplied
            .iter()
            .flat_map(|bytes| Font::iter(Bytes::new(bytes.to_vec())))
            .chain(self.fonts.iter().cloned())
            .collect();
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Self { fonts, book }
    }

    /// Interleaved width and height in points. Without a width, measure natural sizes.
    #[cfg(not(feature = "direct-wasm"))]
    pub fn measure_labels(
        &self,
        labels: Array<JsString>,
        family: &str,
        size: f64,
        bold: bool,
        italic: bool,
        width: Option<f64>,
        leading: f64,
    ) -> Result<Vec<f64>, JsValue> {
        let world = Job {
            compiler: self,
            files: HashMap::new(),
            timestamp: Date::now(),
        };
        world
            .measure(
                labels.iter().map(String::from),
                family,
                size,
                bold,
                italic,
                width,
                leading,
                false,
            )
            .map_err(|errors| world.diagnostics(&errors, &[]).into())
    }
}

#[comemo::memoize]
fn latin_plan(font: &typst::text::FontInstance) -> std::sync::Arc<rustybuzz::ShapePlan> {
    std::sync::Arc::new(rustybuzz::ShapePlan::new(
        font.rusty(),
        rustybuzz::Direction::LeftToRight,
        Some(rustybuzz::script::LATIN),
        Some(&"en".parse().unwrap()),
        &[],
    ))
}

fn shape_latin(font: &typst::text::FontInstance, label: &str) -> Option<rustybuzz::GlyphBuffer> {
    if label.is_empty()
        || label.trim() != label
        || !label
            .strip_suffix('…')
            .unwrap_or(label)
            .bytes()
            .all(|c| c.is_ascii_graphic() || c == b' ')
    {
        return None;
    }
    shape_latin_run(font, label)
}

fn shape_latin_run(
    font: &typst::text::FontInstance,
    label: &str,
) -> Option<rustybuzz::GlyphBuffer> {
    let mut buffer = rustybuzz::UnicodeBuffer::new();
    buffer.push_str(label);
    buffer.set_direction(rustybuzz::Direction::LeftToRight);
    buffer.set_language("en".parse().unwrap());
    buffer.set_script(rustybuzz::script::LATIN);
    let shaped = rustybuzz::shape_with_plan(font.rusty(), &latin_plan(font), buffer);
    shaped
        .glyph_infos()
        .iter()
        .all(|g| g.glyph_id != 0)
        .then_some(shaped)
}

fn latin_advance(font: &typst::text::FontInstance, size: Abs, label: &str) -> Option<Abs> {
    Some(
        shape_latin(font, label)?
            .glyph_positions()
            .iter()
            .map(|g| font.to_em(g.x_advance).at(size))
            .sum(),
    )
}

impl Job<'_> {
    fn measure(
        &self,
        labels: impl ExactSizeIterator<Item = String>,
        family: &str,
        size: f64,
        bold: bool,
        italic: bool,
        width: Option<f64>,
        leading: f64,
        hyphenate: bool,
    ) -> typst::diag::SourceResult<Vec<f64>> {
        let traced = Traced::default();
        let mut sink = Sink::new();
        let mut engine = Engine {
            world: (self as &dyn World).track(),
            library: &LIBRARY,
            introspector: Protected::new(EmptyIntrospector.track()),
            traced: traced.track(),
            sink: sink.track_mut(),
            route: Route::default(),
        };
        let mut props = Styles::new();
        props.set(TargetElem::target, Target::Paged);
        props.set(TextElem::font, FontList(vec![FontFamily::new(family)]));
        props.set(TextElem::size, TextSize(Abs::pt(size).into()));
        if hyphenate {
            props.set(TextElem::hyphenate, typst::foundations::Smart::Custom(true));
        }
        let variant = FontVariant {
            weight: if bold {
                FontWeight::BOLD
            } else {
                FontWeight::REGULAR
            },
            style: if italic {
                FontStyle::Italic
            } else {
                FontStyle::Normal
            },
            ..Default::default()
        };
        props.set(TextElem::weight, variant.weight);
        props.set(TextElem::style, variant.style);
        props.set(TextElem::top_edge, TopEdge::Metric(TopEdgeMetric::Ascender));
        props.set(
            TextElem::bottom_edge,
            BottomEdge::Metric(BottomEdgeMetric::Descender),
        );
        // Unbounded ASCII labels in the bundled family need shaping but no
        // paragraph, line breaking or frame. Keep Typst for all other input.
        let size = Abs::pt(size);
        let font = if width.is_none() {
            self.compiler
                .book
                .select(&family.to_lowercase(), variant)
                .map(|id| {
                    self.compiler.fonts[id]
                        .clone()
                        .instantiate(variant, size, &Default::default())
                })
        } else {
            None
        };
        let width = match width {
            Some(width) => {
                props.set(ParElem::leading, Abs::pt(leading).into());
                Abs::pt(width)
            }
            None => Abs::inf(),
        };
        let base = StyleChain::new(&LIBRARY.styles);
        let styles = base.chain(&props);
        let region = Region::new(Size::new(width, Abs::inf()), Axes::splat(false));
        let link = LocatorLink::measure(Location::new(1), Span::detached());
        let mut sizes = Vec::with_capacity(labels.len() * 2);
        for label in labels {
            if let Some(font) = &font
                && let Some(advance) = latin_advance(font, size, &label)
            {
                let metrics = font.metrics();
                let height = metrics.ascender.at(size) - metrics.descender.at(size);
                sizes.extend([advance.to_pt(), height.to_pt()]);
                continue;
            }
            let text = TextElem::packed(label);
            let frame = typst_layout::layout_frame(
                &mut engine,
                &text,
                Locator::link(&link),
                styles,
                region,
            )?;
            sizes.extend([frame.width().to_pt(), frame.height().to_pt()]);
        }
        Ok(sizes)
    }
}

#[cfg(all(target_arch = "wasm32", not(feature = "direct-wasm")))]
#[wasm_bindgen]
impl Compiler {
    pub fn compile(
        &self,
        source: String,
        files: Array<ArrayTuple<(JsString, Uint8Array)>>,
        selector: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let mut files: HashMap<String, VirtualFile> = files
            .iter()
            .map(|entry| {
                let (path, data) = entry.into_tuple();
                (
                    String::from(path),
                    VirtualFile::new(Bytes::new(data.to_vec())),
                )
            })
            .collect();
        files.insert(
            "/main.typ".into(),
            VirtualFile::new(Bytes::from_string(source)),
        );
        let world = Job {
            compiler: self,
            files,
            timestamp: Date::now(),
        };
        let result = world.compile(selector.as_deref());
        // Age shared assets by export rather than by every layout probe. Also
        // bound query-only workloads: retain at most four batches of four calls.
        thread_local! {
            static QUERIES: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };
        }
        if selector.is_none() || result.is_err() || QUERIES.get() == 3 {
            QUERIES.set(0);
            typst::comemo::evict(4);
        } else {
            QUERIES.set(QUERIES.get() + 1);
        }
        result
    }
}

struct VirtualFile {
    bytes: Bytes,
    source: OnceLock<FileResult<Source>>,
}

impl VirtualFile {
    fn new(bytes: Bytes) -> Self {
        Self {
            bytes,
            source: OnceLock::new(),
        }
    }
}

struct Job<'a> {
    compiler: &'a Compiler,
    files: HashMap<String, VirtualFile>,
    timestamp: f64,
}

impl Job<'_> {
    fn lookup(&self, id: FileId) -> FileResult<&VirtualFile> {
        let path = id.vpath().get_with_slash();
        if *id.root() != VirtualRoot::Project {
            return Err(FileError::AccessDenied);
        }
        self.files
            .get(path)
            .ok_or_else(|| FileError::NotFound(path.into()))
    }
}

#[cfg(target_arch = "wasm32")]
impl Job<'_> {
    #[cfg(not(feature = "direct-wasm"))]
    fn compile(&self, selector: Option<&str>) -> Result<JsValue, JsValue> {
        let compiled = typst::compile::<PagedDocument>(self);
        let document = compiled
            .output
            .map_err(|errors| self.diagnostics(&errors, &compiled.warnings))?;
        let Some(selector) = selector else {
            return self.export(document, compiled.warnings);
        };

        // Evaluate the selector just as Typst's CLI does, then read the value
        // fields from the already laid-out document (no second layout or PDF export).
        let selector = eval_selector(self, selector)?;
        let values: Vec<_> = document
            .introspector()
            .query(&selector.0)
            .iter()
            .filter_map(|element| element.get_by_name("value").ok())
            .collect();
        let json = serde_json::to_string(&values).map_err(|error| {
            Error::new(&format!("Failed to serialize Typst query result: {error}"))
        })?;
        js_sys::JSON::parse(&json)
    }

    fn export(
        &self,
        document: PagedDocument,
        mut warnings: typst::ecow::EcoVec<SourceDiagnostic>,
    ) -> Result<JsValue, JsValue> {
        let start = now();
        let exported = typst_pdf::pdf(&document, &PdfOptions::default());
        let export_ms = JsValue::from(now() - start);
        warnings.extend(exported.warnings);
        let pdf = exported.output.map_err(|errors| {
            let error = self.diagnostics(&errors, &warnings);
            let _ = js_sys::Reflect::set(&error, &"typstExportMs".into(), &export_ms);
            error
        })?;
        let bytes = Uint8Array::from(pdf.as_slice());
        Ok(Array::of4(
            bytes.as_ref(),
            &JsValue::from(document.pages().len()),
            &self.details(&[], &warnings, &mut String::new()),
            &export_ms,
        )
        .into())
    }

    fn note(
        &self,
        span: impl Into<DiagSpan>,
        message: impl ToString,
        kind: &str,
        summary: &mut String,
    ) -> Value {
        let message = message.to_string();
        let mut note = json!({"message": message});
        let span = span.into();
        let Some(id) = span.id() else {
            let _ = write!(summary, "\n{kind}: {message}");
            return note;
        };
        let path = id.vpath().get_with_slash();
        let _ = write!(summary, "\n{path}:");
        let mut source = json!({"file": path.to_string()});
        if let (Some(range), Ok(file)) = (self.range(span), self.source(id)) {
            if let Some((line, column)) = file.lines().byte_to_line_column(range.start) {
                let _ = write!(summary, "{}:{}:", line + 1, column + 1);
                source["line"] = (line + 1).into();
                source["column"] = (column + 1).into();
            }
            if let Some((line, column)) = file.lines().byte_to_line_column(range.end) {
                source["endLine"] = (line + 1).into();
                source["endColumn"] = (column + 1).into();
            }
        }
        let _ = write!(summary, " {kind}: {message}");
        note["source"] = source;
        note
    }

    fn details(
        &self,
        errors: &[SourceDiagnostic],
        warnings: &[SourceDiagnostic],
        summary: &mut String,
    ) -> JsValue {
        if errors.is_empty() && warnings.is_empty() {
            return Array::new().into();
        }
        let entries: Vec<_> = errors
            .iter()
            .chain(warnings)
            .map(|d| {
                let severity = match d.severity {
                    Severity::Error => "error",
                    Severity::Warning => "warning",
                };
                let mut entry = self.note(d.span, &d.message, severity, summary);
                entry["code"] = if d.message.starts_with("Skipping zero-height body node at ") {
                    "empty-body-node".into()
                } else {
                    format!("typst-{severity}").into()
                };
                entry["hints"] = d
                    .hints
                    .iter()
                    .map(|h| self.note(h.span, &h.v, "hint", summary))
                    .collect();
                entry["trace"] = d
                    .trace
                    .iter()
                    .map(|t| self.note(t.span, &t.v, "help", summary))
                    .collect();
                entry
            })
            .collect();
        js_sys::JSON::parse(&Value::Array(entries).to_string()).unwrap()
    }

    fn diagnostics(&self, errors: &[SourceDiagnostic], warnings: &[SourceDiagnostic]) -> Error {
        let mut message = String::from("Typst compilation failed:");
        let details = self.details(errors, warnings, &mut message);
        let error = Error::new(&message);
        let _ = js_sys::Reflect::set(&error, &"typstDiagnostics".into(), &details);
        error
    }
}

#[cfg(all(target_arch = "wasm32", not(feature = "direct-wasm")))]
fn eval_selector(world: &Job, selector: &str) -> Result<LocatableSelector, Error> {
    typst_eval::eval_string(
        (world as &dyn World).track(),
        world.library(),
        EmptyIntrospector.track(),
        Sink::new().track_mut(),
        Route::default().track(),
        Context::none().track(),
        selector,
        SpanMode::Uniform(Span::detached()),
        SyntaxMode::Code,
        Scope::default(),
    )
    .map_err(|errors| world.diagnostics(&errors, &[]))?
    .cast::<LocatableSelector>()
    .map_err(|error| Error::new(&format!("Invalid Typst selector: {}", error.message())))
}

impl World for Job<'_> {
    fn library(&self) -> &LazyHash<Library> {
        &LIBRARY
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.compiler.book
    }

    fn main(&self) -> FileId {
        *MAIN
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        let file = self.lookup(id)?;
        file.source
            .get_or_init(|| {
                let text = std::str::from_utf8(&file.bytes)?;
                Ok(Source::new(id, text.trim_start_matches('\u{feff}')))
            })
            .clone()
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        Ok(self.lookup(id)?.bytes.clone())
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.compiler.fonts.get(index).cloned()
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        let seconds = self.timestamp / 1000.0 + offset.map_or(0.0, |d| d.seconds());
        let date = time::OffsetDateTime::from_unix_timestamp(seconds.floor() as i64).ok()?;
        Datetime::from_ymd(date.year(), date.month() as u8, date.day())
    }

    #[cfg(target_arch = "wasm32")]
    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        let date = Date::new(&JsValue::from_f64(self.timestamp));
        if let Some(offset) = offset {
            let shifted = Date::new(&JsValue::from_f64(
                self.timestamp + offset.seconds() * 1000.0,
            ));
            Datetime::from_ymd(
                shifted.get_utc_full_year() as i32,
                (shifted.get_utc_month() + 1) as u8,
                shifted.get_utc_date() as u8,
            )
        } else {
            Datetime::from_ymd(
                date.get_full_year() as i32,
                (date.get_month() + 1) as u8,
                date.get_date() as u8,
            )
        }
    }
}
