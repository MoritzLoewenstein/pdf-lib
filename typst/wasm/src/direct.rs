//! Construct native Typst elements from placed nodes, without a source file.
use super::*;
use serde::Deserialize;
use typst::comemo::{Tracked, TrackedMut};
use typst::diag::{At, SourceResult, Warned};
use typst::foundations::{Args, Context, ContextElem, NativeFunc};
use typst::foundations::{Label, OneOrMultiple, Smart::Custom, Value};
use typst::introspection::{Introspector, Location, Locator, LocatorLink, MetadataElem};
use typst::layout::{
    AlignElem, Alignment, BlockBody, Corners, Em, Fr, Margin, PageElem, PagebreakElem, PlaceElem,
    Sides, Size, Sizing, VElem,
};
use typst::model::{Destination, DocumentElem, LinkElem, Url};
use typst::visualize::{Color, Stroke};

mod border;
mod grid;
mod image;
mod limit;
mod nodes;
mod references;
mod text;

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
    margins: [f64; 4],
    fill: [u8; 4],
    background: Option<image::Background>,
    title: Option<String>,
    author: Option<String>,
    lang: Option<String>,
    ua: bool,
    sections: Vec<Section>,
}

#[derive(Deserialize)]
struct Section {
    size: [f64; 2],
    explicit: bool,
    header: Option<Decoration>,
    footer: Option<Decoration>,
    closing: Option<Item>,
    end: Option<nodes::Node>,
    #[serde(default)]
    body: Vec<nodes::Node>,
    #[serde(default)]
    placed: Vec<Item>,
}

#[derive(Deserialize)]
struct Decoration {
    height: Option<f64>,
    gap: f64,
    #[serde(default)]
    nodes: Vec<nodes::Node>,
    #[serde(default)]
    items: Vec<Item>,
    #[serde(skip)]
    choices: Vec<Content>,
}

