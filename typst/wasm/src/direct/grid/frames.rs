//! Compose already-sized tracks. Typst still shapes every paragraph and owns
//! all pagination; no measured frame (or its locations) is reused at another site.
use super::*;
use typst::foundations::{Resolve, Synthesize};
use typst::layout::{Fragment, Frame, Regions};

pub(super) fn plain(item: &Item) -> bool {
    item.limit.is_none()
        && item.minimum.is_none()
        && item.grow.is_none()
        && item.borders.is_none()
        && item.radii.is_none()
        && item.background.is_none()
        && item.align.is_none()
        && item.id.is_none()
        && item.href.is_none()
        && !item.sticky
        && !item.flex
}

impl Line {
    pub(super) fn simple_row(&self) -> bool {
        !self.table
            && self.available.is_none()
            && self.fill.is_none()
            && self.background.is_none()
            && self.tile.is_none()
            && matches!(self.rows.as_slice(), [None])
            && self.gutters.iter().all(|gap| *gap >= 0.)
            && self.columns.len() == self.cells.len()
            && self
                .columns
                .iter()
                .all(|c| matches!(c, Some(Track::Fixed(w)) if *w > 0.))
            && self.cells.iter().all(|cell| {
                matches!(cell.align, Align::Start | Align::Stretch)
                    && cell.inset == [0.; 4]
                    && cell.stroke == 0.
                    && cell.fill.is_none()
                    && cell.background.is_none()
                    && cell.span.is_none()
                    && cell.limit.is_none()
                    && !cell.flex
                    && cell.item.as_deref().is_some_and(|item| {
                        plain(item)
                            && item.fill.is_none()
                            && item.height.is_none()
                            && match &item.body {
                                Body::Label(..) => true,
                                Body::Column(items) => {
                                    !items.is_empty()
                                        && items.iter().all(|child| {
                                            matches!(child.body, Body::Label(..))
                                                && plain(child)
                                                && child.height.is_none()
                                                && child.fill.is_none()
                                        })
                                }
                                _ => false,
                            }
                    })
            })
    }
}

pub(super) fn row(
    grid: &Packed<GridElem>,
    engine: &mut Engine,
    locator: Locator,
    styles: StyleChain,
    regions: Regions,
) -> SourceResult<Fragment> {
    let fallback = |engine| {
        typst_layout::layout_fragment(engine, grid.pack_ref(), locator.relayout(), styles, regions)
    };
    if styles.get(TextElem::dir).resolve(styles) != Dir::LTR || regions.size.y <= Abs::zero() {
        return fallback(engine);
    }
    let mut resolved = grid.clone();
    resolved.synthesize(engine, styles)?;
    let tracks = resolved.grid.as_ref().unwrap();
    // The grid normally supplies the alignment, not the parent of the row.
    let mut local = Styles::new();
    local.set(
        AlignElem::alignment,
        Alignment::Both(HAlignment::Left, VAlignment::Top),
    );
    let styles = styles.chain(&local);
    let mut locators = locator.relayout().split();
    let mut output = Frame::soft(Size::zero());
    let mut x = Abs::zero();
    for (i, track) in tracks.cols.iter().enumerate() {
        let Sizing::Rel(length) = track else {
            return fallback(engine);
        };
        let width = length.resolve(styles).relative_to(regions.size.x);
        if let Some(cell) = tracks.cell(i, 0) {
            let Some(cell) = cell.body.to_packed::<GridCell>() else {
                return fallback(engine);
            };
            let region = Region::new(Size::new(width, Abs::inf()), Axes::new(true, false));
            let mut frame =
                typst_layout::layout_frame(engine, &cell.body, locators.next(&i), styles, region)?;
            // A row that does not fit may split inside any of its paragraphs.
            // Retry with the original grid and the complete region sequence.
            if frame.height() > regions.size.y || frame.height() <= Abs::zero() {
                return fallback(engine);
            }
            let mut cell = cell.clone();
            cell.is_repeated.set(false);
            tag_frame(&mut frame, cell.pack(), engine, &mut locators, true);
            output.size_mut().y.set_max(frame.height());
            output.push_frame(Point::new(x, Abs::zero()), frame);
        }
        x += width;
    }
    output.size_mut().x = x;
    tag_frame(&mut output, resolved.pack(), engine, &mut locators, false);
    Ok(Fragment::frame(output))
}

