//! The wire tree contains constraints, never measured positions or tracks.
use super::*;

mod column;

pub(super) struct Layout<'a, 'b, 'c> {
    pub engine: &'a mut Engine<'b>,
    pub errors: &'a mut ecow::EcoVec<SourceDiagnostic>,
    pub styles: StyleChain<'c>,
    pub height: f64,
    pub page_width: f64,
    pub in_cell: bool,
    pub measuring: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Length {
    Fixed(f64),
    Percent(f64),
    Fit,
    Auto,
}
impl Length {
    pub(super) fn resolve(self, width: f64) -> Option<f64> {
        match self {
            Self::Fixed(v) => Some(v),
            Self::Percent(v) => Some(width * v),
            _ => None,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Column(Vec<Node>),
    Row(Vec<Node>),
    Grid(grid::Input),
    Image(image::Input),
    Text(text::Text),
    Label(String, f64, f64, bool),
    Break(bool),
    Space,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Node {
    pub body: Kind,
    pub width: Option<Length>,
    pub max_width: Option<Length>,
    pub basis: Option<Length>,
    pub grow: Option<f64>,
    pub height: Option<f64>,
    #[serde(default)]
    pub minimum: f64,
    #[serde(default)]
    pub margin_top: f64,
    #[serde(default)]
    pub margin_bottom: f64,
    #[serde(default)]
    auto_margin: bool,
    pub align_self: Option<String>,
    pub align_content: Option<String>,
    align_items: Option<String>,
    justify: Option<String>,
    #[serde(default)]
    row_gap: f64,
    #[serde(default)]
    column_gap: f64,
    #[serde(default)]
    wrap: bool,
    #[serde(default)]
    fill_last: bool,
    #[serde(default)]
    sticky: bool,
    #[serde(default)]
    unbreakable: bool,
    pub inset: Option<[f64; 4]>,
    borders: Option<[Option<Border>; 4]>,
    radii: Option<[f64; 4]>,
    fill: Option<[u8; 4]>,
    background: Option<image::Background>,
    id: Option<String>,
    href: Option<String>,
    limit: Option<limit::Limit>,
}

impl Node {
    pub(super) fn collect_targets(&self, page: usize, targets: &mut HashMap<String, usize>) {
        if let Some(id) = &self.id {
            targets.insert(id.clone(), page);
        }
        match &self.body {
            Kind::Row(children) | Kind::Column(children) => {
                for child in children {
                    child.collect_targets(page, targets);
                }
            }
            Kind::Text(text) => {
                if let Some(id) = &text.anchor {
                    targets.insert(id.clone(), page);
                }
            }
            _ => {}
        }
    }

    pub(super) fn stack_style(&self) -> Option<[f64; 2]> {
        let Kind::Label(_, size, factor, _) = &self.body else {
            return None;
        };
        (matches!(self.width, Some(Length::Fit))
            && self.max_width.is_none()
            && self.basis.is_none()
            && self.grow.unwrap_or_default() == 0.
            && self.margin_top == 0.
            && self.margin_bottom == 0.
            && self.inset.is_none()
            && self.height.is_none()
            && self.minimum == 0.
            && self.limit.is_none()
            && self.href.is_none()
            && self.id.is_none()
            && self.fill.is_none()
            && self.background.is_none()
            && self.borders.is_none())
        .then_some([*size, *factor])
    }

    pub(super) fn layout(
        self,
        ctx: &mut Layout,
        available: f64,
        forced: Option<f64>,
        path: &str,
    ) -> SourceResult<Item> {
        let inset = self.inset.unwrap_or_default();
        let [l, t, r, b] = inset;
        let cap = self
            .max_width
            .and_then(|v| v.resolve(available))
            .unwrap_or(ctx.page_width);
        let requested = forced.or_else(|| self.width.and_then(|v| v.resolve(available)));
        let fit = forced.is_none() && matches!(self.width, Some(Length::Fit | Length::Auto));
        let outer = requested.unwrap_or(available).min(cap);
        let inner = outer - l - r;
        let invalid = inner < -0.01 || !outer.is_finite();
        if invalid || (outer > available + 0.01 && !matches!(self.body, Kind::Image(_))) {
            let issue = typst::diag::error!(
                Span::detached(),
                "horizontal-overflow: {path} exceeds available width"
            );
            if invalid {
                return Err(ecow::eco_vec![issue]);
            }
            // A valid but oversized box still contributes to its parent's height.
            ctx.errors.push(issue);
        }
        let mut width = (!fit || cap < available).then_some(outer);
        let mut height = self.height;
        let mut minimum = (self.minimum - t - b).max(0.);
        let mut limit = self.limit;
        if let Some(limit) = &mut limit {
            limit.resolve(inner, height.map(|v| v - t - b), ctx.height);
        }
        let align = self.align_items.as_deref().unwrap_or("start");
        let justify = self.justify.as_deref().unwrap_or("start");
        let body = match self.body {
            Kind::Break(weak) => Body::Break(weak),
            Kind::Space => {
                if !self.fill_last {
                    height = Some(height.unwrap_or_default().max(self.minimum).max(t + b));
                }
                Body::Column(vec![])
            }
            Kind::Text(mut text) => {
                if let Some(limits) = &mut limit
                    && text.words_fit(inner)
                {
                    if limits.tracking_only() {
                        limit = None;
                    } else {
                        limits.short_words(inner, text.plain_size());
                    }
                }
                text.layout_paragraphs(ctx, inner, path)?;
                if limit.is_none()
                    && !fit
                    && let Some(label) = text.counter_label(ctx, inner)
                {
                    label
                } else {
                    Body::Text(text)
                }
            }
            Kind::Label(v, s, f, bold) => {
                if s * f + t + b > ctx.height + 0.01 {
                    typst::diag::bail!(
                        Span::detached(),
                        "vertical-overflow: {path} line exceeds the page body"
                    );
                }
                Body::Label(v, s, f, bold)
            }
            Kind::Image(image) => {
                let (image, w, h) =
                    image.layout(ctx.engine, available, requested, height, cap, inset)?;
                if w > available + 0.01 {
                    typst::diag::bail!(
                        Span::detached(),
                        "horizontal-overflow: {path} image exceeds available width"
                    );
                }
                width = Some(w);
                height = Some(h);
                if ctx.measuring {
                    Body::Column(vec![])
                } else {
                    Body::Image(image)
                }
            }
            Kind::Grid(grid) => {
                let (grid, w) = grid.layout(ctx, forced.unwrap_or(available), inset, path)?;
                width = Some(w);
                Body::Grid(grid)
            }
            Kind::Row(children) => {
                let grid = grid::row::layout(
                    children,
                    ctx,
                    inner,
                    height.map(|v| v - t - b),
                    minimum,
                    self.column_gap,
                    self.row_gap,
                    self.wrap,
                    align,
                    if fit { "start" } else { justify },
                    !self.unbreakable,
                    path,
                )?;
                if !self.wrap {
                    minimum = 0.;
                }
                Body::Grid(grid)
            }
            Kind::Column(mut children) => {
                for child in &mut children {
                    if let Some(basis) = child
                        .basis
                        .and_then(|v| v.resolve((height.unwrap_or_default() - t - b).max(0.)))
                        && basis > 0.
                    {
                        child.height = None;
                        child.minimum = child.minimum.max(basis);
                    }
                }
                let distribute = matches!(justify, "end" | "center" | "space-between")
                    || children
                        .iter()
                        .any(|n| n.auto_margin || n.grow.unwrap_or_default() > 0.);
                let bounded = height.is_some()
                    || self.fill_last
                    || ((minimum > 0. || self.grow.is_some()) && distribute);
                let grow = bounded && children.iter().any(|n| n.grow.unwrap_or_default() > 0.);
                let auto = bounded && !grow && children.iter().any(|n| n.auto_margin);
                let justify = if bounded && !grow && !auto {
                    justify
                } else {
                    "start"
                };
                let column = Column {
                    gap: self.row_gap,
                    align,
                    justify,
                    grow,
                    auto,
                    ..Default::default()
                };
                let mut items = column.place(children, ctx, inner, path)?;
                if height.is_some() || (bounded && distribute && !self.fill_last) {
                    let mut used = t + b;
                    let mut weight = 0.;
                    let mut bases = Vec::with_capacity(items.len());
                    for item in &items {
                        let basis = if matches!(item.body, Body::Space(_)) {
                            0.
                        } else if let Some(h) =
                            item.height.or_else(|| item.plain_height(ctx, inner))
                        {
                            h
                        } else {
                            item.natural_height(ctx, inner)?
                        };
                        used += basis + item.gap;
                        weight += item.grow.unwrap_or_default();
                        bases.push(basis);
                    }
                    if let Some(h) = height
                        && used > h + 0.01
                    {
                        let mut errors = ecow::eco_vec![typst::diag::error!(
                            Span::detached(),
                            "vertical-overflow: {path} needs {used:.2} pt; fixed height is {h:.2} pt."
                        )];
                        for (item, basis) in items.iter().zip(&bases) {
                            if *basis > h - t - b + 0.01
                                && let Some(child) = &item.path
                            {
                                errors.push(typst::diag::error!(
                                    Span::detached(),
                                    "vertical-overflow: {child} exceeds available height"
                                ));
                            }
                        }
                        return Err(errors);
                    }
                    if height.is_none() && used < self.minimum {
                        height = Some(self.minimum);
                    }
                    let free = (height.unwrap_or(used) - used).max(0.);
                    for (item, basis) in items.iter_mut().zip(bases) {
                        if height.is_none() && self.grow.is_none() {
                            // A satisfied minimum leaves the column free to fragment.
                            item.grow = None;
                        } else if let Some(g) = item.grow {
                            item.resize(basis, free * g / weight);
                        }
                    }
                }
                Body::Column(items)
            }
        };
        if height.unwrap_or_default().max(self.minimum) > ctx.height + 0.01 {
            typst::diag::bail!(
                Span::detached(),
                "vertical-overflow: {path} exceeds the page body"
            );
        }
        let item = Item {
            body,
            path: Some(path.into()),
            flex: false,
            limit,
            width,
            height,
            minimum: (height.is_none() && minimum > 0.).then_some(minimum),
            grow: None,
            inset: self.inset,
            borders: self.borders,
            radii: self.radii,
            fill: self.fill,
            background: self.background,
            align: None,
            id: self.id,
            href: self.href,
            sticky: self.sticky,
            unbreakable: self.unbreakable || height.is_some(),
            gap: 0.,
        };
        // Grid cells already check the complete frame against their track
        // and fresh-page limit. A separate probe would lay it out twice.
        if self.unbreakable
            && !ctx.in_cell
            && height.is_none()
            && item.natural_height(ctx, available)? > ctx.height + 0.01
        {
            typst::diag::bail!(
                Span::detached(),
                "vertical-overflow: {path} cannot fit on a fresh page"
            );
        }
        if fit
            && cap > available
            && self.max_width.is_some()
            && matches!(item.body, Body::Text(_) | Body::Label(..))
        {
            let content = item.clone().content(ctx.engine.world)?;
            let link = LocatorLink::measure(Location::new(1), Span::detached());
            let region = Region::new(Size::new(Abs::pt(cap), Abs::inf()), Axes::splat(false));
            if typst_layout::layout_frame(
                ctx.engine,
                &content,
                Locator::link(&link),
                ctx.styles,
                region,
            )?
            .width()
            .to_pt()
                > available + 0.01
            {
                typst::diag::bail!(
                    Span::detached(),
                    "horizontal-overflow: {path} exceeds available width"
                );
            }
        }
        Ok(item)
    }
}

impl Item {
    pub(super) fn plain_height(&self, ctx: &Layout, width: f64) -> Option<f64> {
        if self.height.is_some()
            || self.minimum.is_some()
            || self.limit.is_some()
            || self.background.is_some()
            || self.id.is_some()
            || self.href.is_some()
            || ctx.styles.get(TextElem::lang) != typst::text::Lang::ENGLISH
            || ctx.styles.get(TextElem::region).is_some()
            || self.width.is_some_and(|w| w > width)
        {
            return None;
        }
        if let Body::Grid(grid) = &self.body {
            let [_, top, _, bottom] = self.inset.unwrap_or_default();
            return Some(top + grid.label_row_height(ctx)? + bottom);
        }
        if self.inset.is_some() {
            return None;
        }
        // Hyphenation cannot change a label that fits on one line.
        if let Body::Text(text) = &self.body
            && self.plain_box()
            && text::plain::english_ltr(ctx.styles)
        {
            let (_, frame) =
                text.row_frame(ctx.engine.world, Some(Abs::pt(self.width.unwrap_or(width))))?;
            return Some(frame.height().to_pt());
        }
        if ctx.styles.get(TextElem::hyphenate).unwrap_or(false) {
            return None;
        }
        // Use the same memoized frame as final layout, including wrapped lines.
        if self.width.is_none()
            && self.plain_box()
            && let Body::Label(value, size, factor, bold) = &self.body
            && *size > 0.
            && *factor >= 1.
            && text::plain::eligible(value)
        {
            return text::plain::paragraph(
                ctx.engine.world,
                value,
                Abs::pt(*size),
                factor.to_bits(),
                *bold,
                Abs::pt(width),
            )
            .map(|frame| frame.height().to_pt());
        }
        let (_, frame) = self.fitted_label(ctx.engine.world, width)?;
        Some(frame.height().to_pt())
    }

    fn natural_height(&self, ctx: &mut Layout, width: f64) -> SourceResult<f64> {
        if let Some(size) = self.natural_text_size(ctx)
            && size.x.to_pt() <= self.width.unwrap_or(width).min(width)
        {
            return Ok(size.y.to_pt());
        }
        let mut probe = self.clone();
        probe.grow = None;
        probe.href = None;
        let content = probe.content(ctx.engine.world)?;
        measure(ctx.engine, ctx.styles, &content, width)
    }

    fn resize(&mut self, basis: f64, extra: f64) {
        let height = basis + extra;
        let [_, t, _, b] = self.inset.unwrap_or_default();
        self.height = Some(height);
        self.minimum = None;
        if let Body::Grid(grid) = &mut self.body {
            grid.set_row_height(height - t - b);
        }
        if let Body::Image(image) = &mut self.body {
            image.resize(height - t - b);
        }
        if let Body::Column(children) = &mut self.body {
            let weight: f64 = children.iter().filter_map(|n| n.grow).sum();
            for child in children {
                if let Some(g) = child.grow
                    && weight > 0.
                {
                    child.resize(child.height.unwrap_or_default(), extra * g / weight);
                }
            }
        }
    }
}

#[derive(Default)]
struct Column<'a> {
    root: bool,
    last: bool,
    gap: f64,
    align: &'a str,
    justify: &'a str,
    grow: bool,
    auto: bool,
}

pub(super) fn flow(
    nodes: Vec<Node>,
    ctx: &mut Layout,
    width: f64,
    last: bool,
    path: &str,
) -> SourceResult<Vec<Item>> {
    Column {
        root: true,
        last,
        ..Default::default()
    }
    .place(nodes, ctx, width, path)
}

impl Column<'_> {
    fn place(
        self,
        nodes: Vec<Node>,
        ctx: &mut Layout,
        width: f64,
        path: &str,
    ) -> SourceResult<Vec<Item>> {
        let count = nodes.len();
        let mut out = Vec::with_capacity(count);
        let mut previous: Option<f64> = None;
        let space = || Item {
            body: Body::Space(1.),
            ..Default::default()
        };
        if matches!(self.justify, "center" | "end") {
            out.push(space());
        }
        for (i, mut node) in nodes.into_iter().enumerate() {
            if node.grow.is_none()
                && node.minimum == 0.
                && !node.fill_last
                && node.inset.is_none()
                && (node.height == Some(0.)
                    || node.height.is_none()
                        && (matches!(node.body, Kind::Space)
                            || matches!(&node.body,Kind::Text(text) if text.empty())
                            || matches!(&node.body,Kind::Column(children) if children.is_empty())))
            {
                // Empty cell content still participates in the grid's row gaps.
                if !ctx.in_cell {
                    ctx.engine.sink.warn(typst::diag::warning!(
                        Span::detached(),
                        "Skipping zero-height body node at {path}[{i}]."
                    ));
                }
                continue;
            }
            let gap = previous.map_or(0., |v| v.max(node.margin_top) + self.gap);
            let spacer = (self.auto && node.auto_margin)
                || (previous.is_some() && self.justify == "space-between");
            let bottom = node.margin_bottom;
            let grow = if self.last && i + 1 == count && node.fill_last {
                Some(1.)
            } else {
                node.grow.filter(|g| self.grow && *g > 0.)
            };
            // An unbounded column has no free height to pass to its children.
            // Do not let a nested auto margin consume the rest of the page.
            node.grow = grow;
            let align = node
                .align_self
                .as_deref()
                .filter(|v| *v != "auto")
                .unwrap_or(self.align);
            let forced = (align == "stretch").then_some(width);
            let align = if matches!(align, "center" | "end") {
                Some(align.to_owned())
            } else if (!self.root || matches!(node.body, Kind::Grid(_)))
                && ctx.styles.get(TextElem::lang).dir() == typst::layout::Dir::RTL
            {
                Some("start".into())
            } else {
                None
            };
            let child_path = if !self.root {
                format!("{path}.children[{i}]")
            } else if path.starts_with("explicitPage") {
                path.into()
            } else {
                format!("{path}[{i}]")
            };
            let mut item = match node.layout(ctx, width, forced, &child_path) {
                Ok(item) => item,
                Err(issues) => {
                    ctx.errors.extend(issues);
                    continue;
                }
            };
            if matches!(&item.body, Body::Grid(grid) if grid.may_be_empty())
                && item.natural_height(ctx, width)? <= 0.
            {
                ctx.engine.sink.warn(typst::diag::warning!(
                    Span::detached(),
                    "Skipping zero-height body node at {child_path}."
                ));
                continue;
            }
            if spacer {
                out.push(space());
            }
            previous = Some(bottom);
            if let Body::Break(weak) = item.body {
                // A standalone box has no pages, but the break still resets margins.
                if !ctx.measuring && (!weak || !self.root || !out.is_empty()) {
                    out.push(item);
                }
                previous = None;
                continue;
            }
            item.gap = gap;
            item.grow = grow;
            item.align = align;
            // Breaks must escape enclosing blocks. Paint each fragment but
            // register the anchor only on the first nonempty fragment.
            if let Body::Column(parts) = &mut item.body
                && parts.iter().any(|p| matches!(p.body, Body::Break(_)))
            {
                let mut fragment = Vec::new();
                for part in std::mem::take(parts) {
                    if !matches!(part.body, Body::Break(_)) {
                        fragment.push(part);
                        continue;
                    }
                    if !fragment.is_empty() {
                        out.push(Item {
                            body: Body::Column(std::mem::take(&mut fragment)),
                            ..item.clone()
                        });
                        item.id = None;
                        item.gap = 0.;
                    }
                    if !self.root || !out.is_empty() || matches!(part.body, Body::Break(false)) {
                        out.push(part);
                    }
                }
                if fragment.is_empty() {
                    previous = None;
                    continue;
                }
                item.body = Body::Column(fragment);
            }
            out.push(item);
        }
        if self.justify == "center" {
            out.push(space());
        }
        Ok(out)
    }
}
