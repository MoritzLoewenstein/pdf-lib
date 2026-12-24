//! Shape compact labels once, then break only at unambiguous spaces. Typst
//! still owns pagination when the whole paragraph cannot stay in this region.
use super::*;
use typst::foundations::Construct;
use typst::layout::{Dir, Fragment, Frame, FrameItem};
use typst::text::TextItem;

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

pub(in crate::direct) fn block(value: String, size: f64, factor: f64, bold: bool) -> BlockElem {
    let plan = Packed::new(PlainElem::new(value, Abs::pt(size), factor.to_bits(), bold));
    BlockElem::multi_layouter(plan, |plan, engine, locator, styles, regions| {
        if !regions.expand.y
            && regions.size.x > Abs::zero()
            && styles.get(TextElem::lang) == Lang::ENGLISH
            && styles.get(TextElem::region).is_none()
            && styles.get(TextElem::dir).resolve(styles) == Dir::LTR
            && !styles.get(TextElem::hyphenate).unwrap_or(false)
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

#[comemo::memoize]
fn paragraph(
    world: Resources<'_>,
    value: &str,
    size: Abs,
    factor: u64,
    bold: bool,
    width: Abs,
) -> Option<Frame> {
    let font = label_font(world, size, bold)?;
    let shaped = shape_latin_run(&font, value)?;
    let item = text_item(font, size, Color::BLACK.into(), value, &shaped)?;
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

    let mut start = 0;
    let mut used = Em::zero();
    let mut last = None;
    for (i, glyph) in item.glyphs.iter().enumerate() {
        if value.as_bytes()[glyph.range.start as usize] == b' ' && i + 1 < item.glyphs.len() {
            last = Some((i + 1, used + glyph.x_advance));
        }
        used += glyph.x_advance;
        if !width.fits(used.at(size)) {
            let (end, previous) = last.take()?;
            push_line(&mut frame, &item, start, end, height);
            start = end;
            used -= previous;
            if !width.fits(used.at(size)) {
                return None;
            }
        }
    }
    push_line(&mut frame, &item, start, item.glyphs.len(), height);
    Some(frame)
}

fn push_line(frame: &mut Frame, item: &TextItem, start: usize, end: usize, height: Abs) {
    let mut glyphs = item.glyphs[start..end].to_vec();
    let offset = glyphs[0].range.start;
    let limit = glyphs.last().unwrap().range.end;
    for glyph in &mut glyphs {
        glyph.range.start -= offset;
        glyph.range.end -= offset;
    }
    // Keep the breaking space for copy/paste, without advancing the line.
    if end < item.glyphs.len() {
        glyphs.last_mut().unwrap().x_advance = Em::zero();
    }
    let line = TextItem {
        text: item.text[offset as usize..limit as usize].into(),
        glyphs,
        font: item.font.clone(),
        size: item.size,
        lang: item.lang,
        region: item.region,
        fill: item.fill.clone(),
        stroke: None,
    };
    if start > 0 {
        frame.size_mut().y += height;
    }
    frame.size_mut().x.set_max(line.width());
    frame.push(
        Point::with_y(frame.height() - height + frame.baseline()),
        FrameItem::Text(line),
    );
}