// Only unbreakable checked cells can arrange an entire column this way. The
// real grid still checks track heights and lays out rows, gaps and headers.
#[derive(Clone, Debug, Hash, PartialEq)]
pub(super) enum Part {
    Stack(Vec<Content>, Abs),
    Solid(Frame),
}

#[typst::foundations::elem(Construct)]
pub(super) struct CardElem {
    #[required]
    #[internal]
    parts: Vec<(Abs, Part)>,
    #[required]
    #[internal]
    width: Abs,
    #[required]
    #[internal]
    inset: [Abs; 4],
}

impl Construct for CardElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal card element");
    }
}

pub(super) fn card(item: &Item) -> SourceResult<Option<Content>> {
    let Body::Column(items) = &item.body else {
        return Ok(None);
    };
    if !plain(item) || item.height.is_some() || item.fill.is_some() {
        return Ok(None);
    }
    // Cell wraps node content in an unbreakable column. Only elide a
    // transparent wrapper when its child occupies exactly the same track.
    if let [child] = items.as_slice()
        && matches!(child.body, Body::Column(_))
        && item.inset.is_none()
        && child.gap == 0.
        && child.width == item.width
    {
        return card(child);
    }
    let Some(width) = item.width else {
        return Ok(None);
    };
    if !items
        .iter()
        .any(|child| matches!(child.body, Body::Grid(_)))
    {
        return Ok(None);
    }
    let mut parts = Vec::with_capacity(items.len());
    for child in items {
        if !plain(child) || child.inset.is_some() || child.gap < 0. {
            return Ok(None);
        }
        let part = match (&child.body, child.width, child.height, child.fill) {
            (Body::Grid(grid), _, None, None) if grid.row => {
                let [line] = grid.lines.as_slice() else {
                    return Ok(None);
                };
                let (Some(gap), Some([size, factor])) = (line.stack, line.labels) else {
                    return Ok(None);
                };
                let mut labels = Vec::with_capacity(line.cells.len());
                for cell in &line.cells {
                    let Some(value) = cell.label.as_deref().filter(|_| cell.fits) else {
                        return Ok(None);
                    };
                    labels.push(stack_label(value, size, factor, cell.bold)?);
                }
                Part::Stack(labels, Abs::pt(gap))
            }
            (Body::Column(empty), Some(w), Some(h), Some(fill))
                if empty.is_empty() && w > 0. && h > 0. =>
            {
                let mut rect = Frame::hard(Size::new(Abs::pt(w), Abs::pt(h)));
                rect.fill(color(fill));
                Part::Solid(rect)
            }
            _ => return Ok(None),
        };
        parts.push((Abs::pt(child.gap), part));
    }
    Ok(Some(
        CardElem::new(
            parts,
            Abs::pt(width),
            item.inset.unwrap_or_default().map(Abs::pt),
        )
        .pack(),
    ))
}

impl CardElem {
    pub(super) fn layout(
        &self,
        engine: &mut Engine,
        locator: Locator,
        styles: StyleChain,
    ) -> SourceResult<Frame> {
        let [left, top, _, bottom] = self.inset;
        let mut out = Frame::hard(Size::zero());
        let mut locators = locator.split();
        let mut y = top;
        let natural = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
        for (spacing, part) in &self.parts {
            y += *spacing;
            match part {
                Part::Solid(rect) => {
                    out.push_frame(Point::new(left, y), rect.clone());
                    y += rect.height();
                }
                Part::Stack(labels, gap) => {
                    let mut x = left;
                    let mut height = Abs::zero();
                    for label in labels {
                        let frame = typst_layout::layout_frame(
                            engine,
                            label,
                            locators.next(&label.span()),
                            styles,
                            natural,
                        )?;
                        let at = Point::new(x, y);
                        x += frame.width() + *gap;
                        height.set_max(frame.height());
                        out.push_frame(at, frame);
                    }
                    y += height;
                }
            }
        }
        out.set_size(Size::new(self.width, y + bottom));
        Ok(out)
    }
}