#[typst::foundations::func(contextual)]
fn decoration(
    engine: &mut Engine,
    context: Tracked<Context>,
    span: Span,
    choices: typst::foundations::Array,
) -> SourceResult<Content> {
    let page = context
        .location()
        .at(span)?
        .page(engine, span)
        .map_or(1, |n| n.get());
    choices
        .iter()
        .nth((page - 1).min(choices.len() - 1))
        .unwrap()
        .clone()
        .cast()
        .at(span)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Body {
    Break(bool),
    Space(f64),
    Column(Vec<Item>),
    Label(String, f64, f64, bool),
    Text(text::Text),
    Grid(grid::Grid),
    Image(image::Image),
}

type Border = (f64, [u8; 4]);

impl Default for Body {
    fn default() -> Self {
        Self::Column(Vec::new())
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    body: Body,
    path: Option<String>,
    #[serde(default)]
    flex: bool,
    limit: Option<limit::Limit>,
    width: Option<f64>,
    height: Option<f64>,
    minimum: Option<f64>,
    grow: Option<f64>,
    inset: Option<[f64; 4]>,
    borders: Option<[Option<Border>; 4]>,
    radii: Option<[f64; 4]>,
    fill: Option<[u8; 4]>,
    background: Option<image::Background>,
    align: Option<String>,
    id: Option<String>,
    href: Option<String>,
    #[serde(default)]
    sticky: bool,
    #[serde(default)]
    unbreakable: bool,
    #[serde(default)]
    gap: f64,
}

fn color([r, g, b, a]: [u8; 4]) -> Color {
    Color::from_u8(r, g, b, a)
}

fn sides<T>([left, top, right, bottom]: [T; 4]) -> Sides<T> {
    Sides::new(left, top, right, bottom)
}

fn block(body: Content) -> BlockElem {
    BlockElem::new().with_body(Some(BlockBody::Content(body)))
}

type Resources<'a> = Tracked<'a, dyn World + 'a>;

// Frames bypass realization. Preserve the PDF structure and give each use
// its own location, including repeated cells and decorative backgrounds.
fn tag_frame(
    frame: &mut typst::layout::Frame,
    elem: Content,
    engine: &mut Engine,
    locators: &mut typst::introspection::SplitLocator,
    introspectable: bool,
) {
    tag_frames(
        std::slice::from_mut(frame),
        elem,
        engine,
        locators,
        introspectable,
    );
}

fn tag_frames(
    frames: &mut [typst::layout::Frame],
    elem: Content,
    engine: &mut Engine,
    locators: &mut typst::introspection::SplitLocator,
    introspectable: bool,
) {
    let (start, end) = frame_tags(elem, engine, locators, introspectable);
    frames[0].prepend(Point::zero(), start);
    frames.last_mut().unwrap().push(Point::zero(), end);
}

fn frame_tags(
    mut elem: Content,
    engine: &mut Engine,
    locators: &mut typst::introspection::SplitLocator,
    introspectable: bool,
) -> (typst::layout::FrameItem, typst::layout::FrameItem) {
    use typst::introspection::{Tag, TagFlags};
    use typst::layout::FrameItem;
    let flags = TagFlags {
        introspectable,
        tagged: true,
    };
    let key = typst_utils::hash128(&elem);
    let loc = locators.next_location(engine, key, elem.span());
    elem.set_location(loc);
    (
        FrameItem::Tag(Tag::Start(elem, flags)),
        FrameItem::Tag(Tag::End(loc, key, flags)),
    )
}

fn sequence(items: Vec<Item>, job: Resources<'_>) -> SourceResult<Content> {
    let mut children = Vec::with_capacity(items.len());
    for item in items {
        if item.gap > 0. {
            children.push(VElem::new(Abs::pt(item.gap).into()).with_weak(true).pack());
        }
        children.push(item.content(job)?);
    }
    Ok(Content::sequence(children))
}

fn target(id: &str) -> Label {
    Label::new(typst::utils::PicoStr::intern(&format!(
        "pdf-lib-target:{id}"
    )))
    .unwrap()
}

impl Item {
    // Measure a fixed column's children at their natural height before assigning
    // the remaining space. Typst fractional tracks alone ignore those bases.
    fn resolve_flex(&mut self, engine: &mut Engine, styles: StyleChain) -> SourceResult<()> {
        if let Body::Grid(grid) = &mut self.body {
            let [left, _, right, _] = self.inset.unwrap_or_default();
            return grid.resolve_flex(engine, styles, self.width.map(|w| w - left - right));
        }
        let Body::Column(children) = &mut self.body else {
            return Ok(());
        };
        for child in children.iter_mut() {
            child.resolve_flex(engine, styles)?;
        }
        if !self.flex {
            return Ok(());
        }
        let (Some(width), Some(height)) = (self.width, self.height) else {
            typst::diag::bail!(Span::detached(), "Invalid flex dimensions");
        };
        let [left, top, right, bottom] = self.inset.unwrap_or_default();
        let mut free = height - top - bottom;
        let mut weight = 0.;
        let mut bases = Vec::with_capacity(children.len());
        for child in children.iter() {
            let basis = if let Some(h) = child.height {
                h
            } else {
                let mut probe = child.clone();
                probe.grow = None;
                let content = probe.content(engine.world)?;
                measure(engine, styles, &content, width - left - right)?
            };
            free -= basis + child.gap;
            weight += child.grow.unwrap_or_default();
            bases.push(basis);
        }
        if free < -0.01 {
            typst::diag::bail!(
                Span::detached(),
                "vertical-overflow: {} content exceeds fixed column height",
                self.path.as_deref().unwrap_or("column")
            );
        }
        if weight <= 0. {
            return Ok(());
        }
        for (child, basis) in children.iter_mut().zip(bases) {
            let Some(grow) = child.grow.take() else {
                continue;
            };
            let height = basis + free.max(0.) * grow / weight;
            child.height = Some(height);
            if let Body::Grid(grid) = &mut child.body {
                let [_, top, _, bottom] = child.inset.unwrap_or_default();
                grid.set_row_height(height - top - bottom);
            }
        }
        Ok(())
    }

    fn content(mut self, job: Resources<'_>) -> SourceResult<Content> {
        if let Some(column) = self.flex_column(job)? {
            return Ok(column);
        }
        let container = matches!(self.body, Body::Column(_) | Body::Grid(_));
        let plain = self.plain_box() && self.height.is_none() && self.grow.is_none();
        let paragraph = |mut block: BlockElem| {
            if let Some(width) = self.width {
                block = block.with_width(Custom(Abs::pt(width).into()));
            }
            block.with_breakable(!self.unbreakable).pack()
        };
        let mut text_align = None;
        let mut simple_label = false;
        let mut body = match self.body {
            Body::Break(weak) => return Ok(PagebreakElem::new().with_weak(weak).pack()),
            Body::Space(weight) => return Ok(VElem::new(Fr::new(weight).into()).pack()),
            Body::Label(value, size, factor, bold)
                if plain && size > 0. && factor >= 1. && text::plain::eligible(&value) =>
            {
                return Ok(paragraph(text::plain::block(value, size, factor, bold)));
            }
            Body::Label(value, size, factor, bold) => {
                text_align = Some(Alignment::LEFT);
                text::label(&value, size.to_bits(), factor.to_bits(), bold)?
            }
            Body::Text(text) => {
                if plain && let Some(block) = text.hard_lines() {
                    return Ok(paragraph(block));
                }
                text_align = Some(match text.align.as_str() {
                    "right" => Alignment::RIGHT,
                    "center" => Alignment::CENTER,
                    _ => Alignment::LEFT,
                });
                simple_label = self.limit.is_some() && text.simple_label();
                text.content(job, self.limit.is_none())?
            }
            Body::Column(items) => sequence(items, job)?,
            Body::Grid(grid) => grid.content(job, self.path.take())?,
            Body::Image(image) => image.content(job)?,
        };
        if let Some(limit) = self.limit {
            body = limit.content(body, simple_label)?;
        } else if let (Some(height), Some(align)) = (self.height, text_align) {
            let [_, top, _, bottom] = self.inset.unwrap_or_default();
            body = grid::checked_cell(
                body,
                Some(height - top - bottom),
                false,
                None,
                self.path.map(Into::into),
            )
            .aligned(align);
        }
        if let Some(id) = self.id {
            body = references::anchor(MetadataElem::new(Value::None).pack(), &id) + body;
        }
        if let Some(min) = self.minimum {
            // A second, zero-width track sets a lower bound without clipping taller content.
            use typst::layout::{GridCell, GridChild, GridElem, GridItem, TrackSizings};
            let spacer = BlockElem::new()
                .with_width(Custom(Abs::zero().into()))
                .with_height(Abs::pt(min).into());
            let cell =
                |content| GridChild::Item(GridItem::Cell(Packed::new(GridCell::new(content))));
            body = GridElem::new(vec![cell(body), cell(spacer.pack())])
                .with_columns(TrackSizings(
                    [Sizing::Fr(Fr::one()), Sizing::Rel(Abs::zero().into())]
                        .into_iter()
                        .collect(),
                ))
                .pack();
        }
        let mut frame = BlockElem::new()
            .with_breakable(!self.unbreakable)
            .with_sticky(self.sticky);
        if let Some(width) = self.width {
            frame = frame.with_width(Custom(Abs::pt(width).into()));
        }
        if let Some(height) = self.height {
            frame = frame.with_height(Abs::pt(height).into());
        } else if let Some(weight) = self.grow {
            frame = frame.with_height(Sizing::Fr(Fr::new(weight)));
        }
        let image = self.background.is_some();
        let paint = border::paint(self.borders, self.radii, self.fill.filter(|_| !image));
        if let Some(fill) = self.fill.filter(|_| paint.is_none() || image) {
            frame = frame.with_fill(Some(color(fill).into()));
        }
        if let Some(edges) = self.borders.filter(|_| paint.is_none()) {
            frame = frame
                .with_outset(
                    sides(edges).map(|edge| Some(Abs::pt(-edge.map_or(0., |e| e.0) / 2.).into())),
                )
                .with_stroke(sides(edges).map(|edge| {
                    Some(edge.map(|(width, paint)| Stroke {
                        paint: Custom(color(paint).into()),
                        thickness: Custom(Abs::pt(width).into()),
                        ..Default::default()
                    }))
                }));
        }
        if let Some([a, b, c, d]) = self.radii.filter(|_| paint.is_none() || image) {
            frame = frame.with_radius(Corners::new(a, b, c, d).map(|v| Some(Abs::pt(v).into())));
        }
        if let Some(inset) = self.inset {
            let padding = sides(inset).map(|v| Some(Abs::pt(v).into()));
            if image || paint.is_some() {
                let [l, t, r, b] = inset.map(Abs::pt);
                body = typst::layout::PadElem::new(body)
                    .with_left(l.into())
                    .with_top(t.into())
                    .with_right(r.into())
                    .with_bottom(b.into())
                    .pack();
            } else {
                frame = frame.with_inset(padding);
            }
        }
        if let Some(paint) = paint {
            body = paint.behind(body);
        }
        if let Some(background) = self.background {
            body = pdf_lib_background(background.content(job)?, body);
        }
        let mut content = frame.with_body(Some(BlockBody::Content(body))).pack();
        if let Some(href) = self.href {
            if container && href.starts_with('#') {
                // Cover the whole container, not just its inline text.
                let area = BlockElem::new()
                    .with_width(Custom(typst::layout::Ratio::one().into()))
                    .with_height(Sizing::Rel(typst::layout::Ratio::one().into()));
                content = pdf_lib_background(references::link(href, area.pack(), None)?, content);
            } else {
                content = references::link(href, content, None)?;
            }
        }
        if let Some(align) = self.align {
            let horizontal = match align.as_str() {
                "center" => Alignment::CENTER,
                "start" => Alignment::LEFT,
                _ => Alignment::RIGHT,
            };
            content = AlignElem::new(content).with_alignment(horizontal).pack();
        }
        Ok(content)
    }
}

fn measure(
    engine: &mut Engine,
    styles: StyleChain,
    body: &Content,
    width: f64,
) -> SourceResult<f64> {
    let link = LocatorLink::measure(Location::new(1), Span::detached());
    let region = Region::new(Size::new(Abs::pt(width), Abs::inf()), Axes::splat(false));
    Ok(
        typst_layout::layout_frame(engine, body, Locator::link(&link), styles, region)?
            .height()
            .to_pt(),
    )
}

fn defaults(lang: Option<&str>) -> SourceResult<Styles> {
    let mut styles = Styles::new();
    if let Some(lang) = lang {
        text::language(&mut styles, lang)?;
    }
    styles.set(
        TextElem::font,
        FontList(vec![FontFamily::new("Source Sans 3")]),
    );
    styles.set(BlockElem::above, Custom(Abs::zero().into()));
    styles.set(BlockElem::below, Custom(Abs::zero().into()));
    Ok(styles)
}

impl Document {
    fn content(
        self,
        engine: &mut Engine,
        base: StyleChain,
        errors: &mut typst::ecow::EcoVec<SourceDiagnostic>,
    ) -> SourceResult<Content> {
        let job = engine.world;
        let mut styles = defaults(self.lang.as_deref())?;
        if let Some(title) = self.title {
            styles.set(DocumentElem::title, Some(TextElem::packed(title)));
        }
        if let Some(author) = self.author {
            styles.set(DocumentElem::author, OneOrMultiple(vec![author.into()]));
        }
        if self.ua {
            use typst_pdf::{PdfFormat, PdfStandard, PdfStandards};
            styles.set(
                PdfFormat::standard,
                PdfStandards::new([PdfStandard::UA_1]).at(Span::detached())?,
            );
        }
        let background = self.background.map(|b| b.content(job)).transpose()?;
        // Explicit pages of the same size share the tallest automatic slot.
        // Measure before laying out any of them, keeping the content for reuse.
        let mut maxima = HashMap::new();
        let mut sections = self.sections;
        let fixed = sections.iter().all(|s| s.explicit);
        let count = sections.len();
        let mut targets = HashMap::new();
        if fixed {
            for (index, section) in sections.iter().enumerate() {
                for node in section.body.iter().chain(&section.end) {
                    node.collect_targets(index + 1, &mut targets);
                }
            }
        }
        for (index, section) in sections.iter_mut().enumerate() {
            // Explicit sheets are measured and rejected on overflow. Their
            // counters are final before even the first decoration probe.
            if fixed {
                let slots = section.header.iter_mut().chain(&mut section.footer);
                for node in section
                    .body
                    .iter_mut()
                    .chain(&mut section.end)
                    .chain(slots.flat_map(|slot| &mut slot.nodes))
                {
                    node.resolve_counters(index + 1, count, &targets);
                }
            }
            let [w, h] = section.size;
            let width = w - self.margins[0] - self.margins[2];
            if w > 14400. || h > 14400. || width <= 0. || self.margins.iter().any(|v| *v < 0.) {
                typst::diag::bail!(Span::detached(), "Invalid page dimensions");
            }
            for (header, slot) in [(true, &mut section.header), (false, &mut section.footer)] {
                let Some(slot) = slot else { continue };
                let mut measured = 0f64;
                let mut ctx = nodes::Layout {
                    engine,
                    errors,
                    styles: base.chain(&styles),
                    height: h,
                    page_width: width,
                    in_cell: false,
                };
                for node in slot.nodes.drain(..) {
                    slot.items.push(node.layout(
                        &mut ctx,
                        width,
                        None,
                        if header { "header" } else { "footer" },
                    )?);
                }
                for mut item in slot.items.drain(..) {
                    item.resolve_flex(ctx.engine, ctx.styles)?;
                    let height = item.plain_height(&ctx, width);
                    let content = item.content(job)?;
                    measured = measured.max(match height {
                        Some(h) => h,
                        None => measure(ctx.engine, ctx.styles, &content, width)?,
                    });
                    slot.choices.push(content);
                }
                if slot.height.is_some_and(|v| measured > v + 0.01) {
                    let name = if header { "header" } else { "footer" };
                    let path = if fixed {
                        format!("{name}[{}]", index + 1)
                    } else {
                        name.to_owned()
                    };
                    typst::diag::bail!(
                        Span::detached(),
                        "vertical-overflow: {path} exceeds reserved height"
                    );
                }
                if section.explicit && slot.height.is_none() {
                    let value = maxima
                        .entry((section.size.map(f64::to_bits), header))
                        .or_insert(0f64);
                    *value = value.max(measured);
                } else {
                    slot.height.get_or_insert(measured);
                }
            }
        }
        let mut pages = Vec::new();
        for (index, mut section) in sections.into_iter().enumerate() {
            let [w, h] = section.size;
            let [left, mut top, right, mut bottom] = self.margins;
            let width = w - left - right;
            let reserved = [(true, &section.header), (false, &section.footer)]
                .into_iter()
                .filter_map(|(header, slot)| {
                    let slot = slot.as_ref()?;
                    Some(
                        slot.gap
                            + slot.height.unwrap_or_else(|| {
                                maxima[&(section.size.map(f64::to_bits), header)]
                            }),
                    )
                })
                .sum::<f64>();
            let mut ctx = nodes::Layout {
                engine,
                errors,
                styles: base.chain(&styles),
                height: h - top - bottom - reserved,
                page_width: width,
                in_cell: false,
            };
            if let Some(node) = section.end {
                section.closing = Some(node.layout(&mut ctx, width, None, "endOfDocument")?);
            }
            if !section.body.is_empty() {
                section.placed = nodes::flow(
                    section.body,
                    &mut ctx,
                    width,
                    index + 1 == count && section.closing.is_none(),
                    &if section.explicit {
                        format!("explicitPage[{}]", index + 1)
                    } else {
                        format!("body[{index}]")
                    },
                )?;
            }
            if !section.explicit
                && section.placed.is_empty()
                && section.closing.is_none()
                && count > 1
            {
                continue;
            }
            for item in &mut section.placed {
                item.resolve_flex(ctx.engine, ctx.styles)?;
            }
            let sheet_height = match section.placed.as_slice() {
                [item]
                    if section.explicit
                        && section.closing.is_none()
                        && item.gap == 0.
                        && matches!(item.body, Body::Label(..)) =>
                {
                    item.plain_height(&ctx, width)
                }
                _ => None,
            };
            let mut body = sequence(section.placed, job)?;
            if let Some(mut closing) = section.closing {
                closing.resolve_flex(engine, base.chain(&styles))?;
                let closing = AlignElem::new(closing.content(job)?)
                    .with_alignment(Alignment::TOP)
                    .pack();
                body += PlaceElem::new(closing)
                    .with_alignment(Custom(Alignment::BOTTOM))
                    .with_float(true)
                    .with_clearance(Abs::zero().into())
                    .pack();
            }
            let mut page = Styles::new();
            page.set(PageElem::width, Custom(Abs::pt(w).into()));
            page.set(PageElem::height, Custom(Abs::pt(h).into()));
            page.set(PageElem::fill, Custom(Some(color(self.fill).into())));
            page.set(PageElem::background, background.clone());
            for (header, slot, margin) in [
                (true, section.header, &mut top),
                (false, section.footer, &mut bottom),
            ] {
                let Some(slot) = slot else { continue };
                let mut choices = slot.choices;
                let content = match choices.len() {
                    0 => typst::diag::bail!(Span::detached(), "Empty decoration"),
                    1 => choices.pop().unwrap(),
                    _ => {
                        let choices =
                            Value::Array(choices.into_iter().map(Value::Content).collect());
                        let mut args = Args::new(Span::detached(), [choices]);
                        ContextElem::new(decoration::func().with(&mut args)).pack()
                    }
                };
                let inset = Some(Abs::pt(*margin).into());
                let reserved = slot
                    .height
                    .unwrap_or_else(|| maxima[&(section.size.map(f64::to_bits), header)]);
                *margin += reserved + slot.gap;
                let align = if header {
                    Alignment::TOP
                } else {
                    Alignment::BOTTOM
                };
                let padded = block(AlignElem::new(content).with_alignment(align).pack())
                    .with_height(Abs::pt(*margin).into())
                    .with_inset(if header {
                        Sides::new(None, inset, None, None)
                    } else {
                        Sides::new(None, None, None, inset)
                    })
                    .pack();
                if header {
                    page.set(PageElem::header, Custom(Some(padded)));
                    page.set(PageElem::header_ascent, Abs::zero().into());
                } else {
                    page.set(PageElem::footer, Custom(Some(padded)));
                    page.set(PageElem::footer_descent, Abs::zero().into());
                }
            }
            if top + bottom >= h {
                typst::diag::bail!(Span::detached(), "Page margins leave no body space");
            }
            if section.explicit {
                let sheet = block(body).with_breakable(false).pack();
                let measured = match sheet_height {
                    Some(height) => height,
                    None => measure(engine, base.chain(&styles), &sheet, width)?,
                };
                if measured > h - top - bottom + 0.01 {
                    typst::diag::bail!(
                        Span::detached(),
                        "vertical-overflow: explicitPage[{}] exceeds its available height",
                        index + 1
                    );
                }
                body = sheet;
            }
            page.set(
                PageElem::margin,
                Custom(Margin {
                    sides: Sides::new(left, top, right, bottom)
                        .map(|v| Some(Custom(Abs::pt(v).into()))),
                    two_sided: Some(false),
                }),
            );
            // PageElem's constructor uses boundary breaks to retain empty pages.
            pages.push(
                Content::sequence([
                    PagebreakElem::shared_weak().clone(),
                    typst::layout::FlushElem::new().pack(),
                    body,
                    PagebreakElem::shared_boundary().clone(),
                ])
                .styled_with_map(page),
            );
        }
        Ok(Content::sequence(pages).styled_with_map(styles))
    }
}

// Only the remote worker knows embedded family names for delegated fonts.
fn resolve_fonts(value: &mut serde_json::Value, families: &[String]) {
    use serde_json::Value as Json;
    match value {
        Json::Object(map) => {
            for (key, child) in map {
                if matches!(key.as_str(), "family" | "fallback")
                    && let Json::String(name) = child
                    && let Some(index) = name
                        .strip_prefix("\0font:")
                        .and_then(|s| s.parse::<usize>().ok())
                    && let Some(family) = families.get(index)
                {
                    name.clone_from(family);
                } else {
                    resolve_fonts(child, families);
                }
            }
        }
        Json::Array(items) => {
            for item in items {
                resolve_fonts(item, families);
            }
        }
        _ => {}
    }
}

// Cache element construction like Typst's source evaluation. Reads through
// World make a new image or font invalidate a hit even at the same path.
#[comemo::memoize]
fn prepare(
    json: &str,
    families: &[String],
    world: Tracked<dyn World + '_>,
    sink: TrackedMut<Sink>,
    styles: StyleChain,
) -> SourceResult<Content> {
    let parsed = if families.is_empty() {
        serde_json::from_str::<Document>(json)
    } else {
        serde_json::from_str(json).and_then(|mut value| {
            resolve_fonts(&mut value, families);
            serde_json::from_value(value)
        })
    };
    let Ok(doc) = parsed else {
        typst::diag::bail!(Span::detached(), "Invalid flow document");
    };
    let traced = Traced::default();
    let mut engine = Engine {
        world,
        library: &LIBRARY,
        introspector: Protected::new(EmptyIntrospector.track()),
        traced: traced.track(),
        sink,
        route: Route::default(),
    };
    // Measuring a forward reference can produce provisional Typst errors.
    // Only our own geometry errors are final before pagination.
    let mut errors = typst::ecow::EcoVec::new();
    let content = doc.content(&mut engine, styles, &mut errors);
    if errors.is_empty() {
        return content;
    }
    if let Err(issues) = content {
        errors.extend(issues);
    }
    Err(errors)
}

impl Job<'_> {
    pub(super) fn direct(
        &self,
        json: &str,
        families: &[String],
    ) -> Warned<SourceResult<PagedDocument>> {
        let mut sink = Sink::new();
        let output = (|| {
            let traced = Traced::default();
            let target = TargetElem::target.set(Target::Paged).wrap();
            let base = StyleChain::new(&LIBRARY.styles);
            let styles = base.chain(&target);
            let content = prepare(
                json,
                families,
                (self as &dyn World).track(),
                sink.track_mut(),
                styles,
            )?;
            // Only repeat layout when a reference actually depends on another pass.
            let mut previous: Option<PagedDocument> = None;
            for _ in 0..5 {
                let introspector: &dyn Introspector = previous
                    .as_ref()
                    .map(|d| d.introspector().as_ref() as &dyn Introspector)
                    .unwrap_or(&EmptyIntrospector);
                let constraint = typst::comemo::Constraint::new();
                let mut pass = Sink::new();
                let mut engine = Engine {
                    world: (self as &dyn World).track(),
                    library: &LIBRARY,
                    introspector: Protected::new(introspector.track_with(&constraint)),
                    traced: traced.track(),
                    sink: pass.track_mut(),
                    route: Route::default(),
                };
                let doc = typst_layout::layout_document(&mut engine, &content, styles)?;
                let stable = constraint.validate(doc.introspector().as_ref() as &dyn Introspector);
                // A provisional page field only observes whether pagination is available.
                // Other introspections (e.g. alternate decorations) must converge normally.
                if (stable || (previous.is_none() && pass.introspections().is_empty()))
                    && let Some(doc) = references::finish(&doc, self, &mut pass, styles, stable)?
                {
                    let delayed = pass.delayed();
                    sink.extend_from_sink(pass);
                    return if delayed.is_empty() {
                        Ok(doc)
                    } else {
                        Err(delayed)
                    };
                }
                previous = Some(doc);
            }
            typst::diag::bail!(Span::detached(), "Document layout did not stabilize")
        })();
        Warned {
            output,
            warnings: sink.warnings(),
        }
    }
}

#[cfg(target_arch = "wasm32")]
fn direct_files(files: Array<ArrayTuple<(JsString, Uint8Array)>>) -> HashMap<String, VirtualFile> {
    files
        .iter()
        .map(|entry| {
            let (path, data) = entry.into_tuple();
            (
                format!("/{}", String::from(path)),
                VirtualFile::new(Bytes::new(data.to_vec())),
            )
        })
        .collect()
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Compiler {
    // Passing a JS array would call back into JS twice for every label.
    pub fn measure_labels_json(
        &self,
        json: &str,
        family: &str,
        size: f64,
        bold: bool,
        italic: bool,
    ) -> Result<Vec<f64>, JsValue> {
        let labels: Vec<String> =
            serde_json::from_str(json).map_err(|_| JsValue::from_str("Invalid labels"))?;
        let job = Job {
            compiler: self,
            files: HashMap::new(),
            timestamp: Date::now(),
        };
        job.measure(
            labels.into_iter(),
            family,
            size,
            bold,
            italic,
            None,
            0.,
            false,
        )
        .map_err(|errors| job.diagnostics(&errors, &[]).into())
    }

    // One world and style chain for every independent probe in a layout pass.
    pub fn measure_batch(
        &self,
        json: &str,
        lang: Option<String>,
        files: Option<Array<ArrayTuple<(JsString, Uint8Array)>>>,
    ) -> Result<Vec<f64>, JsValue> {
        let job = Job {
            compiler: self,
            files: files.map(direct_files).unwrap_or_default(),
            timestamp: Date::now(),
        };
        let mut sink = Sink::new();
        let result = (|| -> SourceResult<Vec<f64>> {
            let Ok(probes) = serde_json::from_str::<Vec<(Option<f64>, Vec<Item>)>>(json) else {
                typst::diag::bail!(Span::detached(), "Invalid measurement")
            };
            let traced = Traced::default();
            let mut engine = Engine {
                world: (&job as &dyn World).track(),
                library: &LIBRARY,
                introspector: Protected::new(EmptyIntrospector.track()),
                traced: traced.track(),
                sink: sink.track_mut(),
                route: Route::default(),
            };
            let mut rules = defaults(lang.as_deref())?;
            rules.set(TargetElem::target, Target::Paged);
            let base = StyleChain::new(&LIBRARY.styles);
            let styles = base.chain(&rules);
            let link = LocatorLink::measure(Location::new(1), Span::detached());
            let mut sizes = Vec::with_capacity(probes.len() * 2);
            for (width, mut items) in probes {
                for item in &mut items {
                    item.resolve_flex(&mut engine, styles)?;
                }
                let body = sequence(items, engine.world)?;
                let size = Size::new(width.map_or(Abs::inf(), Abs::pt), Abs::inf());
                let region = Region::new(size, Axes::splat(false));
                let frame = typst_layout::layout_frame(
                    &mut engine,
                    &body,
                    Locator::link(&link),
                    styles,
                    region,
                )?;
                sizes.extend([frame.width().to_pt(), frame.height().to_pt()]);
            }
            Ok(sizes)
        })();
        typst::comemo::evict(4);
        result.map_err(|errors| job.diagnostics(&errors, &sink.warnings()).into())
    }

    pub fn render(
        &self,
        json: &str,
        files: Array<ArrayTuple<(JsString, Uint8Array)>>,
        targets: Array<JsString>,
    ) -> Result<JsValue, JsValue> {
        let job = Job {
            compiler: self,
            files: direct_files(files),
            timestamp: Date::now(),
        };
        let compiled = job.direct(json, &[]);
        let result = compiled
            .output
            .map_err(|errors| job.diagnostics(&errors, &compiled.warnings).into())
            .and_then(|doc| {
                let pages = Array::new();
                for id in targets.iter() {
                    let selector = typst::foundations::Selector::Label(target(&String::from(id)));
                    let page = doc
                        .introspector()
                        .query_first(&selector)
                        .and_then(|elem| elem.location())
                        .and_then(|loc| doc.introspector().page(loc));
                    pages.push(&JsValue::from(page.map_or(0, |n| n.get())));
                }
                let mut sizes = Vec::with_capacity(2 * doc.pages().len());
                for page in doc.pages() {
                    sizes.extend([page.frame.width().to_pt(), page.frame.height().to_pt()]);
                }
                let result = job.export(doc, compiled.warnings)?;
                result.unchecked_ref::<Array>().push(pages.as_ref());
                result
                    .unchecked_ref::<Array>()
                    .push(&js_sys::Float64Array::from(sizes.as_slice()));
                Ok(result)
            });
        // Keep the last render warm without scanning several unrelated
        // documents' layout trees at the end of every WASM call.
        typst::comemo::evict(1);
        result
    }
}
