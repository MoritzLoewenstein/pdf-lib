//! In-memory Typst compiler for pdf-lib.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::{LazyLock, OnceLock};

use js_sys::{Array, ArrayTuple, Date, Error, JsString, Uint8Array};
use typst::comemo::Track;
use typst::diag::{FileError, FileResult, Severity, SourceDiagnostic};
use typst::engine::Sink;
use typst::foundations::{Bytes, Context, Datetime, Duration, LocatableSelector, Scope};
use typst::introspection::{EmptyIntrospector, Introspector};
use typst::routines::SpanMode;
use typst::syntax::{
    DiagSpan, FileId, RootedPath, Source, Span, SyntaxMode, VirtualPath, VirtualRoot,
};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;
use wasm_bindgen::prelude::*;

static LIBRARY: LazyLock<LazyHash<Library>> =
    LazyLock::new(|| LazyHash::new(Library::builder([typst_pdf::FORMAT]).build()));
static MAIN: LazyLock<FileId> = LazyLock::new(|| {
    RootedPath::new(VirtualRoot::Project, VirtualPath::new("/main.typ").unwrap()).intern()
});

#[wasm_bindgen]
pub struct Compiler {
    fonts: Vec<Font>,
    book: LazyHash<FontBook>,
}

#[wasm_bindgen]
impl Compiler {
    #[wasm_bindgen(constructor)]
    pub fn new(fonts: Array<Uint8Array>) -> Self {
        let fonts: Vec<_> = fonts
            .iter()
            .flat_map(|bytes| Font::iter(Bytes::new(bytes.to_vec())))
            .collect();
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Self { fonts, book }
    }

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
        // Typst's memoization is shared across jobs. Keep recent entries only.
        typst::comemo::evict(10);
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

    fn compile(&self, selector: Option<&str>) -> Result<JsValue, JsValue> {
        let compiled = typst::compile::<PagedDocument>(self);
        let document = compiled
            .output
            .map_err(|errors| self.diagnostics(&errors, &compiled.warnings))?;
        let Some(selector) = selector else {
            let exported = typst_pdf::pdf(&document, &PdfOptions::default());
            let pdf = exported.output.map_err(|errors| {
                let mut warnings = compiled.warnings;
                warnings.extend(exported.warnings);
                self.diagnostics(&errors, &warnings)
            })?;
            return Ok(Uint8Array::from(pdf.as_slice()).into());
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

    fn location(&self, span: impl Into<DiagSpan>) -> String {
        let span = span.into();
        let Some(id) = span.id() else {
            return String::new();
        };
        let path = id.vpath().get_with_slash();
        self.range(span)
            .and_then(|range| {
                self.source(id)
                    .ok()?
                    .lines()
                    .byte_to_line_column(range.start)
            })
            .map_or_else(
                || format!("{path}: "),
                |(line, column)| format!("{path}:{}:{}: ", line + 1, column + 1),
            )
    }

    fn diagnostics(&self, errors: &[SourceDiagnostic], warnings: &[SourceDiagnostic]) -> Error {
        let mut message = String::from("Typst compilation failed:");
        for diagnostic in errors.iter().chain(warnings) {
            let severity = match diagnostic.severity {
                Severity::Error => "error",
                Severity::Warning => "warning",
            };
            let _ = write!(
                message,
                "\n{}{severity}: {}",
                self.location(diagnostic.span),
                diagnostic.message
            );
            for hint in &diagnostic.hints {
                let _ = write!(message, "\n{}hint: {}", self.location(hint.span), hint.v);
            }
            for tracepoint in &diagnostic.trace {
                let _ = write!(
                    message,
                    "\n{}help: {}",
                    self.location(tracepoint.span),
                    tracepoint.v
                );
            }
        }
        Error::new(&message)
    }
}

fn eval_selector(world: &Job, selector: &str) -> Result<LocatableSelector, Error> {
    typst_eval::eval_string(
        (world as &dyn World).track(),
        world.library(),
        Sink::new().track_mut(),
        EmptyIntrospector.track(),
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
