use super::super::nodes::{Kind, Layout, Length, Node};
use super::*;
use typst::layout::Frame;

#[derive(Clone, Debug, Hash, PartialEq)]
pub(in crate::direct) struct LabelFrame {
    pub at: Point,
    pub frame: Frame,
    pub paragraph: Content,
    pub unwrapped: bool,
    pub link: Option<(Location, Option<Content>)>,
}

impl Item {
    pub(in crate::direct) fn fitted_label(
        &self,
        job: Resources,
        width: f64,
    ) -> Option<(&str, Frame)> {
        let Body::Label(value, size, factor, bold) = &self.body else {
            return None;
        };
        if *size <= 0. || *factor < 1. || value.ends_with(' ') {
            return None;
        }
        let width = self.width.unwrap_or(width).min(width);
        // Intrinsic widths already have a memoized single-line frame. A
        // growing track can instead wrap at its final, distributed width.
        let frame = if self.width.is_some() && width > 0. && text::plain::eligible(value) {
            text::plain::paragraph(
                job,
                value,
                Abs::pt(*size),
                factor.to_bits(),
                *bold,
                Abs::pt(width),
            )?
        } else {
            text::label_frame(job, value, Abs::pt(*size), factor.to_bits(), *bold)?
        };
        (frame.width().to_pt() <= width).then_some((value, frame))
    }

    pub(in crate::direct) fn label_frame(
        &self,
        job: Resources,
        width: f64,
        height: f64,
    ) -> Option<LabelFrame> {
        let (value, frame) = self.fitted_label(job, width)?;
        if frame.height().to_pt() > height {
            return None;
        }
        Some(LabelFrame {
            at: Point::zero(),
            frame,
            paragraph: ParElem::new(TextElem::packed(value)).pack(),
            unwrapped: self.width.is_none(),
            link: None,
        })
    }
}

struct Slot {
    node: Node,
    path: String,
    width: f64,
    cap: f64,
    grow: f64,
    intrinsic: Option<Box<Item>>,
    natural_height: Option<f64>,
}

impl Grid {
    // Only a resized flex row has both an originally automatic track and a
    // final fixed height. Retain its actual grid for cell synthesis and tags.
    pub(in crate::direct) fn flex_row(
        &self,
        job: Resources,
        width: f64,
        height: f64,
    ) -> Option<(Content, Vec<LabelFrame>)> {
        let [line] = self.lines.as_slice() else {
            return None;
        };
        if !self.row
            || self.contents
            || line.available.is_some()
            || !matches!(line.rows.as_slice(), [Some(Track::Fixed(h))] if *h == height)
            || line.cells.is_empty()
            || line.columns.len() != line.cells.len()
            || line.gutters.len() + 1 != line.cells.len()
            || line.gutters.iter().any(|g| *g < 0.)
            || line.table
            || line.fill.is_some()
            || line.background.is_some()
            || line.uniform.is_some()
        {
            return None;
        }
        let mut x = 0.;
        let mut labels = Vec::with_capacity(line.cells.len());
        for (i, (track, cell)) in line.columns.iter().zip(&line.cells).enumerate() {
            let Some(Track::Fixed(w)) = track else {
                return None;
            };
            let item = cell.item.as_deref()?;
            if *w <= 0.
                || !frames::plain(item)
                || item.inset.is_some()
                || item.fill.is_some()
                || item.height.is_some()
                || cell.inset != [0.; 4]
                || cell.stroke != 0.
                || cell.fill.is_some()
                || cell.background.is_some()
                || cell.span.is_some()
                || cell.limit.is_some()
                || cell.flex
            {
                return None;
            }
            let mut label = item.label_frame(job, *w, height)?;
            let free = Abs::pt(height) - label.frame.height();
            let y = match cell.align {
                Align::Start | Align::Stretch => Abs::zero(),
                Align::Center => free / 2.,
                Align::End => free,
            };
            label.at = Point::new(Abs::pt(x), y);
            labels.push(label);
            x += *w + line.gutters.get(i).copied().unwrap_or_default();
        }
        if x > width {
            return None;
        }
        let grid = line.clone().content(job, None, None, false).ok()?;
        grid.to_packed::<GridElem>()?;
        Some((grid, labels))
    }

