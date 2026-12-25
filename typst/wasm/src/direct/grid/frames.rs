//! Compose already-sized tracks. Typst owns pagination and cell semantics.
use super::*;
use typst::foundations::{Resolve, Synthesize};
use typst::layout::{Fragment, Frame, FrameItem, Regions};
use typst::model::ArtifactKind;
use typst::visualize::{FixedStroke, Geometry, ImageElem};
use typst_utils::Numeric;

#[typst::foundations::elem(Construct)]
struct UniformElem {
    #[required]
    #[internal]
    body: Content,
    #[required]
    #[internal]
    label_styles: Styles,
    #[required]
    #[internal]
    labels: Vec<Frame>,
    #[required]
    #[internal]
    widths: Vec<Abs>,
    #[required]
    #[internal]
    inset: Point,
    #[required]
    #[internal]
    height: Abs,
    #[required]
    #[internal]
    stroke: Abs,
    #[required]
    #[internal]
    cover: Option<Packed<ImageElem>>,
}

impl Construct for UniformElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal uniform grid");
    }
}

// Uniform tables have no spans, headers or explicit positions. Resolve the
// shared cell properties once (including Typst's stroke folding), but keep
// each cell's own body, fill and coordinates in the synthesized table tag.
fn uniform_table(
    table: &Packed<TableElem>,
    styles: StyleChain,
) -> Option<typst::layout::resolve::CellGrid> {
    use typst::layout::Celled;
    use typst::layout::resolve::{Cell, CellGrid, ResolvableCell};
    use typst::model::TableCellKind;

    let TableChild::Item(TableItem::Cell(first)) = table.children.first()? else {
        return None;
    };
    if styles.has(TableCell::x) || styles.has(TableCell::y) || styles.has(TableCell::rowspan) {
        return None;
    }
    let (Celled::Value(fill), Celled::Value(align), Celled::Value(inset), Celled::Value(stroke)) = (
        &table.fill.get_ref(styles).v,
        &table.align.get_ref(styles).v,
        table.inset.get_cloned(styles).v,
        table.stroke.get_cloned(styles).v,
    ) else {
        return None;
    };
    let template = first.clone().resolve_cell(
        0,
        0,
        fill,
        *align,
        inset,
        stroke.resolve(styles),
        true,
        styles,
        Custom(TableCellKind::Data),
    );
    let columns = &table.columns.get_ref(styles).0;
    let rows = &table.rows.get_ref(styles).0;
    let cells = table.children.iter().enumerate().map(|(i, child)| {
        let TableChild::Item(TableItem::Cell(cell)) = child else {
            unreachable!()
        };
        let mut body = template.body.clone();
        let resolved = body.to_packed_mut::<TableCell>().unwrap();
        resolved.body = cell.body.clone();
        resolved.x.set(Custom(i % columns.len()));
        resolved.y.set(Custom(i / columns.len()));
        let fill = cell.fill.get_cloned(styles).unwrap_or_else(|| fill.clone());
        resolved.fill.set(Custom(fill.clone()));
        Cell {
            body,
            fill,
            stroke: template.stroke.clone(),
            ..template
        }
    });
    Some(CellGrid::new(
        Axes::new(columns, rows),
        Axes::new(
            &table.column_gutter.get_ref(styles).0,
            &table.row_gutter.get_ref(styles).0,
        ),
        cells,
    ))
}

