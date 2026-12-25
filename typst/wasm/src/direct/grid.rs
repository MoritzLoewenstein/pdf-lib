use super::*;
use std::num::NonZeroUsize;
use std::sync::Arc;
use typst::foundations::{Args, Construct, Recipe, Selector, Transformation};
use typst::layout::{
    Alignment, Dir, Fr, GridCell, GridChild, GridElem, GridItem, HAlignment, Ratio, Sizing,
    TrackSizings, VAlignment,
};
use typst::model::{OutlineEntry, TableCell, TableChild, TableElem, TableHeader, TableItem};
use typst::text::TextDir;
use typst::visualize::{Paint, Stroke};

#[path = "grid/frames.rs"]
mod frames;
#[path = "row.rs"]
pub(super) mod row;

// Wrapped flex lines have independent tracks. Tables and ordinary grids
// instead use a single set of tracks across every row and page fragment.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Grid {
    lines: Vec<Line>,
    #[serde(default)]
    row: bool,
    #[serde(default)]
    line_gap: f64,
    #[serde(default)]
    contents: bool,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    labels: Option<[f64; 2]>,
    #[serde(skip)]
    shaped: Vec<typst::layout::Frame>,
    uniform: Option<Uniform>,
    background: Option<image::Background>,
    #[serde(skip)]
    tile: Option<Paint>,
    fill: Option<[u8; 4]>,
    available: Option<f64>,
    columns: Vec<Option<Track>>,
    stack: Option<f64>,
    rows: Vec<Option<Track>>,
    gutters: Vec<f64>,
    cells: Vec<Cell>,
    #[serde(default)]
    table: bool,
    #[serde(default)]
    header: usize,
    #[serde(default)]
    row_gap: f64,
    #[serde(default)]
    breakable: bool,
}

#[derive(Clone, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Track {
    Fixed(f64),
    Fraction { fr: f64 },
}

