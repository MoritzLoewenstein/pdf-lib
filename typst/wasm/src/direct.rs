//! Literal flow documents shared by the browser and the native worker.
use super::*;
use serde::Deserialize;
use typst::diag::{SourceResult, Warned};
use typst::foundations::{OneOrMultiple, Smart::Custom};
use typst::layout::{BlockBody, Em, Margin, PageElem, PagebreakElem, Sides, VElem};
use typst::model::DocumentElem;
use typst::text::LinebreakElem;
use typst::visualize::Color;

// The worker also accepts source documents. The standalone WASM needs only
// paged show rules, never HTML, string evaluation or user closures.
#[cfg(target_arch = "wasm32")]
pub(super) fn library() -> LazyHash<Library> {
    use typst::{LibraryBuilder, foundations::NativeRuleMap, routines::Routines};
    static ROUTINES: Routines = Routines {
        rules: || {
            let mut rules = NativeRuleMap::new();
            typst_layout::register(&mut rules);
            rules
        },
        realize: typst_realize::realize,
        layout_frame: typst_layout::layout_frame,
        eval_string: |_, _, _, _, _, _, _, _, _, _| {
            typst::diag::bail!(Span::detached(), "No source evaluation")
        },
        eval_closure: |_, _, _, _, _, _, _, _, _, _| {
            typst::diag::bail!(Span::detached(), "No closure evaluation")
        },
        html_mathml_body: |_, _| None,
        html_span_filled: |body, _| body,
    };
    LazyHash::new(LibraryBuilder::from_routines(&ROUTINES, [typst_pdf::FORMAT]).build())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    size: [f64; 2],
    margins: [f64; 4],
    fill: [u8; 4],
    title: Option<String>,
    author: Option<String>,
    body: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Item {
    Break {
        weak: bool,
    },
    Text {
        text: String,
        width: Option<f64>,
        gap: f64,
        size: f64,
        factor: f64,
        bold: bool,
        italic: bool,
        color: [u8; 4],
    },
}

fn color([r, g, b, a]: [u8; 4]) -> Color {
    Color::from_u8(r, g, b, a)
}

impl Document {
    fn content(self) -> SourceResult<Content> {
        let [w, h] = self.size;
        let [left, top, right, bottom] = self.margins;
        if w > 14400.
            || h > 14400.
            || left + right >= w
            || top + bottom >= h
            || self.margins.iter().any(|v| *v < 0.)
        {
            typst::diag::bail!(Span::detached(), "Page margins leave no body space");
        }
        let mut page = Styles::new();
        page.set(PageElem::width, Custom(Abs::pt(w).into()));
        page.set(PageElem::height, Custom(Abs::pt(h).into()));
        page.set(
            PageElem::margin,
            Custom(Margin {
                sides: Sides::new(left, top, right, bottom)
                    .map(|v| Some(Custom(Abs::pt(v).into()))),
                two_sided: Some(false),
            }),
        );
        page.set(PageElem::fill, Custom(Some(color(self.fill).into())));
        if let Some(title) = self.title {
            page.set(DocumentElem::title, Some(TextElem::packed(title)));
        }
        if let Some(author) = self.author {
            page.set(DocumentElem::author, OneOrMultiple(vec![author.into()]));
        }
        page.set(
            TextElem::font,
            FontList(vec![FontFamily::new("Source Sans 3")]),
        );
        page.set(BlockElem::above, Custom(Abs::zero().into()));
        page.set(BlockElem::below, Custom(Abs::zero().into()));
        let mut children = Vec::with_capacity(self.body.len());
        for item in self.body {
            match item {
                Item::Break { weak } => children.push(PagebreakElem::new().with_weak(weak).pack()),
                Item::Text {
                    text,
                    width,
                    gap,
                    size,
                    factor,
                    bold,
                    italic,
                    color: fill,
                } => {
                    if size <= 0.
                        || factor < 1.
                        || factor * size > h
                        || gap < 0.
                        || width.is_some_and(|v| v <= 0. || v > w)
                    {
                        typst::diag::bail!(Span::detached(), "Invalid text dimensions");
                    }
                    if gap != 0. {
                        children.push(VElem::new(Abs::pt(gap).into()).with_weak(true).pack());
                    }
                    let mut styles = Styles::new();
                    styles.set(TextElem::size, TextSize(Abs::pt(size).into()));
                    styles.set(TextElem::fill, color(fill).into());
                    if bold {
                        styles.set(TextElem::weight, FontWeight::BOLD);
                    }
                    if italic {
                        styles.set(TextElem::style, FontStyle::Italic);
                    }
                    // Match bundledEdges: center the Source Sans box on the line.
                    styles.set(
                        TextElem::top_edge,
                        TopEdge::Length(Em::new(factor / 2. + 0.312).into()),
                    );
                    styles.set(
                        TextElem::bottom_edge,
                        BottomEdge::Length(Em::new(0.312 - factor / 2.).into()),
                    );
                    let mut lines = vec![];
                    for line in text.split('\n') {
                        if !lines.is_empty() {
                            lines.push(LinebreakElem::new().pack());
                        }
                        lines.push(TextElem::packed(line));
                    }
                    let par = ParElem::new(Content::sequence(lines).styled_with_map(styles))
                        .with_spacing(Abs::zero().into())
                        .with_leading(Abs::zero().into())
                        .pack();
                    let mut block = BlockElem::new().with_body(Some(BlockBody::Content(par)));
                    if let Some(width) = width {
                        block = block.with_width(Custom(Abs::pt(width).into()));
                    }
                    children.push(block.pack());
                }
            }
        }
        Ok(Content::sequence(children).styled_with_map(page))
    }
}

impl Job<'_> {
    pub(super) fn direct(&self, json: &str) -> Warned<SourceResult<PagedDocument>> {
        let mut sink = Sink::new();
        let output = (|| {
            let Ok(doc) = serde_json::from_str::<Document>(json) else {
                typst::diag::bail!(Span::detached(), "Invalid flow document");
            };
            let content = doc.content()?;
            let traced = Traced::default();
            // Literal paragraphs have no references or contextual callbacks,
            // so a single layout pass is sufficient.
            let mut engine = Engine {
                world: (self as &dyn World).track(),
                library: &LIBRARY,
                introspector: Protected::new(EmptyIntrospector.track()),
                traced: traced.track(),
                sink: sink.track_mut(),
                route: Route::default(),
            };
            let target = TargetElem::target.set(Target::Paged).wrap();
            let base = StyleChain::new(&LIBRARY.styles);
            let styles = base.chain(&target);
            let document = typst_layout::layout_document(&mut engine, &content, styles)?;
            let delayed = sink.delayed();
            if delayed.is_empty() {
                Ok(document)
            } else {
                Err(delayed)
            }
        })();
        Warned {
            output,
            warnings: sink.warnings(),
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Compiler {
    pub fn render(&self, json: &str) -> Result<JsValue, JsValue> {
        let job = Job {
            compiler: self,
            files: HashMap::new(),
            timestamp: Date::now(),
        };
        let compiled = job.direct(json);
        let result = compiled
            .output
            .map_err(|errors| job.diagnostics(&errors, &compiled.warnings).into())
            .and_then(|doc| job.export(doc, compiled.warnings));
        typst::comemo::evict(4);
        result
    }
}