    // Cross-axis alignment doesn't affect the natural height of an auto row.
    // Require the final fixed tracks, not the width used for intrinsic layout.
    pub(in crate::direct) fn label_row_height(&self, ctx: &Layout) -> Option<f64> {
        let [line] = self.lines.as_slice() else {
            return None;
        };
        if !self.row
            || !matches!(line.rows.as_slice(), [None])
            || line.cells.is_empty()
            || line.columns.len() != line.cells.len()
        {
            return None;
        }
        let mut height = 0_f64;
        for (track, cell) in line.columns.iter().zip(&line.cells) {
            if matches!(track, Some(Track::Fraction { .. })) && cell.item.is_none() {
                continue;
            }
            let Some(Track::Fixed(width)) = track else {
                return None;
            };
            let item = cell.item.as_deref()?;
            if cell.inset == [0.; 4]
                && item.width.is_none()
                && let Some(size) = item.natural_text_size(ctx)
                && Abs::pt(*width).fits(size.x)
            {
                height = height.max(size.y.to_pt());
                continue;
            }
            if cell.inset != [0.; 4]
                || !matches!(item.body, Body::Label(..) | Body::Text(_))
                || !frames::plain(item)
            {
                return None;
            }
            height = height.max(item.plain_height(ctx, *width)?);
        }
        Some(height)
    }
}

// Only intrinsic children need layout before line breaking. Keep the result so
// nested fit-content rows are laid out once, not twice at each nesting level.
fn prepare(
    mut node: Node,
    ctx: &mut Layout<'_, '_, '_>,
    width: f64,
    path: String,
) -> SourceResult<Slot> {
    // Row growth only allocates width. It cannot bound a column's height.
    let grow = node
        .grow
        .take()
        .unwrap_or(if node.width.is_none() && node.basis.is_none() {
            1.
        } else {
            0.
        });
    let cap = node
        .max_width
        .and_then(|w| w.resolve(width))
        .unwrap_or(f64::INFINITY);
    let mut intrinsic = None;
    let basis = if grow > 0. || node.basis.is_some() {
        node.basis
            .or(node.width)
            .and_then(|w| w.resolve(width))
            .unwrap_or(0.)
    } else if matches!(node.width, Some(Length::Fit | Length::Auto))
        || matches!(node.body, Kind::Image(_))
    {
        let item = node.clone().layout(ctx, width, None, &path)?;
        let natural = if let Some(w) = item.width {
            w
        } else if let Some(size) = item.natural_text_size(ctx) {
            size.x.to_pt().min(width)
        } else if let Body::Text(text) = &item.body
            && frames::plain(&item)
            && item.inset.is_none()
            && text::plain::english_ltr(ctx.styles)
            && let Some((_, frame)) = text.row_frame(ctx.engine.world, None)
        {
            frame.width().to_pt().min(width)
        } else if let Body::Label(value, size, factor, bold) = &item.body
            && item.inset.is_none()
            && item.limit.is_none()
            && ctx.styles.get(TextElem::lang) == typst::text::Lang::ENGLISH
            && let Some(frame) = text::label_frame(
                ctx.engine.world,
                value,
                Abs::pt(*size),
                factor.to_bits(),
                *bold,
            )
        {
            frame.width().to_pt().min(width)
        } else {
            // A forward link has no destination during intrinsic measurement.
            let mut probe = item.clone();
            probe.href = None;
            let content = probe.content(ctx.engine.world)?;
            let link = LocatorLink::measure(Location::new(1), Span::detached());
            let region = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
            typst_layout::layout_frame(
                ctx.engine,
                &content,
                Locator::link(&link),
                ctx.styles,
                region,
            )?
            .width()
            .to_pt()
            .min(width)
        };
        intrinsic = Some(Box::new(item));
        natural
    } else {
        node.width.and_then(|w| w.resolve(width)).unwrap_or(width)
    };
    if !basis.is_finite() || basis < 0. || cap < 0. || grow < 0. || !grow.is_finite() {
        typst::diag::bail!(Span::detached(), "Invalid row dimensions for {path}");
    }
    Ok(Slot {
        node,
        path,
        width: basis.min(cap),
        cap,
        grow,
        intrinsic,
        natural_height: None,
    })
}

