use super::*;
use typst::foundations::{Args, Construct, Derived, PathOrStr};
use typst::layout::{
    Alignment, Corners, Frame, FrameItem, HAlignment, PlaceElem, Ratio, Rel, Size, Sizing,
    VAlignment,
};
use typst::loading::{DataSource, LoadSource, Loaded};
use typst::model::ArtifactKind;
use typst::syntax::Spanned;
use typst::visualize::{Curve, Geometry, ImageElem, ImageFit, Paint, RelativeTo, Tiling};
use typst_utils::Numeric;

fn asset(job: Resources<'_>, path: &str) -> SourceResult<ImageElem> {
    let key = format!("/{path}");
    let Ok(vpath) = VirtualPath::new(&key) else {
        typst::diag::bail!(Span::detached(), "Invalid image path: {path}");
    };
    if !path.starts_with("assets/") || vpath.get_with_slash() != key {
        typst::diag::bail!(Span::detached(), "Invalid image path: {path}");
    }
    let root = RootedPath::new(VirtualRoot::Project, vpath);
    let id = root.clone().intern();
    let Ok(bytes) = job.file(id) else {
        typst::diag::bail!(Span::detached(), "Unknown image asset: {path}");
    };
    let loaded = Loaded::new(Spanned::detached(LoadSource::Path(id)), bytes);
    Ok(ImageElem::new(Derived::new(
        DataSource::Path(PathOrStr::Path(root)),
        loaded,
    )))
}

