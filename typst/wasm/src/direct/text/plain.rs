//! Shape compact labels once. Leave ambiguous wraps and page breaks to Typst.
use super::*;
use std::sync::Arc;
use typst::foundations::Construct;
use typst::layout::{Dir, Fragment, Frame, FrameItem};
use typst::text::{FontInstance, Glyph, TextItem};

#[typst::foundations::elem(Construct)]
struct PlainElem {
    #[required]
    #[internal]
    value: String,
    #[required]
    #[internal]
    size: Abs,
    #[required]
    #[internal]
    factor: u64,
    #[required]
    #[internal]
    bold: bool,
}

impl Construct for PlainElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal paragraph")
    }
}

pub(in crate::direct) fn eligible(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with(' ')
        && value.len() <= u16::MAX as usize
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b" .,;:!?".contains(&c))
}

fn horizontal(styles: StyleChain) -> bool {
    english_ltr(styles) && !styles.get(TextElem::hyphenate).unwrap_or(false)
}

pub(in crate::direct) fn english_ltr(styles: StyleChain) -> bool {
    styles.get(TextElem::lang) == Lang::ENGLISH
        && styles.get(TextElem::region).is_none()
        && styles.get(TextElem::dir).resolve(styles) == Dir::LTR
}

impl Text {
    pub(in crate::direct) fn simple_label(&self) -> bool {
        let [par] = self.paragraphs.as_slice() else {
            return false;
        };
        let [run] = par.runs.as_slice() else {
            return false;
        };
        self.supports_styled_lines()
            && run.simple()
            && !self.rich
            && par.gap == 0.
            && par.check.is_none()
            && !par.wrap
            && !par.inline
            && par.heading.is_none()
    }

    pub(in crate::direct) fn row_frame(
        &self,
        world: Resources,
        width: Option<Abs>,
    ) -> Option<(Content, Frame)> {
        if !self.simple_label() {
            return None;
        }
        let content = self.clone().content(world, false).ok()?;
        unwrapped(world, &content, width)
    }

    pub(in crate::direct) fn hard_lines(&self) -> Option<BlockElem> {
        let size = self.plain_size()?;
        let par = &self.paragraphs[0];
        let run = &par.runs[0];
        if self.anchor.is_some()
            || self.color != [0, 0, 0, 255]
            || run.color.is_some()
            || par.check.is_some()
            || par.inline
            || par.wrap
            || par.gap != 0.
            || self.factor < 1.
            || size <= Abs::zero()
            || !run.text.contains('\n')
            || !run
                .text
                .split('\n')
                .all(|s| eligible(s) && !s.ends_with(' '))
        {
            return None;
        }
        let plan = PlainElem::new(run.text.clone(), size, self.factor.to_bits(), false);
        Some(BlockElem::multi_layouter(
            Packed::new(plan),
            |plan, engine, locator, styles, regions| {
                if !regions.expand.y
                    && horizontal(styles)
                    && let Some(mut frames) = paginate(engine.world, plan, regions)
                {
                    // One logical paragraph, even when its lines cross a page.
                    let par = ParElem::new(TextElem::packed(plan.value.as_str())).pack();
                    tag_frames(&mut frames, par, engine, &mut locator.split(), true);
                    return Ok(Fragment::frames(frames));
                }
                let mut parts = Vec::new();
                for line in plan.value.split('\n') {
                    if !parts.is_empty() {
                        parts.push(LinebreakElem::new().pack());
                    }
                    parts.push(TextElem::packed(line));
                }
                let body = ParElem::new(Content::sequence(parts))
                    .pack()
                    .styled_with_map(label_styles(
                        plan.size.to_pt(),
                        f64::from_bits(plan.factor),
                    )?);
                typst_layout::layout_fragment(engine, &body, locator, styles, regions)
            },
        ))
    }
}

