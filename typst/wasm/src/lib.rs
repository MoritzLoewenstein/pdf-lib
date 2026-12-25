//! In-memory Typst compiler for pdf-lib.

use std::collections::HashMap;
use std::sync::LazyLock;

use comemo::Track;
use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::engine::{Engine, Route, Sink, Traced};
use typst::foundations::{
    Bytes, Content, Datetime, Duration, NativeElement, Packed, SequenceElem, StyleChain, Styles,
    Target, TargetElem,
};
use typst::introspection::EmptyIntrospector;
use typst::layout::{Abs, Axes, BlockElem, Point, Region};
use typst::model::{ParElem, PdfMarkerTag};
use typst::text::FontVariant;
use typst::text::{
    BottomEdge, Font, FontBook, FontFamily, FontList, FontStyle, FontWeight, TextElem, TextSize,
    TopEdge,
};
use typst::{Library, World};
use typst_layout::PagedDocument;
use typst_library as typst;
use typst_pdf::PdfOptions;
use typst_syntax::{FileId, RootedPath, Source, Span, VirtualPath, VirtualRoot};
use typst_utils::{LazyHash, Protected};
#[cfg(target_arch = "wasm32")]
use {
    js_sys::{Array, ArrayTuple, Error, JsString, Uint8Array},
    serde_json::{Value, json},
    std::fmt::Write,
    typst::diag::Severity,
    wasm_bindgen::prelude::*,
};

mod direct;

/// Drop cross-document memoization without reloading WASM or the font book.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn clear_layout_cache() {
    comemo::evict(0);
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

// Typst's layout() sees the available region, not the final size of a
// breakable block. Paint behind each finished fragment without reflowing it.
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

static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(direct::library);
static MAIN: LazyLock<FileId> = LazyLock::new(|| {
    RootedPath::new(
        VirtualRoot::Project,
        VirtualPath::new("/document.json").unwrap(),
    )
    .intern()
});

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Compiler {
    fonts: Vec<Font>,
    book: LazyHash<FontBook>,
}

#[cfg(target_arch = "wasm32")]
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
    pub fn with_fonts(&self, supplied: Array<Uint8Array>) -> Self {
        let fonts: Vec<_> = supplied
            .iter()
            .flat_map(|bytes| Font::iter(Bytes::new(bytes.to_vec())))
            .chain(self.fonts.iter().cloned())
            .collect();
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Self { fonts, book }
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

struct Job<'a> {
    compiler: &'a Compiler,
    files: HashMap<String, Bytes>,
}

impl Job<'_> {
    fn lookup(&self, id: FileId) -> FileResult<&Bytes> {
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
    fn export(
        &self,
        document: PagedDocument,
        mut warnings: ecow::EcoVec<SourceDiagnostic>,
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

    fn note(&self, message: impl ToString, kind: &str, summary: &mut String) -> Value {
        let message = message.to_string();
        let _ = write!(summary, "\n{kind}: {message}");
        json!({"message": message})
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
                let mut entry = self.note(&d.message, severity, summary);
                entry["code"] = if d.message.starts_with("Skipping zero-height body node at ") {
                    "empty-body-node".into()
                } else {
                    format!("typst-{severity}").into()
                };
                entry["hints"] = d
                    .hints
                    .iter()
                    .map(|h| self.note(&h.v, "hint", summary))
                    .collect();
                entry["trace"] = d
                    .trace
                    .iter()
                    .map(|t| self.note(&t.v, "help", summary))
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

    fn source(&self, _id: FileId) -> FileResult<Source> {
        Err(FileError::AccessDenied)
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        Ok(self.lookup(id)?.clone())
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.compiler.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}
