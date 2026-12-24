use super::*;
use typst::foundations::{Args, Construct, Derived, PathOrStr};
use typst::layout::{
    Alignment, Corners, Frame, FrameItem, HAlignment, PlaceElem, Ratio, Rel, Size, Sizing,
    VAlignment,
};
use typst::loading::{DataSource, LoadSource, Loaded};
use typst::model::ArtifactKind;
use typst::syntax::Spanned;
use typst::visualize::{Geometry, ImageElem, ImageFit, Paint, RelativeTo, Tiling};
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

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Image {
    path: String,
    alt: Option<String>,
    contain: bool,
    viewport: [f64; 2],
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

impl Background {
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
        let image = asset(engine.world, &self.path)?
            .with_alt(Some("".into()))
            .with_fit(ImageFit::Stretch);
        tile(engine, image, size, Size::zero(), Size::zero()).map(Some)
    }

    pub(super) fn content(self, job: Resources<'_>) -> SourceResult<Content> {
        let image = asset(job, &self.path)?
            .with_alt(Some("".into()))
            .with_fit(ImageFit::Stretch);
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
        Ok(block
            .with_clip(true)
            .with_radius(Corners::new(tl, tr, br, bl).map(|v| Some(Abs::pt(v).into())))
            .pack()
            .artifact(ArtifactKind::Background))
    }
}