// A fixed sequence of unwrapped lines needs only the remaining region heights.
// Fall back if a widow or orphan would require moving a line between pages.
fn paginate(
    world: Resources<'_>,
    plan: &PlainElem,
    regions: typst::layout::Regions,
) -> Option<Vec<Frame>> {
    let mut lines = plan.value.split('\n').peekable();
    let mut frames = Vec::new();
    for size in regions.iter() {
        let mut frame = Frame::soft(Size::zero());
        let mut count = 0;
        while let Some(&value) = lines.peek() {
            let line = label_frame(world, value, plan.size, plan.factor, false)?;
            if !size.x.fits(line.width()) {
                return None;
            }
            let y = frame.height();
            if !size.y.fits(y + line.height()) {
                break;
            }
            if count == 0 {
                frame.set_baseline(line.baseline());
            }
            frame.size_mut().x.set_max(line.width());
            frame.size_mut().y += line.height();
            frame.push_frame(Point::with_y(y), line);
            lines.next();
            count += 1;
        }
        if count < 2 {
            return None;
        }
        if regions.expand.x {
            frame.size_mut().x = size.x;
        }
        frames.push(frame);
        if lines.peek().is_none() {
            return Some(frames);
        }
    }
    None
}

// Measure at natural width so soft breaks never bypass language-specific
// hyphenation. Rows expand to the track, rotated text keeps its natural size.
pub(in crate::direct) fn unwrapped(
    world: Resources,
    content: &Content,
    width: Option<Abs>,
) -> Option<(Content, Frame)> {
    let styled = content.to_packed::<typst::foundations::StyledElem>()?;
    let paragraph = styled.child.to_packed::<ParElem>()?;
    let styles = StyleChain::new(&styled.styles);
    let mut frame = styled_frame(world, paragraph, styles, Abs::inf(), false)?;
    if let Some(width) = width {
        if !width.fits(frame.width()) {
            return None;
        }
        frame.resize(
            Size::new(width, frame.height()),
            styles.resolve(AlignElem::alignment),
        );
    }
    Some((styled.child.clone(), frame))
}

pub(super) fn styled_block(par: ParElem) -> Content {
    BlockElem::multi_layouter(Packed::new(par), |par, engine, locator, styles, regions| {
        if !regions.expand.y
            && english_ltr(styles)
            && let Some(mut frame) =
                styled_frame(engine.world, par, styles, regions.size.x, regions.expand.x)
            && frame.height() <= regions.size.y
        {
            if regions.expand.x {
                frame.size_mut().x = regions.size.x;
            }
            tag_frame(
                &mut frame,
                par.pack_ref().clone(),
                engine,
                &mut locator.split(),
                true,
            );
            return Ok(Fragment::frame(frame));
        }
        typst_layout::layout_fragment(engine, par.pack_ref(), locator, styles, regions)
    })
    .pack()
}

fn styled_frame(
    world: Resources<'_>,
    par: &ParElem,
    styles: StyleChain,
    width: Abs,
    expand: bool,
) -> Option<Frame> {
    if let Some(run) = par.body.to_packed::<typst::foundations::StyledElem>() {
        return single_style(world, &run.child, styles.chain(&run.styles), width, expand);
    }
    let hyphenate = styles.get(TextElem::hyphenate).unwrap_or(false);
    let TopEdge::Length(top) = styles.get(TextElem::top_edge) else {
        return None;
    };
    let BottomEdge::Length(bottom) = styles.get(TextElem::bottom_edge) else {
        return None;
    };
    let size = styles.resolve(TextElem::size);
    let baseline = top.resolve(styles);
    let height = baseline - bottom.resolve(styles);
    let runs = &par.body.to_packed::<SequenceElem>()?.children;
    let mut items = Vec::with_capacity(runs.len());
    let mut value = String::new();
    for part in runs {
        let run = part.to_packed::<typst::foundations::StyledElem>()?;
        let text = run.child.to_packed::<TextElem>()?.text.as_str();
        let style = styles.chain(&run.styles);
        let font = bundled_font(world, size, typst::text::variant(style))?;
        // A style change inside a word can affect kerning across the boundary.
        if text.is_empty()
            || (!value.is_empty()
                && !value.ends_with(' ')
                && !text.starts_with(' ')
                && !(text.starts_with(['.', ',', ';', ':', '!', '?'])
                    && items
                        .last()
                        .is_some_and(|prev: &TextItem| prev.font != font)))
        {
            return None;
        }
        value.push_str(text);
        items.push(styled_item(&font, size, style, text)?);
    }
    if !eligible(&value) || !space_breaks(&value) {
        return None;
    }
    compose(&items, width, baseline, height, Em::zero(), hyphenate)
}