// Only whole, single-line grids have a known height before pagination. Keep
// the original semantic element for synthesis and for any region that splits.
pub(super) fn uniform(
    body: Content,
    label_styles: Styles,
    style: Uniform,
    labels: Vec<Frame>,
    cover: Option<Packed<ImageElem>>,
) -> Content {
    let [l, t, r, b] = style.inset.map(Abs::pt);
    let widths = style
        .widths
        .into_iter()
        .map(|w| Abs::pt(w) + l + r)
        .collect();
    let height = labels[0].height() + t + b;
    let plan = UniformElem::new(
        body,
        label_styles,
        labels,
        widths,
        Point::new(l, t),
        height,
        Abs::pt(style.stroke),
        cover,
    );
    BlockElem::multi_layouter(
        Packed::new(plan),
        |plan, engine, locator, styles, regions| {
            let fallback = styles.chain(&plan.label_styles);
            let columns = plan.widths.len();
            let rows = plan.labels.len() / columns;
            let size = Size::new(plan.widths.iter().copied().sum(), plan.height * rows as f64);
            if size.y > regions.size.y
                || size.x > regions.size.x + Abs::pt(0.001)
                || regions.expand.y
                || styles.get(TextElem::dir).resolve(styles) != Dir::LTR
            {
                return typst_layout::layout_fragment(
                    engine, &plan.body, locator, fallback, regions,
                );
            }
            let mut body = plan.body.clone();
            let grid = if let Some(table) = body.to_packed_mut::<TableElem>() {
                if let Some(grid) = uniform_table(table, styles) {
                    table.grid = Some(Arc::new(grid));
                } else {
                    table.synthesize(engine, styles)?;
                }
                table.grid.as_ref().unwrap()
            } else {
                let grid = body.to_packed_mut::<GridElem>().unwrap();
                grid.synthesize(engine, styles)?;
                grid.grid.as_ref().unwrap()
            };
            // Fractional tracks fill their final region. A nested layout can
            // supply a wider region than the one used for the fit check.
            if (size.x - regions.size.x).abs() > Abs::pt(0.001)
                && grid.cols.iter().any(|col| matches!(col, Sizing::Fr(_)))
            {
                return typst_layout::layout_fragment(
                    engine, &plan.body, locator, fallback, regions,
                );
            }
            // Match the placed layer's half-stroke pad on all four edges.
            // Text padding does not shrink the background's painting area.
            let mut covers = Vec::new();
            if let Some(cover) = &plan.cover {
                if plan.height <= plan.stroke || plan.widths.iter().any(|&w| w <= plan.stroke) {
                    return typst_layout::layout_fragment(
                        engine, &plan.body, locator, fallback, regions,
                    );
                }
                let image = cover.decode(engine, styles)?;
                for &width in &plan.widths {
                    let area = Size::new(width - plan.stroke, plan.height - plan.stroke);
                    covers.push(image::cell_cover(&image, area));
                }
            }
            let mut locators = locator.split();
            let mut output = Frame::soft(size);
            let mut paint = Vec::with_capacity(if plan.stroke > Abs::zero() {
                4 * grid.entries.len()
            } else {
                0
            });
            let mut x = Abs::zero();
            for (i, entry) in grid.entries.iter().enumerate() {
                let cell = entry.as_cell().unwrap();
                let mut tag = cell.body.clone();
                if let Some(cell) = tag.to_packed_mut::<TableCell>() {
                    cell.is_repeated.set(false);
                } else {
                    tag.to_packed_mut::<GridCell>()
                        .unwrap()
                        .is_repeated
                        .set(false);
                }
                let col = i % columns;
                if col == 0 {
                    x = Abs::zero();
                }
                let pos = Point::new(x, plan.height * (i / columns) as f64);
                x += plan.widths[col];
                let cell_size = Size::new(plan.widths[col], plan.height);
                if let Some(fill) = &cell.fill {
                    paint.push((
                        pos,
                        FrameItem::Shape(
                            Geometry::Rect(cell_size).filled(fill.clone()),
                            Span::detached(),
                        ),
                    ));
                }
                if let Some(cover) = covers.get(col) {
                    let mut frame = Frame::soft(cell_size);
                    let mut layer = cover.clone();
                    let artifact = Content::empty().artifact(ArtifactKind::Background);
                    tag_frame(&mut layer, artifact, engine, &mut locators, false);
                    frame.push_frame(Point::splat(plan.stroke / 2.), layer);
                    frame.push_frame(plan.inset, plan.labels[i].clone());
                    tag_frame(&mut frame, tag, engine, &mut locators, true);
                    output.push_frame(pos, frame);
                } else {
                    let (start, end) = frame_tags(tag, engine, &mut locators, true);
                    output.push(pos, start);
                    output.push_frame(pos + plan.inset, plan.labels[i].clone());
                    output.push(pos, end);
                }
            }
            if plan.stroke > Abs::zero() {
                let stroke = FixedStroke {
                    thickness: plan.stroke,
                    ..Default::default()
                };
                let half = plan.stroke / 2.;
                // Typst paints both sides of each zero-width gutter. Merging
                // adjacent strokes changes antialiasing at fractional positions.
                let vertical = Geometry::Line(Point::with_y(plan.height + plan.stroke))
                    .stroked(stroke.clone());
                let mut x = Abs::zero();
                for &width in &plan.widths {
                    for edge in [x, x + width] {
                        for row in 0..rows {
                            paint.push((
                                Point::new(edge, plan.height * row as f64 - half),
                                FrameItem::Shape(vertical.clone(), Span::detached()),
                            ));
                        }
                    }
                    x += width;
                }
                for row in 0..rows {
                    for edge in [row, row + 1] {
                        let mut x = Abs::zero();
                        for &width in &plan.widths {
                            let line = Geometry::Line(Point::with_x(width + plan.stroke))
                                .stroked(stroke.clone());
                            paint.push((
                                Point::new(x - half, plan.height * edge as f64),
                                FrameItem::Shape(line, Span::detached()),
                            ));
                            x += width;
                        }
                    }
                }
            }
            output.prepend_multiple(paint);
            tag_frame(&mut output, body, engine, &mut locators, false);
            Ok(Fragment::frame(output))
        },
    )
    .pack()
}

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
    pub(super) fn simple_row(&self, flow: bool, centered: bool) -> bool {
        let paragraph = |body: &Body| {
            matches!(body, Body::Label(..))
                || matches!(body, Body::Text(text) if centered || (flow && text.plain_size().is_some()))
        };
        !self.table
            && self.available.is_none()
            && self.fill.is_none()
            && self.background.is_none()
            && self.tile.is_none()
            && matches!(self.rows.as_slice(), [None])
            && self.gutters.iter().all(|gap| *gap >= 0.)
            && self.columns.len() == self.cells.len()
            && self.cells.iter().zip(&self.columns).all(|(cell, track)| {
                if matches!(track, Some(Track::Fraction { .. })) {
                    // Flex justification inserts empty tracks between siblings.
                    return cell.item.is_none()
                        && cell.minimum.is_none()
                        && cell.text.is_none()
                        && cell.label.is_none();
                }
                if !matches!(track, Some(Track::Fixed(w)) if *w > 0.) {
                    return false;
                }
                (centered || matches!(cell.align, Align::Start | Align::Stretch))
                    && cell.inset == [0.; 4]
                    && cell.stroke == 0.
                    && cell.fill.is_none()
                    && cell.background.is_none()
                    && cell.span.is_none()
                    && cell.limit.is_none()
                    && !cell.flex
                    && cell.item.as_deref().is_some_and(|item| {
                        if centered && item.unbreakable && matches!(item.body, Body::Text(_)) {
                            return true;
                        }
                        // Top-aligned siblings do not depend on the final row
                        // height. Keep their own block styling and nested layout.
                        if self.cells.len() > 1 && matches!(cell.align, Align::Start) {
                            return matches!(
                                item.body,
                                Body::Text(_) | Body::Label(..) | Body::Column(_) | Body::Grid(_)
                            );
                        }
                        plain(item)
                            && (centered || item.fill.is_none())
                            && item.height.is_none()
                            && match &item.body {
                                Body::Column(items) => {
                                    !items.is_empty()
                                        && items.iter().all(|child| {
                                            paragraph(&child.body)
                                                && plain(child)
                                                && child.height.is_none()
                                                && child.fill.is_none()
                                        })
                                }
                                body => paragraph(body),
                            }
                    })
            })
    }
}