// Freeze capped tracks and divide their unused share among the remaining
// growers. No track may shrink below its (already capped) basis.
fn distribute(slots: &mut [Slot], mut free: f64) -> SourceResult<f64> {
    let mut active: Vec<_> = slots.iter_mut().filter(|s| s.grow > 0.).collect();
    while free > 0. && !active.is_empty() {
        let total: f64 = active.iter().map(|s| s.grow).sum();
        if !total.is_finite() {
            typst::diag::bail!(Span::detached(), "Invalid row flex weights");
        }
        let count = active.len();
        let available = free;
        active.retain_mut(|s| {
            let room = s.cap - s.width;
            if room > available * (s.grow / total) {
                return true;
            }
            free -= room;
            s.width = s.cap;
            false
        });
        if active.len() == count {
            for s in active {
                s.width += free * (s.grow / total);
            }
            return Ok(0.);
        }
    }
    Ok(free)
}

fn alignment(node: &Node, parent: &str) -> Align {
    match node
        .align_self
        .as_deref()
        .filter(|v| *v != "auto")
        .unwrap_or(parent)
    {
        "stretch" => Align::Stretch,
        "center" => Align::Center,
        "end" => Align::End,
        _ => Align::Start,
    }
}

// The grid stretches paint and positions simple text itself. Nested layouts,
// artwork and internally aligned text need the actual box before rendering.
fn needs_height(node: &Node) -> bool {
    match node.body {
        Kind::Row(_) | Kind::Column(_) | Kind::Image(_) => true,
        Kind::Text(_) | Kind::Label(..) => {
            matches!(node.align_content.as_deref(), Some("center" | "end"))
        }
        _ => false,
    }
}

// Measure only after the final widths are known. Keep the grid track automatic
// so a row taller than the page can still split into separate regions.
fn auto_height(
    slots: &mut [Slot],
    ctx: &mut Layout<'_, '_, '_>,
    width: f64,
    minimum: f64,
    align: &str,
) -> SourceResult<f64> {
    if (slots.len() == 1 && minimum <= 0.)
        || !slots
            .iter()
            .any(|s| needs_height(&s.node) && matches!(alignment(&s.node, align), Align::Stretch))
    {
        return Ok(0.);
    }
    let mut track = minimum;
    for slot in slots {
        let node = &slot.node;
        let natural = if let Some(h) = node.height {
            h
        } else if matches!(node.body, Kind::Space) {
            let [_, top, _, bottom] = node.inset.unwrap_or_default();
            top + bottom
        } else {
            let item = match &mut slot.intrinsic {
                Some(item) => item,
                None => slot.intrinsic.insert(Box::new(node.clone().layout(
                    ctx,
                    width,
                    Some(slot.width),
                    &slot.path,
                )?)),
            };
            if let Some(h) = item.height.or_else(|| item.plain_height(ctx, slot.width)) {
                h
            } else {
                let mut probe = item.as_ref().clone();
                probe.href = None;
                let content = probe.content(ctx.engine.world)?;
                measure(ctx.engine, ctx.styles, &content, slot.width)?
            }
        };
        slot.natural_height = Some(natural);
        track = track.max(natural.max(node.minimum) + node.margin_top + node.margin_bottom);
        if track > ctx.height + 0.01 {
            return Ok(0.);
        }
    }
    Ok(track)
}