fn styled_item(font: &FontInstance, size: Abs, styles: StyleChain, text: &str) -> Option<TextItem> {
    let mut glyphs = latin::glyphs(font, text)?;
    let tracking = Em::from_length(styles.get(TextElem::tracking), size);
    if tracking != Em::zero() {
        for glyph in glyphs.split_last_mut()?.1 {
            glyph.x_advance += tracking;
        }
    }
    Some(TextItem {
        font: font.clone(),
        size,
        glyphs,
        text: text.into(),
        lang: Lang::ENGLISH,
        region: None,
        fill: styles.get_cloned(TextElem::fill),
        stroke: None,
    })
}

// Hard breaks keep one paragraph tag. Resolve both edges from the selected
// face, then align each line within the actual (possibly intrinsic) width.
fn single_style(
    world: Resources<'_>,
    body: &Content,
    styles: StyleChain,
    width: Abs,
    expand: bool,
) -> Option<Frame> {
    let size = styles.resolve(TextElem::size);
    let font = bundled_font(world, size, typst::text::variant(styles))?;
    let (baseline, descent) = font.edges(
        styles.get(TextElem::top_edge),
        styles.get(TextElem::bottom_edge),
        size,
        typst::text::TextEdgeBounds::Zero,
    );
    let height = baseline + descent;
    let leading = styles.resolve(ParElem::leading);
    let align = styles.resolve(AlignElem::alignment).x;
    let parts = body
        .to_packed::<SequenceElem>()
        .map_or(std::slice::from_ref(body), |seq| seq.children.as_slice());
    let mut lines = Vec::new();
    let mut natural = Abs::zero();
    for (i, part) in parts.iter().enumerate() {
        if i % 2 == 1 {
            part.to_packed::<LinebreakElem>()?;
            continue;
        }
        let text = part.to_packed::<TextElem>()?.text.as_str();
        // Typst hangs punctuation into the right margin before aligning.
        // The glyph table also covers separators with their own line-break
        // rules. Only use those when the complete line fits.
        if text.starts_with(' ')
            || text.ends_with(' ')
            || (align != typst::layout::FixedAlignment::Start
                && text.ends_with(['.', ',', ';', ':']))
        {
            return None;
        }
        let item = styled_item(&font, size, styles, text)?;
        let length = item.width();
        if !width.fits(length) {
            // English hyphenation only matters if the line actually wraps.
            if parts.len() != 1
                || !eligible(text)
                || !space_breaks(text)
                || leading != Abs::zero()
                || align != typst::layout::FixedAlignment::Start
            {
                return None;
            }
            let tracking = Em::from_length(styles.get(TextElem::tracking), size);
            let hyphenate = styles.get(TextElem::hyphenate).unwrap_or(false);
            if hyphenate && tracking != Em::zero() {
                return None;
            }
            return compose(&[item], width, baseline, height, tracking, hyphenate);
        }
        natural.set_max(length);
        lines.push((item, length));
    }
    let extent = if expand { width } else { natural };
    let mut frame = Frame::soft(Size::new(extent, Abs::zero()));
    frame.set_baseline(baseline);
    for (i, (item, length)) in lines.into_iter().enumerate() {
        if i > 0 {
            frame.size_mut().y += leading;
        }
        frame.push(
            Point::new(align.position(extent - length), frame.height() + baseline),
            FrameItem::Text(item),
        );
        frame.size_mut().y += height;
    }
    Some(frame)
}