fn tracks(values: Vec<Option<Track>>) -> TrackSizings {
    TrackSizings(
        values
            .into_iter()
            .map(|track| match track {
                None => Sizing::Auto,
                Some(Track::Fixed(pt)) => Sizing::Rel(Abs::pt(pt).into()),
                Some(Track::Fraction { fr }) => Sizing::Fr(Fr::new(fr)),
            })
            .collect(),
    )
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Align {
    #[default]
    Start,
    Stretch,
    Center,
    End,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Uniform {
    #[serde(default)]
    widths: Vec<f64>,
    inset: [f64; 4],
    align: Align,
    stroke: f64,
}

#[derive(Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cell {
    label: Option<String>,
    #[serde(skip)]
    fits: bool,
    #[serde(default)]
    bold: bool,
    item: Option<Box<Item>>,
    text: Option<text::Text>,
    background: Option<image::Background>,
    fill: Option<[u8; 4]>,
    span: Option<NonZeroUsize>,
    #[serde(default)]
    flex: bool,
    minimum: Option<f64>,
    limit: Option<f64>,
    #[serde(default)]
    align: Align,
    #[serde(default)]
    inset: [f64; 4],
    #[serde(default)]
    stroke: f64,
}

// Unlike a placed Grid, an input retains row boundaries and unplaced node
// bodies. Widths are [points, fraction of the containing block].
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    width: Option<[f64; 2]>,
    max_width: Option<[f64; 2]>,
    columns: Vec<Track>,
    rows: Vec<Option<f64>>,
    column_gap: f64,
    row_gap: f64,
    header_rows: usize,
    table: bool,
    contents: bool,
    labels: Option<[f64; 2]>,
    uniform: Option<Uniform>,
    background: Option<image::Background>,
    fill: Option<[u8; 4]>,
    cells: Vec<Vec<InputCell>>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct InputCell {
    label: Option<String>,
    text: Option<text::Text>,
    item: Option<Box<super::nodes::Node>>,
    background: Option<image::Background>,
    fill: Option<[u8; 4]>,
    span: Option<NonZeroUsize>,
    #[serde(default)]
    align: Align,
    #[serde(default)]
    inset: [f64; 4],
    #[serde(default)]
    stroke: f64,
}

impl Input {
    pub(super) fn layout(
        self,
        ctx: &mut super::nodes::Layout<'_, '_, '_>,
        available: f64,
        [left, top, right, bottom]: [f64; 4],
        path: &str,
    ) -> SourceResult<(Grid, f64)> {
        let span = Span::detached();
        if self.columns.is_empty()
            || self.rows.is_empty()
            || self.cells.len() != self.rows.len()
            || self.header_rows > self.rows.len()
            || (!self.table && self.header_rows != 0)
            || (self.contents && self.table)
            || self.column_gap < 0.
            || self.row_gap < 0.
        {
            typst::diag::bail!(span, "Invalid grid tracks or header");
        }
        let inset = left + right;
        let budget = [self.width, self.max_width]
            .into_iter()
            .flatten()
            .fold(available, |w, [pt, ratio]| w.min(pt + ratio * available))
            - inset;
        let mut fixed = self.column_gap * (self.columns.len() - 1) as f64;
        let mut fractions = 0.0_f64;
        for track in &self.columns {
            match track {
                Track::Fixed(pt) if *pt > 0. => fixed += pt,
                Track::Fraction { fr } if *fr > 0. => fractions += fr,
                _ => typst::diag::bail!(span, "Invalid grid column"),
            }
        }
        let horizontal =
            "Grid columns, cell padding, and borders do not fit in the available width.";
        if fixed > budget || (fractions > 0. && fixed >= budget) {
            typst::diag::bail!(span, "horizontal-overflow: {path} {horizontal}");
        }
        let inner = if fractions > 0. { budget } else { fixed };
        let widths: Vec<_> = self
            .columns
            .iter()
            .map(|track| match track {
                Track::Fixed(pt) => *pt,
                Track::Fraction { fr } => (budget - fixed) * (fr / fractions),
            })
            .collect();
        let page = ctx.height - top - bottom;
        let mut line = Line {
            // Outline entries occupy a full-width box. Use the same widths
            // as their child layout so the two cells can be placed once.
            columns: if self.contents {
                widths.iter().map(|&w| Some(Track::Fixed(w))).collect()
            } else {
                self.columns.into_iter().map(Some).collect()
            },
            gutters: vec![self.column_gap],
            rows: Vec::new(),
            cells: Vec::new(),
            available: Some(page),
            row_gap: if self.contents { 0. } else { self.row_gap },
            labels: self.labels,
            shaped: Vec::new(),
            uniform: self.uniform,
            background: self.background,
            fill: self.fill,
            table: self.table,
            header: 0,
            breakable: false,
            tile: None,
            stack: None,
        };
        if let Some(style) = &mut line.uniform {
            line.cells.reserve(self.cells.iter().map(Vec::len).sum());
            style.widths = widths
                .iter()
                .map(|w| w - style.inset[0] - style.inset[2])
                .collect();
        }
        let mut lines = Vec::new();
        let mut child = 0;
        let mut remaining = page;
        let count = self.rows.len();
        for (i, (row, height)) in self.cells.into_iter().zip(self.rows).enumerate() {
            let number = i + 1;
            let mut column = 0;
            if height.is_some_and(|h| h <= 0.) {
                typst::diag::bail!(span, "Invalid grid row");
            }
            if height.is_some_and(|h| h > remaining + 0.01) {
                let name = if self.table { "Table" } else { "Grid" };
                let header = if line.header > 0 {
                    " and its repeated header"
                } else {
                    ""
                };
                typst::diag::bail!(
                    span,
                    "vertical-overflow: {path} {name} row {number}{header} do not fit in a fresh page body."
                );
            }
            line.rows.push(height.map(Track::Fixed));
            for cell in row {
                let n = cell.span.unwrap_or(NonZeroUsize::MIN).get();
                if n > widths.len() - column
                    || (line.uniform.is_some() && (n != 1 || cell.label.is_none()))
                {
                    typst::diag::bail!(span, "Invalid grid cell span or label");
                }
                let inset = line.uniform.as_ref().map_or(cell.inset, |s| s.inset);
                let width = widths[column..column + n]
                    .iter()
                    .fold(self.column_gap * (n - 1) as f64, |sum, w| sum + w)
                    - inset[0]
                    - inset[2];
                column += n;
                let empty = cell.item.is_none() && cell.text.is_none() && cell.label.is_none();
                if width < 0. || (width == 0. && !empty) {
                    typst::diag::bail!(span, "horizontal-overflow: {path} {horizontal}");
                }
                let item = if let Some(node) = cell.item {
                    let child_path = format!("{path}.children[{child}]");
                    child += 1;
                    let mut cell_ctx = nodes::Layout {
                        engine: ctx.engine,
                        errors: ctx.errors,
                        in_cell: true,
                        ..*ctx
                    };
                    Some(Box::new(node.layout(
                        &mut cell_ctx,
                        width,
                        Some(width),
                        &child_path,
                    )?))
                } else {
                    None
                };
                // Header cells keep the full page limit when the body limit is
                // reduced below. A fixed row always uses its authored height.
                let limit = height
                    .or_else(|| (i < self.header_rows).then_some(page))
                    .map(|h| h - inset[1] - inset[3]);
                line.cells.push(Cell {
                    label: cell.label,
                    text: cell.text,
                    item,
                    inset,
                    limit,
                    span: cell.span,
                    align: cell.align,
                    stroke: cell.stroke,
                    background: cell.background,
                    fill: cell.fill,
                    fits: false,
                    bold: false,
                    flex: false,
                    minimum: None,
                });
            }
            if column != widths.len() {
                typst::diag::bail!(span, "Incomplete grid row");
            }
            if number == self.header_rows {
                // Probe the leading rows together before adding the body. This
                // includes internal gaps, spanning cells and nested layout nodes.
                let mut probe = Grid {
                    lines: vec![line.clone()],
                    row: false,
                    contents: false,
                    line_gap: 0.,
                };
                probe.resolve_flex(ctx.engine, ctx.styles, Some(inner))?;
                let content = probe.content(ctx.engine.world, Some(path.to_owned()))?;
                remaining -= measure(ctx.engine, ctx.styles, &content, inner)?;
                if remaining < -0.01 {
                    typst::diag::bail!(
                        span,
                        "vertical-overflow: {path} Table header does not fit in a fresh page body."
                    );
                }
                remaining -= self.row_gap;
                line.available = Some(remaining);
                line.header = line.cells.len();
            }
            if self.contents && number < count {
                let rows = std::mem::take(&mut line.rows);
                let cells = std::mem::take(&mut line.cells);
                lines.push(Line {
                    rows,
                    cells,
                    ..line.clone()
                });
            }
        }
        lines.push(line);
        Ok((
            Grid {
                lines,
                row: false,
                contents: self.contents,
                line_gap: self.row_gap,
            },
            inner + inset,
        ))
    }
}

impl Grid {
    // Only these grids need a natural-height probe before omitting them from
    // column flow. A gutter contributes height only between two rows.
    pub(super) fn may_be_empty(&self) -> bool {
        !self.row
            && !self.contents
            && self.lines.iter().all(|line| {
                (line.rows.len() <= 1 || line.row_gap == 0.)
                    && line.rows.iter().all(Option::is_none)
                    && line.cells.iter().all(|cell| {
                        cell.inset[1] == 0.
                            && cell.inset[3] == 0.
                            && cell.label.is_none()
                            && cell.text.is_none()
                    })
            })
    }

    pub(super) fn resolve_flex(
        &mut self,
        engine: &mut Engine,
        styles: StyleChain,
        width: Option<f64>,
    ) -> SourceResult<()> {
        for line in &mut self.lines {
            if line.fill.is_none()
                && let Some(layer) = &line.background
                && let Some(tile) = layer.cell_tile(engine)?
            {
                line.tile = Some(tile);
                line.background = None;
            }
            // Check short labels once, independently of their row and page.
            // Fitting labels need no per-cell diagnostic block during layout.
            if let Some(uniform) = &line.uniform {
                let Some([size, factor]) = line.labels else {
                    typst::diag::bail!(Span::detached(), "Missing cell style");
                };
                if uniform.widths.is_empty() || uniform.widths.len() != line.columns.len() {
                    typst::diag::bail!(Span::detached(), "Invalid cell widths");
                }
                let props = text::label_styles(size, factor)?;
                line.shaped.clear();
                let direct = line.header == 0
                    && line
                        .background
                        .as_ref()
                        .is_none_or(image::Background::is_cell_cover)
                    && line.cells.len() == line.rows.len() * line.columns.len()
                    && line.cells.iter().all(|cell| {
                        cell.span.is_none()
                            && cell.background.is_none()
                            && cell.item.is_none()
                            && cell.text.is_none()
                    })
                    && line.row_gap == 0.
                    && line.gutters.iter().all(|gap| *gap == 0.)
                    && line.rows.iter().all(Option::is_none)
                    && styles.get(TextElem::lang) == typst::text::Lang::ENGLISH
                    && styles.get(TextElem::region).is_none();
                if direct {
                    line.shaped.reserve(line.cells.len());
                }
                let limit = line
                    .available
                    .map(|h| h - uniform.inset[1] - uniform.inset[3]);
                for (cell, &width) in line.cells.iter_mut().zip(uniform.widths.iter().cycle()) {
                    let Some(label) = &cell.label else {
                        typst::diag::bail!(Span::detached(), "Missing cell label");
                    };
                    cell.inset = uniform.inset;
                    cell.align = uniform.align.clone();
                    cell.stroke = uniform.stroke;
                    if direct
                        && cell.limit.or(limit).is_none_or(|h| size * factor <= h)
                        && let Some(frame) = text::label_frame(
                            engine.world,
                            label,
                            Abs::pt(size),
                            factor.to_bits(),
                            false,
                        )
                        && frame.width().to_pt() < width
                    {
                        cell.fits = true;
                        line.shaped.push(frame);
                        continue;
                    }
                    if styles.get(TextElem::lang) == typst::text::Lang::ENGLISH
                        && cell.limit.or(limit).is_none_or(|h| size * factor <= h)
                        && text::label_width(engine.world, label, Abs::pt(size), false)
                            .is_some_and(|w| w.to_pt() < width)
                    {
                        cell.fits = true;
                        continue;
                    }
                    let link = LocatorLink::measure(Location::new(1), Span::detached());
                    let frame = typst_layout::layout_frame(
                        engine,
                        &TextElem::packed(label.as_str()),
                        Locator::link(&link),
                        styles.chain(&props),
                        Region::new(Size::splat(Abs::inf()), Axes::splat(false)),
                    )?;
                    cell.fits = frame.width().to_pt() < width
                        && cell
                            .limit
                            .or(limit)
                            .is_none_or(|h| frame.height().to_pt() <= h);
                }
                continue;
            }
            for cell in &mut line.cells {
                if let Some(item) = &mut cell.item {
                    item.resolve_flex(engine, styles)?;
                }
            }
            // Auto tracks normally shrink to leave space for fractions. A
            // fit-content sibling must instead reserve its full natural width.
            if self.row
                && let Some(width) = width
                && line.cells.iter().any(|c| c.flex)
            {
                let mut free = width - line.gutters.iter().sum::<f64>();
                for (track, cell) in line.columns.iter_mut().zip(&line.cells) {
                    if track.is_none()
                        && let Some(item) = &cell.item
                        && matches!(item.body, Body::Text(_) | Body::Label(..))
                    {
                        let content = item.as_ref().clone().content(engine.world)?;
                        let link = LocatorLink::measure(Location::new(1), Span::detached());
                        let natural = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
                        let frame = typst_layout::layout_frame(
                            engine,
                            &content,
                            Locator::link(&link),
                            styles,
                            natural,
                        )?;
                        *track = Some(Track::Fixed(frame.width().to_pt()));
                    }
                    if let Some(Track::Fixed(w)) = track {
                        free -= *w;
                    }
                }
                if free <= 0. {
                    typst::diag::bail!(
                        Span::detached(),
                        "horizontal-overflow: No width remains for a flexible item in this row."
                    );
                }
            }
        }
        Ok(())
    }

    pub(super) fn set_row_height(&mut self, height: f64) {
        if self.row
            && let [line] = self.lines.as_mut_slice()
        {
            line.rows = vec![Some(Track::Fixed(height))];
        }
    }

    pub(super) fn content(self, job: Resources<'_>, path: Option<String>) -> SourceResult<Content> {
        let path = path.map(Arc::<str>::from);
        let mut lines = Vec::new();
        for (index, line) in self.lines.into_iter().enumerate() {
            if !lines.is_empty() && self.line_gap != 0. {
                lines.push(
                    VElem::new(Abs::pt(self.line_gap).into())
                        .with_weak(true)
                        .pack(),
                );
            }
            let adaptive = self.row
                && line.breakable
                && line
                    .cells
                    .iter()
                    .any(|c| matches!(c.align, Align::Center | Align::End));
            // Contents entries are separate one-row grids. Flex lines instead
            // report overflows against the child item, not a synthetic grid.
            let mut content = line.content(
                job,
                path.clone(),
                (!self.row).then_some(index),
                self.contents,
            )?;
            if adaptive && let Some(grid) = content.to_packed::<GridElem>() {
                content = BlockElem::multi_layouter(
                    grid.clone(),
                    |grid, engine, locator, styles, regions| {
                        let frames = typst_layout::layout_fragment(
                            engine,
                            grid.pack_ref(),
                            locator.relayout(),
                            styles,
                            regions,
                        )?;
                        if frames.len() <= 1 {
                            return Ok(frames);
                        }
                        // A split row has no single bottom edge to align against.
                        let mut split = grid.clone();
                        for child in &mut split.children {
                            if let GridChild::Item(GridItem::Cell(cell)) = child {
                                cell.align.set(Custom(Alignment::Both(
                                    HAlignment::Left,
                                    VAlignment::Top,
                                )));
                            }
                        }
                        typst_layout::layout_fragment(
                            engine,
                            split.pack_ref(),
                            locator,
                            styles,
                            regions,
                        )
                    },
                )
                .pack();
            }
            if self.contents {
                // Each TOCI must be a direct child of the TOC, not of a grid.
                // A full-width entry is one indivisible block. Preserve the
                // paragraph tag without line-breaking a single inline box.
                let par = Packed::new(ParElem::new(content));
                let entry = BlockElem::single_layouter(
                    par.clone(),
                    |par, engine, locator, styles, mut region| {
                        region.expand.x = true;
                        let mut frame = typst_layout::layout_frame(
                            engine,
                            &par.body,
                            locator.relayout(),
                            styles,
                            region,
                        )?;
                        tag_frame(
                            &mut frame,
                            par.pack_ref().clone(),
                            engine,
                            &mut locator.split(),
                            true,
                        );
                        Ok(frame)
                    },
                )
                .pack();
                content = OutlineEntry::new(NonZeroUsize::MIN, par.pack())
                    .pack()
                    .styled(Recipe::new(
                        Some(Selector::Elem(OutlineEntry::ELEM, None)),
                        Transformation::Content(entry),
                        Span::detached(),
                    ));
            }
            lines.push(content);
        }
        let body = Content::sequence(lines);
        let body = if self.contents {
            PdfMarkerTag::Outline(body)
        } else {
            body
        };
        if self.row {
            // Allow one line to remain on either side of a split row.
            let costs = Value::Dict(
                typst::foundations::dict!["widow" => Ratio::zero(), "orphan" => Ratio::zero()],
            );
            return Ok(body.styled(TextElem::costs.set(costs.cast().at(Span::detached())?)));
        }
        // Keep columns in physical order; paragraphs inside each cell use
        // their own language's writing direction.
        Ok(body
            .aligned(Alignment::LEFT)
            .styled(TextElem::dir.set(TextDir(Custom(Dir::LTR)))))
    }
}

// Full-width descendants were prepared against the row's provisional width.
// Let the actual fractional track constrain them after the auto tracks fit.
fn fit_track(item: &mut Item) {
    let Some(width) = item.width.take() else {
        return;
    };
    if let Body::Column(children) = &mut item.body {
        let [left, _, right, _] = item.inset.unwrap_or_default();
        for child in children {
            if child.width == Some(width - left - right) {
                fit_track(child);
            }
        }
    }
}

fn placed(paint: Content) -> Content {
    PlaceElem::new(paint)
        .with_alignment(Custom(Alignment::Both(HAlignment::Left, VAlignment::Top)))
        .pack()
}

#[derive(Clone, Copy, Debug, Hash)]
pub(super) struct Position {
    row: usize,
    col: usize,
    name: &'static str,
    fixed: bool,
    repeated: bool,
}

#[typst::foundations::elem(Construct)]
struct CheckedCellElem {
    #[required]
    #[internal]
    body: Content,
    #[required]
    #[internal]
    limit: Option<Abs>,
    #[required]
    #[internal]
    text: bool,
    #[required]
    #[internal]
    position: Option<Position>,
    #[required]
    #[internal]
    path: Option<Arc<str>>,
}

impl Construct for CheckedCellElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal cell element");
    }
}