#[typst::foundations::elem(Construct)]
pub(super) struct RowElem {
    #[required]
    #[internal]
    grid: Packed<GridElem>,
    #[required]
    #[internal]
    labels: Vec<Option<row::LabelFrame>>,
    #[required]
    #[internal]
    flow: bool,
    #[required]
    #[internal]
    centered: bool,
}

impl Construct for RowElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal row")
    }
}

pub(super) fn row(
    plan: &Packed<RowElem>,
    engine: &mut Engine,
    locator: Locator,
    styles: StyleChain,
    regions: Regions,
) -> SourceResult<Fragment> {
    let grid = &plan.grid;
    let fallback = |engine| {
        typst_layout::layout_fragment(engine, grid.pack_ref(), locator.relayout(), styles, regions)
    };
    if styles.get(TextElem::dir).resolve(styles) != Dir::LTR
        || regions.size.y <= Abs::zero()
        || (plan.centered && regions.expand.y)
    {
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
    let mut centered = Vec::new();
    let mut x = Abs::zero();
    let mut labels = plan.labels.iter();
    let english = styles.get(TextElem::lang) == typst::text::Lang::ENGLISH
        && styles.get(TextElem::region).is_none();
    let hyphenate = styles.get(TextElem::hyphenate).unwrap_or(false);
    let mut fractions = Fr::zero();
    let mut fixed = Abs::zero();
    for track in &tracks.cols {
        match track {
            Sizing::Rel(length) => fixed += length.resolve(styles).relative_to(regions.size.x),
            Sizing::Fr(fr) => fractions += *fr,
            Sizing::Auto => return fallback(engine),
        }
    }
    for (i, track) in tracks.cols.iter().enumerate() {
        let width = match track {
            Sizing::Rel(length) => length.resolve(styles).relative_to(regions.size.x),
            Sizing::Fr(fr) if fixed <= regions.size.x && regions.size.x.is_finite() => {
                fr.share(fractions, regions.size.x - fixed)
            }
            _ => return fallback(engine),
        };
        if let Some(cell) = tracks.cell(i, 0) {
            let Some(cell) = cell.body.to_packed::<GridCell>() else {
                return fallback(engine);
            };
            let label = labels
                .next()
                .and_then(Option::as_ref)
                .filter(|label| english && (!hyphenate || label.unwrapped));
            // A lone automatic cell has no sibling heights to reconcile.
            // Give Typst the real page sequence once instead of measuring
            // unbounded, measuring each page, and finally laying it out again.
            if plan.flow && label.is_none_or(|label| label.frame.height() > regions.size.y) {
                if regions.expand.y || width > regions.size.x || tracks.cols.len() != 1 {
                    return fallback(engine);
                }
                let mut pod = regions;
                pod.size.x = width;
                pod.expand.x = true;
                let mut frames = typst_layout::layout_fragment(
                    engine,
                    &cell.body,
                    locators.next(&i),
                    styles,
                    pod,
                )?
                .into_frames();
                if frames.is_empty()
                    || frames.iter().zip(pod.iter()).any(|(frame, size)| {
                        frame.height() <= Abs::zero() || !size.y.fits(frame.height())
                    })
                {
                    return fallback(engine);
                }
                let mut cell = cell.clone();
                cell.is_repeated.set(false);
                if frames.len() == 1 {
                    tag_frame(&mut frames[0], cell.pack(), engine, &mut locators, true);
                } else {
                    // As in Typst's layout_cell, continuations are logical
                    // children of one cell, not a new cell on each page.
                    use typst::introspection::{Tag, TagFlags};
                    use typst::layout::{FrameParent, Inherit};
                    let key = typst_utils::hash128(&cell);
                    let loc = locators.next_location(engine, key, cell.span());
                    cell.set_location(loc);
                    let flags = TagFlags {
                        introspectable: true,
                        tagged: true,
                    };
                    let len = frames.len();
                    for (index, (frame, size)) in frames.iter_mut().zip(pod.iter()).enumerate() {
                        frame.set_parent(FrameParent::new(loc, Inherit::Yes));
                        if index + 1 < len {
                            frame.size_mut().y.set_max(size.y);
                        }
                    }
                    frames[0].prepend_multiple([
                        (
                            Point::zero(),
                            FrameItem::Tag(Tag::Start(cell.pack(), flags)),
                        ),
                        (Point::zero(), FrameItem::Tag(Tag::End(loc, key, flags))),
                    ]);
                }
                tag_frame(
                    &mut frames[0],
                    resolved.pack(),
                    engine,
                    &mut locators,
                    false,
                );
                return Ok(Fragment::frames(frames));
            }
            let region = Region::new(Size::new(width, Abs::inf()), Axes::new(true, false));
            let spacer = matches!(track, Sizing::Fr(_));
            let mut frame = if spacer {
                Frame::soft(Size::new(width, Abs::zero()))
            } else if let Some(label) = label {
                let mut frame = label.frame.clone();
                if let Some((loc, Some(marker))) = &label.link {
                    // If the final number needs a different advance, the retry
                    // uses the original contextual counter and checks its width.
                    if engine
                        .introspector
                        .access("Outline pagination")
                        .pages(*loc)
                        .is_some()
                    {
                        return fallback(engine);
                    }
                    let (start, end) = frame_tags(marker.clone(), engine, &mut locators, true);
                    frame.prepend(Point::zero(), end);
                    frame.prepend(Point::zero(), start);
                }
                tag_frame(
                    &mut frame,
                    label.paragraph.clone(),
                    engine,
                    &mut locators,
                    true,
                );
                if let Some((loc, _)) = &label.link {
                    use typst::model::Linkage;
                    let dest = Destination::Location(*loc);
                    let marker = label.paragraph.clone().linked(dest.clone(), None);
                    let (start, end) = frame_tags(marker, engine, &mut locators, false);
                    let FrameItem::Tag(typst::introspection::Tag::End(origin, ..)) = &end else {
                        unreachable!()
                    };
                    let link = Arc::new(Linkage::new(*origin, dest));
                    frame.translate(label.at);
                    frame.size_mut().x = width;
                    frame.prepend(Point::zero(), start);
                    frame.push(Point::zero(), FrameItem::Link(link, frame.size()));
                    frame.push(Point::with_y(frame.height()), end);
                }
                frame
            } else {
                typst_layout::layout_frame(engine, &cell.body, locators.next(&i), styles, region)?
            };
            // A row that does not fit may split inside any of its paragraphs.
            // Retry with the original grid and the complete region sequence.
            if frame.height() > regions.size.y || (!spacer && frame.height() <= Abs::zero()) {
                return fallback(engine);
            }
            let mut cell = cell.clone();
            cell.is_repeated.set(false);
            tag_frame(&mut frame, cell.pack(), engine, &mut locators, true);
            output.size_mut().y.set_max(frame.height());
            if plan.centered {
                centered.push((x, frame));
            } else {
                output.push_frame(Point::new(x, Abs::zero()), frame);
            }
        }
        x += width;
    }
    // A centered row only needs the tallest sibling, not a second layout.
    for (x, frame) in centered {
        let y = (output.height() - frame.height()) / 2.;
        output.push_frame(Point::new(x, y), frame);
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