pub(in crate::direct) fn block(value: String, size: f64, factor: f64, bold: bool) -> BlockElem {
    let plan = Packed::new(PlainElem::new(value, Abs::pt(size), factor.to_bits(), bold));
    BlockElem::multi_layouter(plan, |plan, engine, locator, styles, regions| {
        if !regions.expand.y
            && regions.size.x > Abs::zero()
            && horizontal(styles)
            && let Some(mut frame) = paragraph(
                engine.world,
                &plan.value,
                plan.size,
                plan.factor,
                plan.bold,
                regions.size.x,
            )
            && frame.height() <= regions.size.y
        {
            if regions.expand.x {
                frame.size_mut().x = regions.size.x;
            }
            let par = ParElem::new(TextElem::packed(plan.value.as_str())).pack();
            tag_frame(&mut frame, par, engine, &mut locator.split(), true);
            return Ok(Fragment::frame(frame));
        }
        let body = label(
            &plan.value,
            plan.size.to_pt().to_bits(),
            plan.factor,
            plan.bold,
        )?;
        typst_layout::layout_fragment(engine, &body, locator, styles, regions)
    })
}

// Source Sans 3 has no Latin kerning or ligatures across spaces. Shape
// groups of words so different labels can share the unchanged parts of a
// description. Keep the space with the preceding word and restore offsets
// into the original string for PDF selection and line breaking.
#[comemo::memoize]
fn chunk(font: &FontInstance, value: &str) -> Option<Arc<Vec<Glyph>>> {
    let shaped = shape_latin_run(font, value)?;
    Some(Arc::new(super::glyphs(font, value, &shaped)?))
}

pub(in crate::direct) fn advances(font: &FontInstance, value: &str) -> Option<Vec<Glyph>> {
    if let Some(glyphs) = latin::glyphs(font, value) {
        return Some(glyphs);
    }
    if value.len() < 64 {
        return super::glyphs(font, value, &shape_latin_run(font, value)?);
    }
    let mut glyphs = Vec::with_capacity(value.len());
    let mut start = 0;
    for end in value
        .match_indices(' ')
        .map(|(i, _)| i + 1)
        .step_by(6)
        .skip(1)
        .chain([value.len()])
    {
        if end == start {
            break;
        }
        let offset = start as u16;
        glyphs.extend(
            chunk(font, &value[start..end])?
                .iter()
                .cloned()
                .map(|mut glyph| {
                    glyph.range.start += offset;
                    glyph.range.end += offset;
                    glyph.span.1 += offset;
                    glyph
                }),
        );
        start = end;
    }
    Some(glyphs)
}

#[comemo::memoize]
pub(in crate::direct) fn paragraph(
    world: Resources<'_>,
    value: &str,
    size: Abs,
    factor: u64,
    bold: bool,
    width: Abs,
) -> Option<Frame> {
    let font = label_font(world, size, bold)?;
    let glyphs = advances(&font, value)?;
    let item = TextItem {
        font,
        size,
        glyphs,
        text: value.into(),
        lang: Lang::ENGLISH,
        region: None,
        fill: Color::BLACK.into(),
        stroke: None,
    };
    let half = f64::from_bits(factor) / 2.;
    let baseline = size * (half + 0.312);
    let height = baseline - size * (0.312 - half);
    let mut frame = Frame::soft(Size::new(Abs::zero(), height));
    frame.set_baseline(baseline);
    let natural = item.width();
    if width.fits(natural) {
        frame.size_mut().x = natural;
        frame.push(Point::with_y(baseline), FrameItem::Text(item));
        return Some(frame);
    }
    if !space_breaks(value) {
        return None;
    }
    compose(&[item], width, baseline, height, Em::zero(), false)
}