pub(super) fn checked_cell(
    body: Content,
    limit: Option<f64>,
    text: bool,
    position: Option<Position>,
    path: Option<Arc<str>>,
) -> Content {
    let cell = Packed::new(CheckedCellElem::new(
        body,
        limit.map(Abs::pt),
        text,
        position,
        path,
    ));
    BlockElem::single_layouter(cell, |cell, engine, locator, styles, region| {
        // Typst clamps overfull lines to the region. Probe a little wider to
        // detect unbreakable words, then wrap at the exact width.
        if cell.text {
            let probe = Region::new(
                Size::new(region.size.x + Abs::pt(0.05), Abs::inf()),
                Axes::splat(false),
            );
            let measured =
                typst_layout::layout_frame(engine, &cell.body, locator.relayout(), styles, probe)?;
            if measured.width() > region.size.x + Abs::pt(0.01) {
                if let Some(Position { row, col, name, .. }) = cell.position {
                    typst::diag::bail!(Span::detached(), "horizontal-overflow: {} {name} row {row}, cell {col} content exceeds its available width.", cell.path.as_deref().unwrap_or("grid"));
                }
                typst::diag::bail!(
                    Span::detached(),
                    "horizontal-overflow: cell text exceeds track width"
                );
            }
        }
        let natural = Region::new(
            Size::new(region.size.x, Abs::inf()),
            Axes::new(region.expand.x, false),
        );
        let frame = if let Some(card) = cell.body.to_packed::<frames::CardElem>() {
            card.layout(engine, locator, styles)?
        } else {
            typst_layout::layout_frame(engine, &cell.body, locator, styles, natural)?
        };
        if cell
            .limit
            .is_some_and(|limit| frame.height() > limit + Abs::pt(0.01))
        {
            if let Some(Position { row, name, fixed, repeated, .. }) = cell.position {
                let path = cell.path.as_deref().unwrap_or("grid");
                if fixed {
                    typst::diag::bail!(Span::detached(), "vertical-overflow: {path} {name} row {row} content exceeds its track height.");
                }
                let header = if repeated { " and its repeated header" } else { "" };
                typst::diag::bail!(Span::detached(), "vertical-overflow: {path} {name} row {row}{header} do not fit in a fresh page body.");
            }
            typst::diag::bail!(
                Span::detached(),
                "vertical-overflow: {} content exceeds available track height", cell.path.as_deref().unwrap_or("cell")
            );
        }
        Ok(frame)
    })
    .pack()
}