fn sized(image: ImageElem, size: Size) -> Content {
    image
        .with_width(Custom(size.x.into()))
        .with_height(Sizing::Rel(size.y.into()))
        .pack()
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Fit {
    Fill,
    Contain,
    Cover,
    None,
    ScaleDown,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    path: String,
    alt: Option<String>,
    contain: bool,
    info: Option<[f64; 2]>,
    fit: Fit,
    position: [f64; 2],
    max_height: Option<f64>,
    min_height: Option<f64>,
    flex: bool,
}

impl Input {
    pub(super) fn layout(
        self,
        engine: &mut Engine,
        _available: f64,
        width: Option<f64>,
        height: Option<f64>,
        max_width: f64,
        [left, top, right, bottom]: [f64; 4],
    ) -> SourceResult<(Image, f64, f64)> {
        let (dx, dy) = (left + right, top + bottom);
        let max_width = max_width - dx;
        let max_height = self.max_height.unwrap_or(f64::INFINITY) - dy;
        if max_width <= 0. || max_height <= 0. {
            typst::diag::bail!(
                Span::detached(),
                "Image maxWidth and maxHeight must leave room inside its padding and borders."
            );
        }
        let width = width.map(|w| w - dx);
        let height = height.map(|h| h - dy);
        if width.is_some_and(|w| w <= 0.) || height.is_some_and(|h| h <= 0.) {
            typst::diag::bail!(
                Span::detached(),
                "Image width and height must leave room inside its padding and borders."
            );
        }

        // Fixed, stretched images need no intrinsic measurement before painting.
        let [iw, ih] = match (width, height, self.fit, self.info) {
            (Some(w), Some(h), Fit::Fill, _) => [w, h],
            (_, _, _, Some(info)) => info,
            _ => {
                let image = Packed::new(asset(engine.world, &self.path)?);
                let decoded = image.decode(engine, StyleChain::new(&LIBRARY.styles))?;
                [decoded.width(), decoded.height()]
            }
        };
        if iw <= 0. || ih <= 0. {
            typst::diag::bail!(
                Span::detached(),
                "Image dimensions must be greater than zero."
            );
        }
        let ratio = iw / ih;
        let width = width.unwrap_or_else(|| height.map_or(iw, |h| h * ratio));
        let height = height.unwrap_or(width / ratio);
        let scale = 1_f64.min(max_width / width).min(max_height / height);
        // A height cap must not give back space allocated by the row.
        let w = if self.flex {
            width.min(max_width)
        } else {
            width * scale
        };
        let h = (height * scale).max(self.min_height.unwrap_or_default() - dy);

        let image = Image {
            path: self.path,
            alt: self.alt,
            contain: self.contain,
            viewport: [w, h],
            sizing: Some(([iw, ih], self.fit, self.position)),
            art: Artwork::fit([w, h], [iw, ih], self.fit, self.position),
        };
        Ok((image, w + dx, h + dy))
    }
}

impl Artwork {
    fn fit([w, h]: [f64; 2], [iw, ih]: [f64; 2], fit: Fit, position: [f64; 2]) -> Self {
        let (sx, sy) = (w / iw, h / ih);
        let scale = match fit {
            Fit::Fill => None,
            Fit::Contain => Some(sx.min(sy)),
            Fit::Cover => Some(sx.max(sy)),
            Fit::None => Some(1.),
            Fit::ScaleDown => Some(1_f64.min(sx).min(sy)),
        };
        let (width, height) = match scale {
            None => (w, h),
            Some(s) => (
                if s == sx { w } else { iw * s },
                if s == sy { h } else { ih * s },
            ),
        };
        let x = (w - width) * position[0];
        let y = (h - height) * position[1];
        Self {
            x,
            y,
            width,
            height,
            clip: x < 0. || y < 0. || x + width > w || y + height > h,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Image {
    path: String,
    alt: Option<String>,
    contain: bool,
    viewport: [f64; 2],
    #[serde(skip)]
    sizing: Option<([f64; 2], Fit, [f64; 2])>,
    art: Artwork,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Artwork {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    clip: bool,
}

impl Image {
    pub(super) fn resize(&mut self, height: f64) {
        if let Some((size, fit, position)) = self.sizing {
            self.viewport[1] = height;
            self.art = Artwork::fit(self.viewport, size, fit, position);
        }
    }

    pub(super) fn content(self, job: Resources<'_>) -> SourceResult<Content> {
        let [w, h] = self.viewport;
        let Artwork {
            x,
            y,
            width,
            height,
            clip,
        } = self.art;
        if w <= 0. || h <= 0. || width <= 0. || height <= 0. {
            typst::diag::bail!(Span::detached(), "Invalid image dimensions");
        }
        let decorative = self.alt.as_deref() == Some("");
        let image = asset(job, &self.path)?
            .with_alt(self.alt.map(Into::into))
            .with_fit(if self.contain {
                ImageFit::Contain
            } else {
                ImageFit::Stretch
            });
        let mut body = sized(image, Size::new(Abs::pt(width), Abs::pt(height)));
        if decorative {
            body = body.artifact(ArtifactKind::Other);
        }
        if width == w && height == h && x == 0. && y == 0. {
            return Ok(body);
        }
        let placed = PlaceElem::new(body)
            .with_alignment(Custom(Alignment::Both(HAlignment::Left, VAlignment::Top)))
            .with_dx(Abs::pt(x).into())
            .with_dy(Abs::pt(y).into());
        Ok(BlockElem::new()
            .with_width(Custom(Abs::pt(w).into()))
            .with_height(Sizing::Rel(Abs::pt(h).into()))
            .with_clip(clip)
            .with_body(Some(BlockBody::Content(placed.pack())))
            .pack())
    }
}

#[derive(Clone, Copy, Debug, Hash, Deserialize)]
#[serde(from = "[f64; 2]")]
struct Length(Rel<Abs>);

impl From<[f64; 2]> for Length {
    fn from([points, ratio]: [f64; 2]) -> Self {
        Self(Rel::new(Ratio::new(ratio), Abs::pt(points)))
    }
}

#[derive(Clone, Copy, Debug, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
enum BackgroundSize {
    Cover,
    Contain,
    #[serde(untagged)]
    Explicit([Option<Length>; 2]),
}

impl BackgroundSize {
    fn resolve(self, area: Size, image: &typst::visualize::Image) -> Size {
        let ratio = image.width() / image.height();
        let width = match self {
            Self::Cover => area.x.max(area.y * ratio),
            Self::Contain => area.x.min(area.y * ratio),
            Self::Explicit([w, h]) => {
                let w = w.map(|v| v.0.relative_to(area.x));
                let h = h.map(|v| v.0.relative_to(area.y));
                let width = w.unwrap_or_else(|| h.map_or(Abs::pt(image.width()), |h| h * ratio));
                return Size::new(width, h.unwrap_or(width / ratio));
            }
        };
        Size::new(width, width / ratio)
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Background {
    path: String,
    size: BackgroundSize,
    position: [Length; 2],
    repeat: [bool; 2],
    borders: [f64; 4],
    radii: Option<[f64; 4]>,
}

/// Layout parameters captured by the native background block.
#[typst::foundations::elem(Construct)]
struct BackgroundElem {
    #[required]
    #[internal]
    image: Packed<ImageElem>,
    #[required]
    #[internal]
    size: BackgroundSize,
    #[required]
    #[internal]
    position: Axes<Rel<Abs>>,
    #[required]
    #[internal]
    repeat: Axes<bool>,
    #[required]
    #[internal]
    borders: Sides<Abs>,
}

impl Construct for BackgroundElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal background element");
    }
}

fn tile(
    engine: &mut Engine,
    image: ImageElem,
    size: Size,
    spacing: Size,
    offset: Size,
) -> SourceResult<Paint> {
    Tiling::construct(
        engine,
        Span::detached(),
        Spanned::detached(Custom(size.map(Into::into))),
        Spanned::detached(spacing.map(Into::into)),
        Spanned::detached(offset.map(Into::into)),
        Spanned::detached(Default::default()),
        Custom(RelativeTo::Self_),
        sized(image, size),
    )
    .map(Paint::Tiling)
}

// Uniform cells share one clipped image per column. The caller adds a fresh
// artifact tag for each use, outside the clip.
pub(super) fn cell_cover(image: &typst::visualize::Image, area: Size) -> Frame {
    let mut frame = Frame::soft(area);
    let size = BackgroundSize::Cover.resolve(area, image);
    if size.all(|v| v.is_finite() && *v > Abs::zero()) {
        let offset = (area - size) / 2.;
        frame.push(
            Point::new(offset.x, offset.y),
            FrameItem::Image(image.clone(), size, Span::detached()),
        );
        frame.clip(Curve::rect(area));
    }
    frame
}

impl Background {
    pub(super) fn is_cell_cover(&self) -> bool {
        matches!(self.size, BackgroundSize::Cover)
            && self.repeat == [false, false]
            && self
                .position
                .iter()
                .all(|v| v.0 == Rel::new(Ratio::new(0.5), Abs::zero()))
            && self.borders == [0.; 4]
            && self.radii.is_none()
    }

    pub(super) fn image(&self, job: Resources<'_>) -> SourceResult<ImageElem> {
        Ok(asset(job, &self.path)?
            .with_alt(Some("".into()))
            .with_fit(ImageFit::Stretch))
    }

    // A fixed tile at the cell origin is independent of the final row height.
    // Typst can paint it as the cell fill instead of laying out a second block.
    pub(super) fn cell_tile(&self, engine: &mut Engine) -> SourceResult<Option<Paint>> {
        let BackgroundSize::Explicit([Some(w), Some(h)]) = self.size else {
            return Ok(None);
        };
        let size = Size::new(w.0.abs, h.0.abs);
        if self.repeat != [true, true]
            || self.position.iter().any(|v| !v.0.is_zero())
            || !w.0.rel.is_zero()
            || !h.0.rel.is_zero()
            || size.any(|v| *v <= Abs::zero())
        {
            return Ok(None);
        }
        let image = self.image(engine.world)?;
        tile(engine, image, size, Size::zero(), Size::zero()).map(Some)
    }

    pub(super) fn content(self, job: Resources<'_>) -> SourceResult<Content> {
        let image = self.image(job)?;
        Ok(self.layer(image))
    }

    pub(super) fn layer(self, image: ImageElem) -> Content {
        let [left, top, right, bottom] = self.borders.map(Abs::pt);
        let [x, y] = self.position;
        let [rx, ry] = self.repeat;
        let paint = BackgroundElem::new(
            Packed::new(image),
            self.size,
            Axes::new(x.0, y.0),
            Axes::new(rx, ry),
            Sides::new(left, top, right, bottom),
        );
        let block =
            BlockElem::single_layouter(Packed::new(paint), |paint, engine, _, styles, region| {
                let area = region.size - paint.borders.sum_by_axis();
                if area.any(|v| !v.is_finite() || *v <= Abs::zero()) {
                    return Ok(Frame::soft(Size::zero()));
                }
                let mut frame = Frame::soft(region.size);
                let image = paint.image.decode(engine, styles)?;
                let size = paint.size.resolve(area, &image);
                if size.any(|v| !v.is_finite() || *v <= Abs::zero()) {
                    return Ok(frame);
                }
                let offset = Size::new(paint.borders.left, paint.borders.top)
                    + paint.position.relative_to(area - size);
                let span = Span::detached();
                if offset.any(|v| !v.is_finite()) {
                    typst::diag::bail!(span, "Background placement must be finite");
                }
                if paint.repeat.x || paint.repeat.y {
                    // A gap beyond the entire painted extent suppresses repeats on one axis.
                    let spacing = paint
                        .repeat
                        .select(Size::zero(), region.size + offset.map(Abs::abs));
                    let paint = tile(engine, (*paint.image).clone(), size, spacing, offset)?;
                    let shape = Geometry::Rect(region.size).filled(paint);
                    frame.push(Point::zero(), FrameItem::Shape(shape, span));
                } else {
                    frame.push(
                        Point::new(offset.x, offset.y),
                        FrameItem::Image(image, size, span),
                    );
                }
                Ok(frame)
            });
        let [tl, tr, br, bl] = self.radii.unwrap_or_default();
        block
            .with_clip(true)
            .with_radius(Corners::new(tl, tr, br, bl).map(|v| Some(Abs::pt(v).into())))
            .pack()
            .artifact(ArtifactKind::Background)
    }
}