// Break at the last fitting space across all runs, then emit one text item
// per style on that line. A run boundary by itself is not a line break.
fn compose(
    items: &[TextItem],
    width: Abs,
    baseline: Abs,
    height: Abs,
    tracking: Em,
    hyphenate: bool,
) -> Option<Frame> {
    let mut frame = Frame::soft(Size::zero());
    frame.set_baseline(baseline);
    let mut start = (0, 0);
    let mut used = Em::zero();
    let mut last = None;
    let end = (items.len() - 1, items.last()?.glyphs.len());
    for (run, item) in items.iter().enumerate() {
        for (i, glyph) in item.glyphs.iter().enumerate() {
            used += glyph.x_advance;
            if item.text.as_bytes()[glyph.range.start as usize] == b' ' && (run, i + 1) != end {
                last = Some(((run, i + 1), used));
            }
            // A candidate line ends before the next inter-cluster gap. The
            // final glyph of the paragraph already excludes that gap.
            let gap = if (run, i + 1) == end {
                Em::zero()
            } else {
                tracking
            };
            if !width.fits((used - gap).at(item.size)) {
                let (boundary, previous) = last.take()?;
                // Only the word that crossed the edge could extend this line.
                // Use Typst's English dictionary and let Typst take over if
                // even the first syllable plus a hyphen would fit.
                if hyphenate && (run, i + 1) != boundary {
                    if run != boundary.0 && boundary.1 != items[boundary.0].glyphs.len() {
                        return None;
                    }
                    let first = if run == boundary.0 { boundary.1 } else { 0 };
                    let offset = item.glyphs[first].range.start as usize;
                    let word = item.text[offset..]
                        .split(' ')
                        .next()?
                        .trim_end_matches(|c: char| c.is_ascii_punctuation());
                    if !word.bytes().all(|c| c.is_ascii_alphabetic()) {
                        return None;
                    }
                    let syllable = hypher::hyphenate(word, hypher::Lang::English).next()?;
                    if syllable.len() < word.len() {
                        let prefix = latin::width(&item.font, syllable, item.size)?;
                        let dash = latin::width(&item.font, "-", item.size)?;
                        if width.fits(previous.at(item.size) + prefix + dash) {
                            return None;
                        }
                    }
                }
                push_line(&mut frame, items, start, boundary, height, true);
                start = boundary;
                used -= previous;
                if !width.fits((used - gap).at(item.size)) {
                    return None;
                }
            }
        }
    }
    push_line(&mut frame, items, start, end, height, false);
    Some(frame)
}

fn push_line(
    frame: &mut Frame,
    items: &[TextItem],
    first: (usize, usize),
    last: (usize, usize),
    height: Abs,
    trim: bool,
) {
    let mut x = Abs::zero();
    let y = frame.height() + frame.baseline();
    for (i, item) in items.iter().enumerate().take(last.0 + 1).skip(first.0) {
        let start = if i == first.0 { first.1 } else { 0 };
        let end = if i == last.0 {
            last.1
        } else {
            item.glyphs.len()
        };
        if start == end {
            continue;
        }
        let line = slice(item, start, end, trim && i == last.0);
        let pos = Point::new(x, y);
        x += line.width();
        frame.push(pos, FrameItem::Text(line));
    }
    frame.size_mut().y += height;
    frame.size_mut().x.set_max(x);
}

fn slice(item: &TextItem, start: usize, end: usize, trim: bool) -> TextItem {
    let mut glyphs = item.glyphs[start..end].to_vec();
    let offset = glyphs[0].range.start;
    let limit = glyphs.last().unwrap().range.end;
    for glyph in &mut glyphs {
        glyph.range.start -= offset;
        glyph.range.end -= offset;
    }
    // Keep the breaking space for copy/paste, without advancing the line.
    if trim {
        glyphs.last_mut().unwrap().x_advance = Em::zero();
    }
    TextItem {
        text: item.text[offset as usize..limit as usize].into(),
        glyphs,
        font: item.font.clone(),
        size: item.size,
        lang: item.lang,
        region: item.region,
        fill: item.fill.clone(),
        stroke: None,
    }
}