// Stack labels are inline. An explicit paragraph here would create a PDF
// paragraph tag for each label instead of one span for the cell.
fn stack_label(label: &str, size: f64, factor: f64, bold: bool) -> SourceResult<Content> {
    let mut styles = text::label_styles(size, factor)?;
    if bold {
        styles.set(TextElem::weight, FontWeight::BOLD);
    }
    Ok(TextElem::packed(label).styled_with_map(styles))
}

impl Line {
    fn content(
        self,
        job: Resources<'_>,
        path: Option<Arc<str>>,
        row_offset: Option<usize>,
        contents: bool,
    ) -> SourceResult<Content> {
        if let Some(gap) = self.stack {
            use typst::layout::{StackChild, StackElem};
            let fits = self.cells.iter().all(|cell| cell.fits);
            let mut labels = Vec::with_capacity(self.cells.len());
            for cell in self.cells {
                let body = match (cell.text, cell.label, self.labels) {
                    (Some(text), None, _) => text.content(job, true)?,
                    (None, Some(label), Some([size, factor])) => {
                        stack_label(&label, size, factor, cell.bold)?
                    }
                    _ => typst::diag::bail!(Span::detached(), "Expected a stack label"),
                };
                labels.push(StackChild::Block(body));
            }
            let stack = StackElem::new(labels)
                .with_dir(Dir::LTR)
                .with_spacing(Some(Abs::pt(gap).into()));
            if fits {
                return Ok(stack.pack());
            }
            // Size intrinsic labels together in their actual cell. A stack
            // must not silently wrap its last label to hide an overfull row.
            return Ok(BlockElem::single_layouter(
                Packed::new(CheckedCellElem::new(stack.pack(), None, false, None, path)),
                |cell, engine, locator, styles, region| {
                    let natural = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
                    let frame = typst_layout::layout_frame(
                        engine,
                        &cell.body,
                        locator,
                        styles,
                        natural,
                    )?;
                    if frame.width() > region.size.x + Abs::pt(0.01) {
                        typst::diag::bail!(
                            Span::detached(),
                            "horizontal-overflow: {} Row tracks need {:.2} units; inner width is {:.2}.",
                            cell.path.as_deref().unwrap_or("row"), frame.width().to_pt(), region.size.x.to_pt()
                        );
                    }
                    Ok(frame)
                },
            )
            .pack());
        }
        if self.columns.is_empty()
            || self.header > self.cells.len()
            || (!self.table && self.header != 0)
        {
            typst::diag::bail!(Span::detached(), "Invalid grid tracks or header");
        }
        let mut table = vec![];
        let mut grid = vec![];
        let mut header = vec![];
        let flow = self.breakable
            && self.cells.len() == 1
            && self.cells[0]
                .item
                .as_deref()
                .is_some_and(|item| !item.unbreakable && item.inset.is_none());
        let centered = self.cells.len() > 1
            && self
                .cells
                .iter()
                .all(|cell| cell.item.is_none() || matches!(cell.align, Align::Center));
        let simple_row = (row_offset.is_none() && self.simple_row(flow, centered))
            || (contents
                && matches!(self.rows.as_slice(), [None])
                && self
                    .columns
                    .iter()
                    .all(|track| matches!(track, Some(Track::Fixed(_))))
                && self.columns.len() == self.cells.len()
                && self.fill.is_none()
                && self.background.is_none()
                && self.cells.iter().all(|cell| {
                    cell.item.is_some()
                        && cell.inset == [0.; 4]
                        && cell.stroke == 0.
                        && cell.fill.is_none()
                        && cell.background.is_none()
                        && matches!(cell.align, Align::Start)
                }));
        let mut labels_at_width = Vec::new();
        let uniform = self
            .uniform
            .filter(|_| !self.shaped.is_empty() && self.shaped.len() == self.cells.len());
        if self.table {
            table.reserve(self.cells.len() - self.header + usize::from(self.header != 0));
        }
        let shared_stroke = uniform.as_ref().and_then(|style| {
            (style.stroke > 0.).then(|| Arc::new(Stroke::from_thickness(Abs::pt(style.stroke))))
        });
        // Plain cells share their entire paragraph style. Rich runs, links and
        // custom faces continue to carry their own styles.
        let mut labels = self
            .labels
            .map(|[size, factor]| text::label_styles(size, factor))
            .transpose()?;
        // All shaped labels bypass checked_cell, so the direction belongs on
        // the same style map. Applying it afterwards would copy it per label.
        if uniform.is_some()
            && let Some(styles) = &mut labels
        {
            styles.apply_one(TextElem::dir.set(TextDir::default()).into());
        }
        // Keep the placed layer in the semantic grid for split regions.
        let (background, cover) = if let Some(settings) = self.background {
            let image = settings.image(job)?;
            let cover = uniform.is_some().then(|| Packed::new(image.clone()));
            (Some(settings.layer(image)), cover)
        } else {
            (None, None)
        };
        let (mut row, mut col, mut track) = (1, 1, 0usize);
        for (index, mut cell) in self.cells.into_iter().enumerate() {
            if simple_row {
                // Both intrinsic and growing tracks now have their final width.
                labels_at_width.push(match (&self.columns[index], cell.item.as_deref()) {
                    (Some(Track::Fixed(w)), Some(item)) if contents => {
                        self.available.and_then(|h| item.outline_label(job, *w, h))
                    }
                    (
                        Some(Track::Fixed(w)),
                        Some(
                            item @ Item {
                                body: Body::Text(text),
                                ..
                            },
                        ),
                    ) if !contents
                        && item.width == Some(*w)
                        && item.inset.is_none()
                        && frames::plain(item)
                        && item.height.is_none()
                        && (centered || item.fill.is_none()) =>
                    {
                        text.row_frame(job, Some(Abs::pt(*w)))
                            .map(|(paragraph, mut frame)| {
                                if let Some(fill) = item.fill {
                                    frame.fill(color(fill));
                                }
                                row::LabelFrame {
                                    at: Point::zero(),
                                    frame,
                                    paragraph,
                                    unwrapped: true,
                                    link: None,
                                }
                            })
                    }
                    (Some(Track::Fixed(w)), Some(item))
                        if !contents
                            && frames::plain(item)
                            && item.height.is_none()
                            && item.width.is_none_or(|width| width == *w)
                            && item.inset.is_none()
                            && item.fill.is_none() =>
                    {
                        item.label_frame(job, *w, f64::INFINITY)
                    }
                    _ => None,
                });
            }
            cell.fill = cell.fill.or(self.fill);
            let position = row_offset.map(|offset| Position {
                row: row + offset,
                col,
                name: if self.table { "Table" } else { "Grid" },
                fixed: matches!(self.rows.get(row - 1), Some(Some(Track::Fixed(_)))),
                repeated: self.header != 0 && index >= self.header,
            });
            let child_path = if position.is_none() && self.available.is_some() {
                cell.item
                    .as_ref()
                    .and_then(|item| item.path.as_deref())
                    .map(Arc::from)
            } else {
                None
            };
            track = track.saturating_add(cell.span.unwrap_or(NonZeroUsize::MIN).get());
            col += 1;
            if track >= self.columns.len() {
                row += 1;
                col = 1;
                track = 0;
            }
            let text = cell.text.is_some() || cell.label.is_some();
            let body = match (cell.item, cell.text, cell.minimum) {
                (Some(mut item), None, None) => {
                    if cell.flex {
                        fit_track(&mut item);
                    }
                    let mut overlay = None;
                    if matches!(cell.align, Align::Stretch) {
                        if item.borders.is_some()
                            || item.radii.is_some()
                            || item.background.is_some()
                            || item.href.is_some()
                        {
                            // The grid expands a lone multi-layouter to every final
                            // row region, even after this cell's text has ended.
                            // Keep the link on the paint so it shares those bounds.
                            let mut frame = Item {
                                body: Body::Column(Vec::new()),
                                path: None,
                                flex: false,
                                limit: None,
                                borders: item.borders.take(),
                                fill: item.fill.take(),
                                radii: item.radii.take(),
                                background: item.background.take(),
                                inset: None,
                                width: None,
                                height: None,
                                grow: None,
                                minimum: None,
                                align: None,
                                id: None,
                                href: item.href.take(),
                                sticky: false,
                                unbreakable: true,
                                gap: 0.,
                            }
                            .content(job)?;
                            let paint = if let Some(link) = frame.to_packed_mut::<LinkElem>() {
                                &mut link.body
                            } else {
                                &mut frame
                            };
                            if let Some(block) = paint.to_packed_mut::<BlockElem>() {
                                block.width.set(Custom(Ratio::one().into()));
                                block.height.set(Sizing::Rel(Ratio::one().into()));
                            }
                            overlay = Some(frame);
                        } else {
                            cell.fill = item.fill.take();
                        }
                    }
                    // Only checked cells consume the internal frame plan directly.
                    let mut body = if position.is_some()
                        && matches!(cell.align, Align::Start | Align::Stretch)
                        && !cell.fits
                        && !text
                        && cell.limit.or(self.available).is_some()
                        && overlay.is_none()
                        && let Some(card) = frames::card(&item)?
                    {
                        card
                    } else if let Body::Label(value, size, factor, bold) = &item.body
                        && position.is_none()
                        && matches!(cell.align, Align::Start | Align::Stretch)
                        && !item.unbreakable
                        && frames::plain(&item)
                        && item.height.is_none()
                        && item.inset.is_none()
                        && item.fill.is_none()
                        && matches!(self.columns.get(index), Some(Some(Track::Fixed(w))) if item.width.is_none_or(|width| width == *w))
                    {
                        text::label(value, size.to_bits(), factor.to_bits(), *bold)?
                    } else {
                        item.content(job)?
                    };
                    if let Some(paint) = overlay {
                        body = pdf_lib_background(paint, body);
                    }
                    // Position the entire item vertically, not its descendants.
                    if matches!(cell.align, Align::Start | Align::Stretch) {
                        body
                    } else {
                        block(body.aligned(Alignment::TOP)).pack()
                    }
                }
                (None, Some(text), None) => text.content(job, true)?,
                (None, None, Some(pt)) => BlockElem::new()
                    .with_height(Sizing::Rel(Abs::pt(pt).into()))
                    .pack(),
                (None, None, None) => match cell.label {
                    Some(label) => {
                        let Some(styles) = &labels else {
                            typst::diag::bail!(Span::detached(), "Missing cell style");
                        };
                        let body = TextElem::packed(label);
                        if uniform.is_some() {
                            body
                        } else {
                            body.styled_with_map(styles.clone())
                        }
                    }
                    None => Content::empty(),
                },
                _ => typst::diag::bail!(Span::detached(), "Conflicting cell contents"),
            };
            let limit = cell
                .limit
                .or_else(|| self.available.map(|h| h - cell.inset[1] - cell.inset[3]));
            let body = if !cell.fits && (text || limit.is_some()) {
                checked_cell(
                    body,
                    limit,
                    text,
                    position,
                    child_path.or_else(|| path.clone()),
                )
            } else {
                body
            };
            let body = if uniform.is_some() {
                body
            } else {
                body.styled(TextElem::dir.set(TextDir::default()))
            };
            let align = match cell.align {
                Align::Start | Align::Stretch => VAlignment::Top,
                Align::Center => VAlignment::Horizon,
                Align::End => VAlignment::Bottom,
            };
            let mut inset = sides(cell.inset).map(|v| Some(Abs::pt(v).into()));
            let layer = cell
                .background
                .map(|layer| layer.content(job))
                .transpose()?;
            let body = if let Some(layer) = layer.or_else(|| background.clone()) {
                let padded = block(body).with_inset(inset).pack();
                inset = Sides::splat(Some(Abs::zero().into()));
                let edge = Abs::pt(cell.stroke / 2.);
                let paint = typst::layout::PadElem::new(layer)
                    .with_left(edge.into())
                    .with_top(edge.into())
                    .with_right(edge.into())
                    .with_bottom(edge.into())
                    .pack();
                placed(paint) + padded
            } else {
                body
            };
            let stroke = shared_stroke.clone().or_else(|| {
                (cell.stroke > 0.).then(|| Arc::new(Stroke::from_thickness(Abs::pt(cell.stroke))))
            });
            // Typst uses distinct element types for semantic tables and grids.
            macro_rules! packed_cell {
                ($ty:ident) => {
                    Packed::new(
                        $ty::new(body)
                            .with_align(Custom(Alignment::Both(HAlignment::Left, align)))
                            .with_inset(Custom(inset))
                            .with_fill(Custom(
                                cell.fill
                                    .map(|v| color(v).into())
                                    .or_else(|| self.tile.clone()),
                            ))
                            .with_stroke(Sides::splat(Some(stroke)))
                            .with_colspan(cell.span.unwrap_or(NonZeroUsize::MIN))
                            .with_breakable(Custom(self.breakable)),
                    )
                };
            }
            if self.table {
                let item = TableItem::Cell(packed_cell!(TableCell));
                if index < self.header {
                    header.push(item);
                } else {
                    table.push(TableChild::Item(item));
                }
            } else {
                grid.push(GridChild::Item(GridItem::Cell(packed_cell!(GridCell))));
            }
        }
        let columns = tracks(self.columns);
        let rows = tracks(self.rows);
        let x = TrackSizings(
            self.gutters
                .into_iter()
                .map(|pt| Sizing::Rel(Abs::pt(pt).into()))
                .collect(),
        );
        let y = TrackSizings(std::iter::once(Sizing::Rel(Abs::pt(self.row_gap).into())).collect());
        let body = if self.table {
            if !header.is_empty() {
                table.insert(
                    0,
                    TableChild::Header(Packed::new(TableHeader::new(header).with_repeat(true))),
                );
            }
            TableElem::new(table)
                .with_columns(columns)
                .with_rows(rows)
                .with_column_gutter(x)
                .with_row_gutter(y)
                .pack()
        } else {
            let grid = GridElem::new(grid)
                .with_columns(columns)
                .with_rows(rows)
                .with_column_gutter(x)
                .with_row_gutter(y);
            if simple_row {
                let plan = frames::RowElem::new(Packed::new(grid), labels_at_width, flow, centered);
                BlockElem::multi_layouter(Packed::new(plan), frames::row).pack()
            } else {
                grid.pack()
            }
        };
        Ok(if let Some(style) = uniform {
            frames::uniform(body, labels.unwrap(), style, self.shaped, cover)
        } else {
            body
        })
    }
}
