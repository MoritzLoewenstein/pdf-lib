use super::*;
use std::num::NonZeroUsize;
use typst::comemo::Tracked;
use typst::foundations::{
    Args, Context, ContextElem, NativeFunc, Recipe, Resolve, Selector, Smart, Transformation, dict,
};
use typst::foundations::{Regex, Str};
use typst::introspection::{Counter, CounterKey, QueryFirstIntrospection};
use typst::layout::{BoxElem, HAlignment, Ratio};
use typst::model::{EnumElem, EnumItem, HeadingElem, ListElem, ListItem};
use typst::text::{
    BottomEdgeMetric, Lang, LinebreakElem, StrikeElem, TopEdgeMetric, UnderlineElem, WritingScript,
};

pub(super) mod latin;
pub(super) mod plain;

// Punctuation can introduce or inhibit a line break even in ASCII.
pub(super) fn space_breaks(value: &str) -> bool {
    value.as_bytes().windows(2).all(|pair| match pair {
        [b' ', next] => next.is_ascii_alphanumeric(),
        [b'.' | b',', next] => *next == b' ' || next.is_ascii_digit(),
        [b'!' | b'?' | b';' | b':', next] => *next == b' ',
        _ => true,
    })
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Text {
    family: String,
    fallback: Option<String>,
    bundled: bool,
    custom: bool,
    factor: f64,
    pub(super) align: String,
    color: [u8; 4],
    lang: Option<String>,
    pub(super) anchor: Option<String>,
    top: Option<String>,
    bottom: Option<String>,
    #[serde(default)]
    leading: f64,
    tracking: Option<f64>,
    thickness: Option<f64>,
    #[serde(default)]
    rich: bool,
    paragraphs: Vec<Paragraph>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Paragraph {
    size: f64,
    #[serde(default)]
    inline: bool,
    #[serde(default)]
    gap: f64,
    heading: Option<NonZeroUsize>,
    id: Option<String>,
    check: Option<String>,
    #[serde(default)]
    wrap: bool,
    list: Option<List>,
    image: Option<Box<Item>>,
    node: Option<Box<nodes::Node>>,
    padding: Option<[f64; 4]>,
    #[serde(default)]
    runs: Vec<Run>,
    wrapped: Option<Vec<Run>>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    ordered: bool,
    indent: f64,
    spacing: f64,
    items: Vec<ItemText>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemText {
    runs: Vec<Run>,
    children: Vec<Text>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PageField {
    #[serde(default)]
    total: bool,
    target: Option<String>,
    digits: Option<usize>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Run {
    text: String,
    page: Option<PageField>,
    family: Option<String>,
    #[serde(default)]
    auto_offset: bool,
    bold: bool,
    italic: bool,
    color: Option<[u8; 4]>,
    #[serde(default)]
    underline: bool,
    #[serde(default)]
    strike: bool,
    href: Option<String>,
}

// Match typstLanguage: a local override also clears an inherited script or region.
pub(super) fn language(styles: &mut Styles, tag: &str) -> SourceResult<()> {
    let span = Span::detached();
    let mut parts = tag.trim().split('-').peekable();
    let lang = parts.next().unwrap_or_default().parse::<Lang>().at(span)?;
    let script = match parts.next_if(|s| s.len() == 4) {
        Some(s) => Custom(s.parse::<WritingScript>().at(span)?),
        None => Smart::Auto,
    };
    let region = parts
        .next_if(|s| s.len() == 2)
        .map(str::parse::<typst::text::Region>)
        .transpose()
        .at(span)?;
    styles.set(TextElem::lang, lang);
    styles.set(TextElem::script, script);
    styles.set(TextElem::region, region);
    styles.set(TextElem::hyphenate, Custom(true));
    Ok(())
}

// Native contextual content is reevaluated when a page break or a destination
// moves, including in repeated headers and footers. No source evaluation.
#[typst::foundations::func(contextual)]
fn page_value(
    engine: &mut Engine,
    context: Tracked<Context>,
    span: Span,
    total: bool,
    label: Option<Label>,
    digits: usize,
) -> SourceResult<Content> {
    // Use the same initial value as Typst, but mark the run so that we can
    // fill it after pagination without reflowing all surrounding content.
    if engine
        .introspector
        .access("Detect the initial, unpaginated document")
        .pages(context.location().at(span)?)
        .is_none()
    {
        let field = if total {
            Value::Bool(true)
        } else {
            label.map_or(Value::None, Value::Label)
        };
        let marker = MetadataElem::new(Value::Array(
            [field, Value::Int(digits as i64)].into_iter().collect(),
        ))
        .pack();
        return Ok(marker + TextElem::packed(format!("{:0digits$}", 1)));
    }
    let width = if total || digits == 0 {
        let count = Counter::new(CounterKey::Page)
            .final_(engine, context, span)?
            .first()
            .to_string();
        if total {
            return Ok(TextElem::packed(count));
        }
        count.len()
    } else {
        digits
    };
    let location = if let Some(label) = label {
        let item = engine.introspect(QueryFirstIntrospection(Selector::Label(label), span));
        if item.is_none() {
            engine.sink.delayed_error(typst::diag::error!(
                span,
                "missing link target {}",
                label.resolve()
            ));
        }
        item.and_then(|item| item.location())
    } else {
        Some(context.location().at(span)?)
    };
    let page = location
        .and_then(|loc| loc.page(engine, span))
        .map_or(1, NonZeroUsize::get);
    Ok(TextElem::packed(format!("{page:0width$}")))
}

impl nodes::Node {
    pub(super) fn resolve_counters(
        &mut self,
        current: usize,
        total: usize,
        targets: &HashMap<String, usize>,
    ) {
        use nodes::Kind;
        match &mut self.body {
            Kind::Row(children) | Kind::Column(children) => {
                for child in children {
                    child.resolve_counters(current, total, targets);
                }
            }
            Kind::Text(text) => {
                for par in &mut text.paragraphs {
                    for run in par.runs.iter_mut().chain(par.wrapped.iter_mut().flatten()) {
                        let Some(field) = &run.page else { continue };
                        // Keep the contextual path for unknown targets (including
                        // grid cells) and for PageField's width diagnostics.
                        if field.digits.is_some_and(|n| !(1..=21).contains(&n)) {
                            continue;
                        }
                        run.text = if field.total {
                            total.to_string()
                        } else {
                            let width = field.digits.unwrap_or_else(|| total.ilog10() as usize + 1);
                            let page = match &field.target {
                                Some(id) => match targets.get(id) {
                                    Some(&page) => page,
                                    None => continue,
                                },
                                None => current,
                            };
                            format!("{page:0width$}")
                        };
                        run.page = None;
                    }
                }
            }
            _ => {}
        }
    }
}

impl PageField {
    fn content(self) -> SourceResult<Content> {
        let span = Span::detached();
        if self.digits.is_some_and(|v| !(1..=21).contains(&v)) {
            typst::diag::bail!(span, "Invalid minimum digits");
        }
        let label = self
            .target
            .as_deref()
            .map_or(Value::None, |id| Value::Label(target(id)));
        let mut args = Args::new(
            span,
            [
                Value::Bool(self.total),
                label,
                Value::Int(self.digits.unwrap_or_default() as i64),
            ],
        );
        Ok(ContextElem::new(page_value::func().with(&mut args)).pack())
    }
}

impl Run {
    fn simple(&self) -> bool {
        self.text.is_ascii()
            && self.family.is_none()
            && self.page.is_none()
            && self.href.is_none()
            && !self.underline
            && !self.strike
    }

    fn content(
        self,
        size: f64,
        thickness: Option<f64>,
        trimmed: bool,
        lang: Option<&str>,
        fonts: &impl Fn(&str) -> FontList,
    ) -> SourceResult<Content> {
        let mut styles = Styles::new();
        if let Some(family) = self.family {
            styles.set(TextElem::font, fonts(&family));
        }
        // A heading's default bold must not override an explicitly regular run.
        styles.set(
            TextElem::weight,
            if self.bold {
                FontWeight::BOLD
            } else {
                FontWeight::REGULAR
            },
        );
        if self.italic {
            styles.set(TextElem::style, FontStyle::Italic);
        }
        if let Some(fill) = self.color {
            styles.set(TextElem::fill, color(fill).into());
        }
        let mut body = if let Some(page) = self.page {
            page.content()?
        } else {
            let mut lines = vec![];
            for line in self.text.split('\n') {
                if !lines.is_empty() {
                    lines.push(LinebreakElem::new().pack());
                }
                lines.push(TextElem::packed(line));
            }
            Content::sequence(lines)
        }
        .styled_with_map(styles);
        if self.strike {
            let mut strike = StrikeElem::new(body);
            if let Some(width) = thickness {
                strike = strike.with_stroke(Custom(Stroke::from_thickness(Abs::pt(width))));
            }
            body = strike.pack();
        }
        if self.underline {
            let mut line = UnderlineElem::new(body);
            if !self.auto_offset {
                let width = thickness.unwrap_or(size * 0.05);
                line = line
                    .with_stroke(Custom(Stroke::from_thickness(Abs::pt(width))))
                    .with_offset(Custom(Abs::pt(size * 0.05 + width / 2.).into()));
            } else if let Some(width) = thickness {
                line = line.with_stroke(Custom(Stroke::from_thickness(Abs::pt(width))));
            }
            body = line.pack();
        }
        if let Some(href) = self.href {
            // Typst pads inline glyph links; a box uses the actual trimmed edges.
            if trimmed {
                body = BoxElem::new().with_body(Some(body)).pack();
            }
            body = references::link(href, body, lang)?;
        }
        Ok(body)
    }
}

impl List {
    fn content(
        self,
        job: Resources<'_>,
        inline: impl Fn(Vec<Run>) -> SourceResult<Content>,
    ) -> SourceResult<Content> {
        let mut items = Vec::with_capacity(self.items.len());
        for item in self.items {
            let mut body = wrap(ParElem::new(inline(item.runs)?));
            for child in item.children {
                body += child.content(job, true)?;
            }
            items.push(body);
        }
        let spacing = Custom(Abs::pt(self.spacing).into());
        let indent = Abs::pt(self.indent).into();
        Ok(if self.ordered {
            EnumElem::new(
                items
                    .into_iter()
                    .map(|body| Packed::new(EnumItem::new(body)))
                    .collect(),
            )
            .with_indent(indent)
            .with_spacing(spacing)
            .pack()
        } else {
            ListElem::new(
                items
                    .into_iter()
                    .map(|body| Packed::new(ListItem::new(body)))
                    .collect(),
            )
            .with_indent(indent)
            .with_spacing(spacing)
            .pack()
        })
    }
}

impl Item {
    // Intrinsic sizing only needs advances and the full line boxes. Require
    // every glyph in the primary face; Typst still lays out fallback runs.
    pub(super) fn natural_text_size(&self, ctx: &nodes::Layout) -> Option<Size> {
        let Body::Text(text) = &self.body else {
            return None;
        };
        let [par] = text.paragraphs.as_slice() else {
            return None;
        };
        if self.inset.is_some()
            || self.limit.is_some()
            || self.minimum.is_some()
            || self.height.is_some()
            || self.grow.is_some()
            || self.background.is_some()
            || !plain::english_ltr(ctx.styles)
            || text.lang.is_some()
            || text.rich
            || text.tracking.is_some()
            || text.top.is_some()
            || text.bottom.is_some()
            || text.leading != 0.
            || text.factor < 1.
            || par.size <= 0.
            || par.gap != 0.
            || par.wrapped.is_some()
        {
            return None;
        }
        let size = Abs::pt(par.size);
        let world = ctx.engine.world;
        // A checked counter has an unbounded measurement before pagination.
        // Use the same placeholder as page_value, with separate advances so
        // kerning never crosses a contextual boundary.
        if par.check.as_deref() == Some("page") && text.plain_paragraph().is_some() {
            let mut width = Abs::zero();
            for run in &par.runs {
                if run.family.is_some()
                    || run.href.is_some()
                    || run.italic
                    || run.strike
                    || run.underline
                {
                    return None;
                }
                let value = match &run.page {
                    Some(field) if field.digits.unwrap_or(1) == 1 => "1",
                    Some(_) => return None,
                    None => &run.text,
                };
                let font = label_font(world, size, run.bold)?;
                width += latin::width(&font, value, size)?;
            }
            return Some(Size::new(width, size * text.factor));
        }
        let [run] = par.runs.as_slice() else {
            return None;
        };
        if par.check.is_some()
            || !run.simple()
            || (!text.custom && par.heading.is_none() && self.href.is_none())
        {
            return None;
        }
        let variant = FontVariant {
            weight: if run.bold {
                FontWeight::BOLD
            } else {
                FontWeight::REGULAR
            },
            style: if run.italic {
                FontStyle::Italic
            } else {
                FontStyle::Normal
            },
            ..Default::default()
        };
        let id = world.book().select(&text.family.to_lowercase(), variant)?;
        let font = world
            .font(id)?
            .instantiate(variant, size, &Default::default());
        font.ttf().glyph_index('H')?;
        let mut extent = Size::zero();
        for line in run.text.split('\n') {
            if !plain::eligible(line) || !line.ends_with(|c: char| c.is_ascii_alphanumeric()) {
                return None;
            }
            extent.x.set_max(
                latin::width(&font, line, size).or_else(|| latin_advance(&font, size, line))?,
            );
            extent.y += size * text.factor;
        }
        Some(extent)
    }

    // The default outline wraps each internal link in a transparent cell.
    // Keep the grid path for wrapped titles, decorations and custom faces.
    pub(super) fn outline_label(
        &self,
        job: Resources,
        width: f64,
        height: f64,
    ) -> Option<grid::row::LabelFrame> {
        let Body::Column(items) = &self.body else {
            return None;
        };
        let [item] = items.as_slice() else {
            return None;
        };
        let Body::Text(text) = &item.body else {
            return None;
        };
        let id = item.href.as_deref()?.strip_prefix('#')?;
        let [indent, top, right, bottom] = item.inset.unwrap_or_default();
        if !self.plain_box()
            || self.height.is_some()
            || self.width != Some(width)
            || item.width != Some(width)
            || item.gap != 0.
            || item.height.is_some()
            || item.minimum.is_some()
            || item.limit.is_some()
            || item.fill.is_some()
            || item.borders.is_some()
            || item.background.is_some()
            || item.radii.is_some()
            || item.id.is_some()
            || item.align.is_some()
            || item.grow.is_some()
            || [top, right, bottom] != [0.; 3]
            || indent >= width
        {
            return None;
        }
        let mut text = text.clone();
        let [par] = text.paragraphs.as_mut_slice() else {
            return None;
        };
        let [run] = par.runs.as_mut_slice() else {
            return None;
        };
        let marker = if let Some(field) = run.page.take() {
            if field.target.as_deref() != Some(id)
                || field.total
                || field.digits != Some(1)
                || par.check.as_deref() != Some("link")
                || par.wrapped.is_some()
            {
                return None;
            }
            par.check = None;
            run.text = "1".into();
            Some(
                MetadataElem::new(Value::Array(
                    [Value::Label(target(id)), Value::Int(1)]
                        .into_iter()
                        .collect(),
                ))
                .pack(),
            )
        } else {
            None
        };
        let (paragraph, frame) = text.row_frame(job, Some(Abs::pt(width - indent)))?;
        (frame.height().to_pt() <= height).then(|| grid::row::LabelFrame {
            at: Point::with_x(Abs::pt(indent)),
            frame,
            paragraph,
            unwrapped: true,
            link: Some((references::location(id), marker)),
        })
    }
}

// As in pdf-lib-wrap, first split just overlong words. If a word spans
// multiple styled runs, a second pass permits breaks at their boundaries.
#[typst::foundations::func(contextual)]
fn break_word(
    engine: &mut Engine,
    context: Tracked<Context>,
    span: Span,
    width: f64,
    all: bool,
    word: Content,
) -> SourceResult<Content> {
    if !all {
        // The probe must not invoke its own regex rule recursively.
        let probe: Styles = context
            .styles()
            .at(span)?
            .to_map()
            .as_slice()
            .iter()
            .filter(|style| style.recipe().is_none())
            .cloned()
            .collect();
        let styles = StyleChain::new(&probe);
        let link = LocatorLink::measure(Location::new(1), span);
        let region = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
        if typst_layout::layout_frame(engine, &word, Locator::link(&link), styles, region)?
            .width()
            .to_pt()
            <= width
        {
            return Ok(word);
        }
    }
    let gap = BoxElem::new()
        .with_width(Sizing::Rel(Abs::zero().into()))
        .pack();
    let mut text = Vec::new();
    for cluster in Str::from(word.plain_text()).clusters().iter() {
        if !text.is_empty() {
            text.push(gap.clone());
        }
        text.push(cluster.clone().display());
    }
    if all {
        text.push(gap);
    }
    Ok(Content::sequence(text))
}

fn wrap(par: ParElem) -> Content {
    BlockElem::multi_layouter(Packed::new(par), |par, engine, locator, styles, regions| {
        let width = regions.size.x;
        let span = Span::detached();
        let mut fits = |body: &Content| -> SourceResult<bool> {
            let probe = body.clone().styled(ParElem::justify.set(false));
            let region = Region::new(
                Size::new(width + Abs::pt(0.01), Abs::inf()),
                Axes::splat(false),
            );
            let frame =
                typst_layout::layout_frame(engine, &probe, locator.relayout(), styles, region)?;
            Ok(frame.width() <= width + Abs::pt(0.005))
        };
        if fits(par.pack_ref())? {
            return typst_layout::layout_fragment(engine, par.pack_ref(), locator, styles, regions);
        }
        for all in [false, true] {
            let mut args = Args::new(span, [Value::Float(width.to_pt()), Value::Bool(all)]);
            let rule = Recipe::new(
                Some(Selector::Regex(Regex::new("[^ ]+").at(span)?)),
                Transformation::Func(break_word::func().with(&mut args)),
                span,
            );
            let body = par.pack_ref().clone().styled(rule);
            if fits(&body)? {
                return typst_layout::layout_fragment(engine, &body, locator, styles, regions);
            }
        }
        typst::diag::bail!(span, "Text does not fit within the available width.");
    })
    .pack()
}

fn reference(single: Content, wrapped: Content) -> Content {
    let choices = Packed::new(SequenceElem::new(vec![single, wrapped]));
    BlockElem::multi_layouter(choices, |choices, engine, locator, styles, regions| {
        let unbounded = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
        let single = &choices.children[0];
        let frame =
            typst_layout::layout_frame(engine, single, locator.relayout(), styles, unbounded)?;
        let body = if frame.width() > regions.size.x {
            &choices.children[1]
        } else {
            single
        };
        typst_layout::layout_fragment(engine, body, locator, styles, regions)
    })
    .pack()
}

fn checked_label<const LINK: bool, const VERTICAL: bool>(par: ParElem) -> Content {
    BlockElem::single_layouter(Packed::new(par), |par, engine, locator, styles, region| {
        let unbounded = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
        let mut frame = typst_layout::layout_frame(
            engine,
            par.pack_ref(),
            locator.relayout(),
            styles,
            unbounded,
        )?;
        if frame.width() > region.size.x + Abs::pt(0.01) {
            let message = if VERTICAL {
                "vertical-overflow: Link text does not fit the reserved height."
            } else if LINK {
                "Link text does not fit the reserved width."
            } else {
                "Page counter does not fit the reserved width."
            };
            engine
                .sink
                .delayed_error(typst::diag::error!(Span::detached(), "{}", message));
        } else if !region.expand.y && region.size.x.fits(frame.width()) {
            // A fitting counter cannot wrap. Keep its contextual locations
            // and shift the measured frame into the reserved width.
            if region.expand.x {
                frame.resize(
                    Size::new(region.size.x, frame.height()),
                    styles.resolve(AlignElem::alignment),
                );
            }
            return Ok(frame);
        }
        typst_layout::layout_frame(engine, par.pack_ref(), locator, styles, region)
    })
    .pack()
}

fn primary_face(world: Resources<'_>, styles: StyleChain) -> Option<typst::text::FontInstance> {
    let variant = typst::text::variant(styles);
    let family = typst::text::families(styles).next()?;
    if family.covers().is_some() {
        return None;
    }
    let id = world.book().select(family.as_str(), variant)?;
    let face = world.font(id)?.instantiate(
        variant,
        styles.resolve(TextElem::size),
        &styles.get_cloned(TextElem::variations),
    );
    face.ttf().glyph_index('H').map(|_| face)
}

// Custom faces need the actual H metrics, including fallback.
fn custom_paragraph(body: Content, advance: f64) -> BlockElem {
    let par = ParElem::new(body).with_leading(Abs::pt(advance).into());
    BlockElem::multi_layouter(Packed::new(par), |par, engine, locator, styles, regions| {
        let advance = par.leading.get(styles).resolve(styles).to_pt();
        // When the primary face contains H, its font edges are exactly the
        // metrics of the probe. Leave fallback selection to Typst otherwise.
        let size = styles.resolve(TextElem::size);
        let primary = primary_face(engine.world, styles);
        let mut height = |top, bottom| {
            if let Some(font) = &primary {
                let (above, below) =
                    font.edges(top, bottom, size, typst::text::TextEdgeBounds::Zero);
                return Ok((above + below).to_pt());
            }
            let probe = TextElem::packed("H")
                .styled(TextElem::top_edge.set(top))
                .styled(TextElem::bottom_edge.set(bottom));
            measure(engine, styles, &probe, f64::INFINITY)
        };
        let ascender = TopEdge::Metric(TopEdgeMetric::Ascender);
        let ascent = height(ascender, BottomEdge::Metric(BottomEdgeMetric::Baseline))?;
        let natural = height(ascender, BottomEdge::Metric(BottomEdgeMetric::Descender))?;
        let line_ascent = ascent + (advance - natural) / 2.;
        let top = match styles.get(TextElem::top_edge) {
            TopEdge::Length(_) => TopEdge::Length(Abs::pt(line_ascent).into()),
            metric => metric,
        };
        let bottom = match styles.get(TextElem::bottom_edge) {
            BottomEdge::Length(_) => BottomEdge::Length(Abs::pt(line_ascent - advance).into()),
            metric => metric,
        };
        let leading = match (top, bottom) {
            (TopEdge::Length(_), BottomEdge::Length(_)) => 0.,
            _ => advance - height(top, bottom)?,
        };
        let body = par
            .body
            .clone()
            .styled(ParElem::leading.set(Abs::pt(leading).into()))
            .styled(TextElem::top_edge.set(top))
            .styled(TextElem::bottom_edge.set(bottom));
        typst_layout::layout_fragment(engine, &body, locator, styles, regions)
    })
}

pub(super) fn label_styles(size: f64, factor: f64) -> SourceResult<Styles> {
    if size <= 0. || factor < 1. {
        typst::diag::bail!(Span::detached(), "Invalid cell typography");
    }
    let mut styles = Styles::new();
    styles.set(AlignElem::alignment, Alignment::LEFT);
    styles.set(TextElem::size, TextSize(Abs::pt(size).into()));
    styles.set(TextElem::weight, FontWeight::REGULAR);
    styles.set(
        TextElem::top_edge,
        TopEdge::Length(Em::new(factor / 2. + 0.312).into()),
    );
    styles.set(
        TextElem::bottom_edge,
        BottomEdge::Length(Em::new(0.312 - factor / 2.).into()),
    );
    styles.set(ParElem::spacing, Abs::zero().into());
    styles.set(ParElem::leading, Abs::zero().into());
    Ok(styles)
}

// Compact labels use the bundled family without local language or font overrides.
pub(super) fn label_font(
    world: Resources<'_>,
    size: Abs,
    bold: bool,
) -> Option<typst::text::FontInstance> {
    let variant = FontVariant {
        weight: if bold {
            FontWeight::BOLD
        } else {
            FontWeight::REGULAR
        },
        ..Default::default()
    };
    bundled_font(world, size, variant)
}

#[comemo::memoize]
fn bundled_font(
    world: Resources<'_>,
    size: Abs,
    variant: FontVariant,
) -> Option<typst::text::FontInstance> {
    let id = world.book().select("source sans 3", variant)?;
    Some(
        world
            .font(id)?
            .instantiate(variant, size, &Default::default()),
    )
}

#[comemo::memoize]
pub(super) fn label_width(world: Resources<'_>, value: &str, size: Abs, bold: bool) -> Option<Abs> {
    let font = label_font(world, size, bold)?;
    if value.trim() != value {
        return None;
    }
    latin::width(&font, value, size).or_else(|| latin_advance(&font, size, value))
}

pub(super) fn label_frame(
    world: Resources<'_>,
    value: &str,
    size: Abs,
    factor: u64,
    bold: bool,
) -> Option<typst::layout::Frame> {
    line_frame(world, value, size, factor, bold, Color::BLACK.into())
}

// Preserve the advances, offsets and cluster ranges for PDF output and extraction.
#[comemo::memoize]
pub(super) fn line_frame(
    world: Resources<'_>,
    value: &str,
    size: Abs,
    factor: u64,
    bold: bool,
    fill: typst::visualize::Paint,
) -> Option<typst::layout::Frame> {
    use typst::layout::{Frame, FrameItem};
    let font = label_font(world, size, bold)?;
    if value.trim() != value {
        return None;
    }
    let item = if let Some(glyphs) = latin::glyphs(&font, value) {
        typst::text::TextItem {
            font,
            size,
            fill,
            glyphs,
            text: value.into(),
            lang: Lang::ENGLISH,
            region: None,
            stroke: None,
        }
    } else {
        let shaped = shape_latin(&font, value)?;
        text_item(font, size, fill, value, &shaped)?
    };
    let half = f64::from_bits(factor) / 2.;
    let baseline = size * (half + 0.312);
    let mut frame = Frame::soft(Size::new(item.width(), baseline - size * (0.312 - half)));
    frame.set_baseline(baseline);
    frame.push(Point::with_y(baseline), FrameItem::Text(item));
    Some(frame)
}

fn text_item(
    font: typst::text::FontInstance,
    size: Abs,
    fill: typst::visualize::Paint,
    value: &str,
    shaped: &rustybuzz::GlyphBuffer,
) -> Option<typst::text::TextItem> {
    Some(typst::text::TextItem {
        glyphs: glyphs(&font, value, shaped)?,
        font,
        size,
        text: value.into(),
        lang: Lang::ENGLISH,
        region: None,
        fill,
        stroke: None,
    })
}

pub(super) fn glyphs(
    font: &typst::text::FontInstance,
    value: &str,
    shaped: &rustybuzz::GlyphBuffer,
) -> Option<Vec<typst::text::Glyph>> {
    use typst::text::Glyph;
    let end = u16::try_from(value.len()).ok()?;
    let infos = shaped.glyph_infos();
    let mut glyphs = Vec::with_capacity(infos.len());
    for (i, (info, pos)) in infos.iter().zip(shaped.glyph_positions()).enumerate() {
        let start = info.cluster as u16;
        let next = infos.get(i + 1).map_or(end, |g| g.cluster as u16);
        if next <= start || pos.y_offset != 0 || pos.y_advance != 0 {
            return None;
        }
        glyphs.push(Glyph {
            id: info.glyph_id as u16,
            x_advance: font.to_em(pos.x_advance),
            x_offset: font.to_em(pos.x_offset),
            y_advance: Em::zero(),
            y_offset: Em::zero(),
            range: start..next,
            span: (Span::detached(), start),
        });
    }
    Some(glyphs)
}

// Reuse the paragraph, not its layout: each flex track supplies its own width.
#[comemo::memoize]
pub(super) fn label(value: &str, size: u64, factor: u64, bold: bool) -> SourceResult<Content> {
    let mut styles = label_styles(f64::from_bits(size), f64::from_bits(factor))?;
    if bold {
        styles.set(TextElem::weight, FontWeight::BOLD);
    }
    styles.set(ParElem::justify, false);
    Ok(ParElem::new(TextElem::packed(value))
        .pack()
        .styled_with_map(styles))
}

impl Paragraph {
    // A word can cross style boundaries. Count it until a real break, not
    // the end of the run. Leave other fonts and complex scripts to Typst.
    fn words_fit(&self, width: f64, tracking: f64) -> bool {
        let advance = 2. * self.size + tracking.max(0.);
        let mut length = 0;
        self.runs.iter().all(|run| {
            run.family.is_none()
                && run.page.is_none()
                && run.text.bytes().all(|b| match b {
                    b' ' | b'\n' => {
                        length = 0;
                        true
                    }
                    b'!'..=b'~' => {
                        length += 1;
                        length as f64 * advance <= width
                    }
                    _ => false,
                })
        })
    }
}

impl Text {
    fn plain_paragraph(&self) -> Option<&Paragraph> {
        let [par] = self.paragraphs.as_slice() else {
            return None;
        };
        (self.bundled
            && !self.custom
            && !self.rich
            && self.family.eq_ignore_ascii_case("source sans 3")
            && self.align == "left"
            && self.lang.is_none()
            && self.tracking.is_none()
            && self.top.is_none()
            && self.bottom.is_none()
            && self.leading == 0.
            && par.heading.is_none())
        .then_some(par)
    }

    // On explicit sheets the counter values are already known. Only lower
    // a plain, fitting counter: links and overflow still need checked_label.
    pub(super) fn counter_label(&self, ctx: &nodes::Layout, width: f64) -> Option<Body> {
        let par = self.plain_paragraph()?;
        if par.check.as_deref() != Some("page")
            || self.color != [0, 0, 0, 255]
            || self.anchor.is_some()
            || par.wrapped.is_some()
            || par.inline
            || par.size <= 0.
            || self.factor < 1.
            || ctx.styles.get(TextElem::lang) != Lang::ENGLISH
            || ctx.styles.get(TextElem::region).is_some()
        {
            return None;
        }
        let bold = par.runs.first()?.bold;
        let mut value = String::new();
        for run in &par.runs {
            if run.page.is_some()
                || run.href.is_some()
                || run.family.is_some()
                || run.color.is_some()
                || run.bold != bold
                || run.italic
                || run.underline
                || run.strike
            {
                return None;
            }
            value.push_str(&run.text);
        }
        if !plain::eligible(&value) || value.ends_with(' ') {
            return None;
        }
        let frame = label_frame(
            ctx.engine.world,
            &value,
            Abs::pt(par.size),
            self.factor.to_bits(),
            bold,
        )?;
        (frame.width().to_pt() <= width).then_some(Body::Label(value, par.size, self.factor, bold))
    }

    pub(super) fn plain_size(&self) -> Option<Abs> {
        let par = self.plain_paragraph()?;
        let [run] = par.runs.as_slice() else {
            return None;
        };
        (!run.bold
            && !run.italic
            && run.family.is_none()
            && !run.underline
            && !run.strike
            && run.href.is_none()
            && run.page.is_none())
        .then(|| Abs::pt(par.size))
    }

    pub(super) fn words_fit(&self, width: f64) -> bool {
        let [par] = self.paragraphs.as_slice() else {
            return false;
        };
        !self.custom
            && self.bundled
            && !self.rich
            && par.words_fit(width, self.tracking.unwrap_or_default())
    }

    pub(super) fn empty(&self) -> bool {
        self.paragraphs.is_empty() && self.anchor.is_none()
    }

    pub(super) fn layout_paragraphs(
        &mut self,
        ctx: &mut nodes::Layout,
        width: f64,
        path: &str,
    ) -> SourceResult<()> {
        for par in &mut self.paragraphs {
            if par.wrap
                && self.rich
                && !self.custom
                && self.bundled
                && self.fallback.is_none()
                && par.words_fit(width, self.tracking.unwrap_or_default())
            {
                par.wrap = false;
            }
            if let Some(mut node) = par.node.take() {
                let [left, _, right, _] = par.padding.unwrap_or_default();
                let available = width - left - right;
                let cap = node
                    .max_width
                    .and_then(|v| v.resolve(available))
                    .unwrap_or(available);
                node.max_width = Some(nodes::Length::Fixed(cap.min(available)));
                par.image = Some(Box::new(node.layout(
                    ctx,
                    width - left - right,
                    None,
                    path,
                )?));
            }
        }
        Ok(())
    }

    fn supports_styled_lines(&self) -> bool {
        self.bundled
            && !self.custom
            && self.family.eq_ignore_ascii_case("source sans 3")
            && self.align != "justify"
            && self.lang.is_none()
            && self.tracking.unwrap_or_default() >= 0.
            && self.anchor.is_none()
    }

    pub(super) fn content(self, job: Resources<'_>, unconstrained: bool) -> SourceResult<Content> {
        let span = Span::detached();
        if self.factor < 1. {
            typst::diag::bail!(span, "Invalid line height");
        }
        // A line-limit show rule must see the original paragraph.
        let styled_lines = unconstrained && self.supports_styled_lines();
        let mut styles = Styles::new();
        if let Some(tag) = &self.lang {
            language(&mut styles, tag)?;
        }
        let align = match self.align.as_str() {
            "center" => HAlignment::Center,
            "right" => HAlignment::Right,
            "left" | "justify" => HAlignment::Left,
            _ => typst::diag::bail!(span, "Invalid text alignment"),
        };
        styles.set(AlignElem::alignment, Alignment::H(align));
        let fonts = |family: &str| {
            let mut list = vec![FontFamily::new(family)];
            for name in [
                self.fallback.as_deref(),
                self.bundled.then_some("Source Sans 3"),
            ]
            .into_iter()
            .flatten()
            {
                let font = FontFamily::new(name);
                if !list.contains(&font) {
                    list.push(font);
                }
            }
            FontList(list)
        };
        styles.set(TextElem::font, fonts(&self.family));
        styles.set(TextElem::fill, color(self.color).into());
        if let Some(tracking) = self.tracking {
            styles.set(TextElem::tracking, Abs::pt(tracking).into());
        }
        // Center Source Sans 3's 1.024em ascender and -0.4em descender on the line.
        let top = match self.top.as_deref() {
            None => TopEdge::Length(Em::new(self.factor / 2. + 0.312).into()),
            Some("ascender") => TopEdge::Metric(TopEdgeMetric::Ascender),
            Some("cap-height") => TopEdge::Metric(TopEdgeMetric::CapHeight),
            Some("x-height") => TopEdge::Metric(TopEdgeMetric::XHeight),
            _ => typst::diag::bail!(span, "Invalid top edge"),
        };
        let bottom = match self.bottom.as_deref() {
            None => BottomEdge::Length(Em::new(0.312 - self.factor / 2.).into()),
            Some("baseline") => BottomEdge::Metric(BottomEdgeMetric::Baseline),
            Some("descender") => BottomEdge::Metric(BottomEdgeMetric::Descender),
            _ => typst::diag::bail!(span, "Invalid bottom edge"),
        };
        styles.set(TextElem::top_edge, top);
        styles.set(TextElem::bottom_edge, bottom);
        if self.rich {
            let costs = Value::Dict(dict!["widow" => Ratio::zero(), "orphan" => Ratio::zero()]);
            styles.set(TextElem::costs, costs.cast().at(span)?);
        }
        let mut children = vec![];
        let mut anchor = self
            .anchor
            .map(|id| references::anchor(MetadataElem::new(Value::None).pack(), &id));
        for par in self.paragraphs {
            if par.size <= 0. || par.heading.is_some_and(|level| level.get() > 6) {
                typst::diag::bail!(span, "Invalid paragraph dimensions");
            }
            if par.gap != 0. {
                children.push(VElem::new(Abs::pt(par.gap).into()).with_weak(true).pack());
            }
            if let Some(image) = par.image {
                let [left, top, right, bottom] = par.padding.unwrap_or_default().map(Abs::pt);
                children.push(
                    typst::layout::PadElem::new(image.content(job)?)
                        .with_left(left.into())
                        .with_top(top.into())
                        .with_right(right.into())
                        .with_bottom(bottom.into())
                        .pack(),
                );
                continue;
            }
            let mut base = Styles::new();
            base.set(TextElem::size, TextSize(Abs::pt(par.size).into()));
            if self.custom && self.rich && par.heading.is_some() {
                base.set(TextElem::weight, FontWeight::BOLD);
            } else if self.custom
                && !self.rich
                && let [run] = par.runs.as_slice()
            {
                base.set(
                    TextElem::weight,
                    if run.bold {
                        FontWeight::BOLD
                    } else {
                        FontWeight::REGULAR
                    },
                );
                if run.italic {
                    base.set(TextElem::style, FontStyle::Italic);
                }
            }
            let trimmed = self.top.is_some() || self.bottom.is_some();
            let inline = |runs: Vec<Run>| {
                let mut parts = Vec::with_capacity(runs.len());
                for run in runs {
                    parts.push(run.content(
                        par.size,
                        self.thickness,
                        trimmed,
                        self.lang.as_deref(),
                        &fonts,
                    )?);
                }
                Ok(Content::sequence(parts))
            };
            base.set(ParElem::justify, self.align == "justify");
            base.set(ParElem::spacing, Abs::zero().into());
            base.set(ParElem::leading, Abs::pt(self.leading).into());
            let mut body = if let Some(list) = par.list {
                list.content(job, inline)?
            } else {
                let mark = anchor.take();
                let paragraph_runs = |runs| -> SourceResult<Content> {
                    let mut body = inline(runs)?;
                    if let Some(mark) = &mark {
                        body = mark.clone() + body;
                    }
                    Ok(body)
                };
                let simple = styled_lines
                    && par.heading.is_none()
                    && (par.runs.len() == 1
                        || (self.rich
                            && self.align == "left"
                            && self.tracking.is_none()
                            && !trimmed
                            && self.leading == 0.))
                    && par.runs.iter().all(Run::simple);
                let runs = paragraph_runs(par.runs)?;
                if let Some(wrapped) = par.wrapped {
                    reference(runs, paragraph_runs(wrapped)?)
                } else if par.inline {
                    runs
                } else {
                    let paragraph = ParElem::new(runs);
                    match par.check.as_deref() {
                        Some("vertical") => checked_label::<true, true>(paragraph),
                        Some("link") => checked_label::<true, false>(paragraph),
                        Some("page") => checked_label::<false, false>(paragraph),
                        _ if par.wrap => wrap(paragraph),
                        _ if simple => plain::styled_block(paragraph),
                        _ => paragraph.pack(),
                    }
                }
            };
            if let Some(level) = par.heading {
                body = body.styled(TextElem::size.set(TextSize(Abs::pt(par.size).into())));
                body = HeadingElem::new(body).with_level(Custom(level)).pack();
                if let Some(id) = par.id {
                    body = references::anchor(body, &id);
                }
                // Override Typst's built-in heading gaps, retaining semantic PDF headings.
                let mut block = Styles::new();
                block.set(BlockElem::above, Custom(Abs::zero().into()));
                block.set(BlockElem::below, Custom(Abs::zero().into()));
                block.set(BlockElem::sticky, self.rich);
                body = body.styled(Recipe::new(
                    Some(Selector::Elem(HeadingElem::ELEM, None)),
                    Transformation::Style(block),
                    span,
                ));
            }
            // With an explicit face and full line boxes the ascender and
            // descender are known before layout. Keep the probe for fallback
            // glyphs, trimmed edges and sticky rich text headings.
            if self.custom
                && !(self.rich && par.heading.is_some())
                && !trimmed
                && let Some(face) = primary_face(job, StyleChain::new(&styles).chain(&base))
            {
                let size = Abs::pt(par.size);
                let (above, below) = face.edges(
                    TopEdge::Metric(TopEdgeMetric::Ascender),
                    BottomEdge::Metric(BottomEdgeMetric::Descender),
                    size,
                    typst::text::TextEdgeBounds::Zero,
                );
                let advance = size * self.factor;
                let ascent = above + (advance - (above + below)) / 2.;
                base.set(TextElem::top_edge, TopEdge::Length(ascent.into()));
                base.set(
                    TextElem::bottom_edge,
                    BottomEdge::Length((ascent - advance).into()),
                );
                base.set(ParElem::leading, Abs::zero().into());
            } else if self.custom {
                body = custom_paragraph(body, par.size * self.factor)
                    .with_sticky(self.rich && par.heading.is_some())
                    .pack();
            }
            children.push(body.styled_with_map(base));
        }
        // An empty plain Text can still be a destination.
        children.extend(anchor);
        Ok(Content::sequence(children).styled_with_map(styles))
    }
}
