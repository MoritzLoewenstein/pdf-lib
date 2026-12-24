use super::*;
use std::num::NonZeroUsize;
use std::sync::Arc;
use typst::foundations::{Args, Construct, Recipe, Selector, Transformation};
use typst::layout::{
    Alignment, BoxElem, Dir, Fr, GridCell, GridChild, GridElem, GridItem, HAlignment, Ratio,
    Sizing, TrackSizings, VAlignment,
};
use typst::model::{OutlineEntry, TableCell, TableChild, TableElem, TableHeader, TableItem};
use typst::text::TextDir;
use typst::visualize::{Paint, Stroke};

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

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    labels: Option<[f64; 2]>,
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
    widths: Vec<f64>,
    inset: [f64; 4],
    align: Align,
    stroke: f64,
}

#[derive(Clone, Deserialize)]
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

impl Grid {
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
                    let link = LocatorLink::measure(Location::new(1), Span::detached());
                    let frame = typst_layout::layout_frame(
                        engine,
                        &TextElem::packed(label.as_str()),
                        Locator::link(&link),
                        styles.chain(&props),
                        Region::new(Size::splat(Abs::inf()), Axes::splat(false)),
                    )?;
                    cell.fits = frame.width().to_pt() < width
                        && limit.is_none_or(|h| frame.height().to_pt() <= h);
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
        for line in self.lines {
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
            let mut content = line.content(job, path.clone())?;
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
                let entry = ParElem::new(
                    BoxElem::new()
                        .with_width(Sizing::Rel(Ratio::one().into()))
                        .with_body(Some(content))
                        .pack(),
                )
                .pack();
                content = OutlineEntry::new(NonZeroUsize::MIN, entry.clone())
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
    position: Option<(usize, usize)>,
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
    position: Option<(usize, usize)>,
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
                if let Some((row, col)) = cell.position {
                    typst::diag::bail!(Span::detached(), "horizontal-overflow: {} row {row}, cell {col} content exceeds its available width.", cell.path.as_deref().unwrap_or("grid"));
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
        let frame = typst_layout::layout_frame(engine, &cell.body, locator, styles, natural)?;
        if cell
            .limit
            .is_some_and(|limit| frame.height() > limit + Abs::pt(0.01))
        {
            typst::diag::bail!(
                Span::detached(),
                "vertical-overflow: {} content exceeds available track height", cell.path.as_deref().unwrap_or("cell")
            );
        }
        Ok(frame)
    })
    .pack()
}

impl Line {
    fn content(self, job: Resources<'_>, path: Option<Arc<str>>) -> SourceResult<Content> {
        if let Some(gap) = self.stack {
            use typst::layout::{StackChild, StackElem};
            let mut labels = Vec::with_capacity(self.cells.len());
            for cell in self.cells {
                let body = match (cell.text, cell.label, self.labels) {
                    (Some(text), None, _) => text.content(job)?,
                    (None, Some(label), Some([size, factor])) => {
                        let mut styles = text::label_styles(size, factor)?;
                        if cell.bold {
                            styles.set(TextElem::weight, FontWeight::BOLD);
                        }
                        TextElem::packed(label).styled_with_map(styles)
                    }
                    _ => typst::diag::bail!(Span::detached(), "Expected a stack label"),
                };
                labels.push(StackChild::Block(body));
            }
            let stack = StackElem::new(labels)
                .with_dir(Dir::LTR)
                .with_spacing(Some(Abs::pt(gap).into()));
            // Size intrinsic labels together in their actual cell. A stack
            // must not silently wrap its last label to hide an overfull row.
            return Ok(BlockElem::single_layouter(
                Packed::new(stack),
                |stack, engine, locator, styles, region| {
                    let natural = Region::new(Size::splat(Abs::inf()), Axes::splat(false));
                    let frame = typst_layout::layout_frame(
                        engine,
                        stack.pack_ref(),
                        locator,
                        styles,
                        natural,
                    )?;
                    if frame.width() > region.size.x + Abs::pt(0.01) {
                        typst::diag::bail!(
                            Span::detached(),
                            "horizontal-overflow: row tracks exceed cell width"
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
        // Plain cells share their entire paragraph style. Rich runs, links and
        // custom faces continue to carry their own styles.
        let labels = self
            .labels
            .map(|[size, factor]| text::label_styles(size, factor))
            .transpose()?;
        let background = self
            .background
            .map(|layer| layer.content(job))
            .transpose()?;
        let (mut row, mut col, mut track) = (1, 1, 0usize);
        for (index, mut cell) in self.cells.into_iter().enumerate() {
            cell.fill = cell.fill.or(self.fill);
            let position = self.available.map(|_| (row, col));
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
                    let mut body = item.content(job)?;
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
                (None, Some(text), None) => text.content(job)?,
                (None, None, Some(pt)) => BlockElem::new()
                    .with_height(Sizing::Rel(Abs::pt(pt).into()))
                    .pack(),
                (None, None, None) => match cell.label {
                    Some(label) => {
                        let Some(styles) = &labels else {
                            typst::diag::bail!(Span::detached(), "Missing cell style");
                        };
                        TextElem::packed(label).styled_with_map(styles.clone())
                    }
                    None => Content::empty(),
                },
                _ => typst::diag::bail!(Span::detached(), "Conflicting cell contents"),
            };
            let limit = cell
                .limit
                .or_else(|| self.available.map(|h| h - cell.inset[1] - cell.inset[3]));
            let body = if !cell.fits && (text || limit.is_some()) {
                checked_cell(body, limit, text, position, path.clone())
            } else {
                body
            };
            let body = body.styled(TextElem::dir.set(TextDir::default()));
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
            let stroke =
                (cell.stroke > 0.).then(|| Arc::new(Stroke::from_thickness(Abs::pt(cell.stroke))));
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
        Ok(if self.table {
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
            GridElem::new(grid)
                .with_columns(columns)
                .with_rows(rows)
                .with_column_gutter(x)
                .with_row_gutter(y)
                .pack()
        })
    }
}