fn append(line: &mut Line, track: Track, gap: f64, cell: Cell) {
    if !line.columns.is_empty() {
        line.gutters.push(gap);
    }
    line.columns.push(Some(track));
    line.cells.push(cell);
}

#[allow(clippy::too_many_arguments)]
pub(in crate::direct) fn layout(
    nodes: Vec<Node>,
    ctx: &mut Layout<'_, '_, '_>,
    width: f64,
    height: Option<f64>,
    minimum: f64,
    gap: f64,
    line_gap: f64,
    wrap: bool,
    align: &str,
    justify: &str,
    breakable: bool,
    path: &str,
) -> SourceResult<Grid> {
    if !width.is_finite()
        || width < 0.
        || !gap.is_finite()
        || !line_gap.is_finite()
        || !minimum.is_finite()
    {
        typst::diag::bail!(Span::detached(), "Invalid row dimensions for {path}");
    }
    if height.is_some_and(|h| !h.is_finite() || h < 0. || h + 0.01 < minimum) {
        typst::diag::bail!(
            Span::detached(),
            "vertical-overflow: {path} exceeds fixed row height"
        );
    }
    // The stack checks its natural width during layout. Avoid measuring each
    // label and constructing tracks that would immediately be discarded.
    if !wrap
        && height.is_none()
        && minimum == 0.
        && justify == "start"
        && nodes.len() >= 2
        && ctx.styles.get(TextElem::lang).dir() == Dir::LTR
        && let Some(style) = nodes[0].stack_style()
        && style[0] * style[1] <= ctx.height + 0.01
        && nodes.iter().all(|node| {
            node.stack_style() == Some(style)
                && matches!(alignment(node, align), Align::Start | Align::Stretch)
        })
    {
        // A stack with known advances needs no additional layout callback.
        // Keep the runtime check for unknown widths and for nested intrinsic
        // rows, where the eventual track can be narrower than this region.
        let fits = ctx.in_cell
            && ctx.styles.get(TextElem::lang) == typst::text::Lang::ENGLISH
            && nodes
                .iter()
                .try_fold(gap * (nodes.len() - 1) as f64, |sum, node| {
                    let Kind::Label(value, size, _, bold) = &node.body else {
                        return None;
                    };
                    Some(
                        sum + text::label_width(ctx.engine.world, value, Abs::pt(*size), *bold)?
                            .to_pt(),
                    )
                })
                .is_some_and(|w| w <= width);
        let cells = nodes
            .into_iter()
            .map(|node| {
                let Kind::Label(label, _, _, bold) = node.body else {
                    unreachable!()
                };
                Cell {
                    label: Some(label),
                    bold,
                    fits,
                    ..Cell::default()
                }
            })
            .collect();
        return Ok(Grid {
            row: true,
            contents: false,
            line_gap,
            lines: vec![Line {
                labels: Some(style),
                stack: Some(gap),
                cells,
                ..Line::default()
            }],
        });
    }
    let mut lines = Vec::new();
    let mut slots = Vec::new();
    let mut free = width;
    for (i, mut node) in nodes.into_iter().enumerate() {
        // Definite cross sizes must be known even during intrinsic layout of
        // a child with its own vertical distribution.
        if !wrap
            && let Some(h) = height
            && matches!(alignment(&node, align), Align::Stretch)
            && node.height.is_none()
            && matches!(node.body, Kind::Row(_) | Kind::Column(_))
        {
            node.height = Some((h - node.margin_top - node.margin_bottom).max(0.));
        }
        let slot = prepare(node, ctx, width, format!("{path}.children[{i}]"))?;
        if wrap && !slots.is_empty() && slot.width + gap > free + 1e-8 {
            lines.push((slots, free));
            slots = Vec::new();
            free = width;
        }
        free -= slot.width + if slots.is_empty() { 0. } else { gap };
        if !free.is_finite() || free < -0.01 {
            typst::diag::bail!(
                Span::detached(),
                "horizontal-overflow: {path} Row tracks need {:.2} units; inner width is {width:.2}.",
                width - free
            );
        }
        slots.push(slot);
    }
    if !slots.is_empty() {
        lines.push((slots, free));
    }

    // Multiple lines share the outer height and minimum, not a separate
    // copy per line. The enclosing block supplies those constraints.
    let (height, minimum) = if lines.len() == 1 {
        (height, minimum)
    } else {
        (None, 0.)
    };
    let mut grid = Grid {
        lines: Vec::with_capacity(lines.len()),
        row: true,
        line_gap,
        contents: false,
    };
    let mut index = 0;
    for (mut slots, free) in lines {
        let remaining = distribute(&mut slots, free)?;
        for slot in &slots {
            index += 1;
            let node = &slot.node;
            let [left, _, right, _] = node.inset.unwrap_or_default();
            if (slot.grow > 0. || node.basis.is_some())
                && slot.width <= left + right
                && !matches!(node.body, Kind::Space)
            {
                typst::diag::bail!(
                    Span::detached(),
                    "horizontal-overflow: No width remains for flex item {index} in {path}. Reduce the other widths or gaps."
                );
            }
        }
        let spread = justify == "space-between" && remaining > 1e-8;
        let track = match height {
            Some(h) => h,
            None if wrap => 0.,
            None => auto_height(&mut slots, ctx, width, minimum, align)?,
        };
        let mut line = Line {
            rows: vec![height.map(Track::Fixed)],
            available: height,
            breakable,
            ..Line::default()
        };
        let spacer = || Track::Fraction { fr: 1. };
        if matches!(justify, "center" | "end") {
            append(&mut line, spacer(), 0., Cell::default());
        }
        for (i, mut slot) in slots.into_iter().enumerate() {
            let mut node = slot.node;
            let mut alignment = alignment(&node, align);
            let top = node.margin_top;
            let bottom = node.margin_bottom;
            let available = track - top - bottom;
            if height.is_some() && available + 0.01 < node.minimum.max(node.height.unwrap_or(0.)) {
                typst::diag::bail!(
                    Span::detached(),
                    "vertical-overflow: {} exceeds fixed row height",
                    slot.path
                );
            }
            if matches!(alignment, Align::Stretch)
                && available > 0.
                && needs_height(&node)
                && !(height.is_none()
                    && breakable
                    && track == minimum
                    && matches!(node.body, Kind::Column(_)))
                && node.height != Some(available)
                && slot
                    .natural_height
                    .is_none_or(|h| h + 0.01 < available || h <= node.minimum)
            {
                node.height = Some(available);
                slot.intrinsic = None;
            }
            let content_align = node.align_content.clone();
            let item = match slot.intrinsic {
                Some(item) => item,
                None => Box::new(node.layout(ctx, width, Some(slot.width), &slot.path)?),
            };
            if matches!(alignment, Align::Stretch)
                && matches!(item.body, Body::Text(_) | Body::Label(..))
                && item.height.is_none()
                && item.minimum.is_none()
                && item.href.is_none()
            {
                alignment = match content_align.as_deref() {
                    Some("center") => Align::Center,
                    Some("end") => Align::End,
                    Some("start") => Align::Start,
                    _ => Align::Stretch,
                };
            }
            let gutter = if i == 0 {
                0.
            } else if spread {
                gap / 2.
            } else {
                gap
            };
            if spread && i > 0 {
                append(&mut line, spacer(), gutter, Cell::default());
            }
            append(
                &mut line,
                Track::Fixed(slot.width),
                gutter,
                Cell {
                    item: Some(item),
                    align: alignment,
                    inset: [0., top, 0., bottom],
                    ..Cell::default()
                },
            );
        }
        if minimum > 0. {
            append(
                &mut line,
                Track::Fixed(0.),
                0.,
                Cell {
                    minimum: Some(minimum),
                    ..Cell::default()
                },
            );
        }
        if justify == "center" {
            append(&mut line, spacer(), 0., Cell::default());
        }
        grid.lines.push(line);
    }
    Ok(grid)
}
