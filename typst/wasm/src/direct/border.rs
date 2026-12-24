//! Paint the outer fill and individual side bands at the final fragment size.
use super::*;
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};
use typst::foundations::Construct;
use typst::layout::{Frame, FrameItem};
use typst::model::ArtifactKind;
use typst::visualize::{Curve, Geometry};

#[typst::foundations::elem(Construct)]
pub(super) struct BorderElem {
    #[required]
    #[internal]
    body: Content,
    #[required]
    #[internal]
    edges: [Option<(Abs, [u8; 4])>; 4],
    #[required]
    #[internal]
    radii: [Abs; 4],
    #[required]
    #[internal]
    fill: Option<[u8; 4]>,
}

impl Construct for BorderElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal border element");
    }
}

pub(super) fn paint(
    borders: Option<[Option<Border>; 4]>,
    radii: Option<[f64; 4]>,
    fill: Option<[u8; 4]>,
) -> Option<BorderElem> {
    let [left, top, right, bottom] = borders.unwrap_or_default();
    // Clockwise from the top, matching shared/borders.ts.
    let edges = [top, right, bottom, left];
    if let Some(radii) = radii {
        // Typst's uniform rounding already fits the full outer contour.
        if radii.iter().all(|&r| r == radii[0])
            && edges
                .iter()
                .all(|edge| edge.map(|e| e.0) == top.map(|e| e.0))
        {
            return None;
        }
    } else if borders.is_none() || fill.is_none() {
        // A combined square fill and inset stroke would leave the outer half
        // of a translucent edge without the background behind it.
        return None;
    }
    Some(BorderElem::new(
        Content::empty(),
        edges.map(|edge| edge.map(|(w, c)| (Abs::pt(w), c))),
        radii.unwrap_or_default().map(Abs::pt),
        fill,
    ))
}

fn fit(size: f64, span: f64) -> f64 {
    if span > size { size / span } else { 1. }
}

// Split the corner along the line from the outer to the inner box corner.
// Matching paints share the bisector regardless of their widths.
fn join(previous: Option<(Abs, [u8; 4])>, next: Option<(Abs, [u8; 4])>) -> f64 {
    match (previous, next) {
        (Some((a, c)), Some((b, d))) if a != b && c != d => {
            let (a, b) = (a.to_pt(), b.to_pt());
            let offset = (2. * a * b).sqrt();
            (a + offset).atan2(b + offset)
        }
        (None, Some(_)) => 0.,
        (Some(_), None) => FRAC_PI_2,
        _ => FRAC_PI_4,
    }
}

struct Corner {
    x: f64,
    y: f64,
    rx: f64,
    ry: f64,
}

impl Corner {
    fn arc(&self, path: &mut Curve, from: f64, to: f64) {
        let point = |x, y| Point::new(Abs::pt(self.x + x * self.rx), Abs::pt(self.y + y * self.ry));
        let square = self.rx == 0. && self.ry == 0.;
        let (y, x) = if square { (0., 0.) } else { from.sin_cos() };
        if path.is_empty() {
            path.move_(point(x, y));
        } else {
            path.line(point(x, y));
        }
        if from == to || square {
            return;
        }
        let k = (4. / 3.) * ((to - from) / 4.).tan();
        let (v, u) = to.sin_cos();
        path.cubic(
            point(x - k * y, y + k * x),
            point(u + k * v, v - k * u),
            point(u, v),
        );
    }
}

impl BorderElem {
    pub(super) fn behind(mut self, body: Content) -> Content {
        self.body = body;
        BlockElem::multi_layouter(
            Packed::new(self),
            |border, engine, locator, styles, regions| {
                let mut locators = locator.split();
                let mut frames = typst_layout::layout_fragment(
                    engine,
                    &border.body,
                    locators.next(&"body"),
                    styles,
                    regions,
                )?;
                for frame in frames.iter_mut() {
                    if frame.width() <= Abs::zero() || frame.height() <= Abs::zero() {
                        continue;
                    }
                    // Keep decorative shapes out of the reading order without
                    // laying out another block for every page fragment.
                    let mut paint = border.draw(frame.size());
                    let tag = Content::empty().artifact(ArtifactKind::Background);
                    tag_frame(&mut paint, tag, engine, &mut locators, false);
                    frame.prepend_frame(Point::zero(), paint);
                }
                Ok(frames)
            },
        )
        .pack()
    }

    fn draw(&self, size: Size) -> Frame {
        let (w, h) = (size.x.to_pt(), size.y.to_pt());
        let horizontal = |[a, b, c, d]: [f64; 4]| (a + b).max(c + d);
        let vertical = |[a, b, c, d]: [f64; 4]| (a + d).max(b + c);
        let radii = self.radii.map(Abs::to_pt);
        let scale = fit(w, horizontal(radii)).min(fit(h, vertical(radii)));
        let radii = radii.map(|r| r * scale);
        // Outer corners scale together; inset ellipses fit independently on each axis.
        let contour = |[t, r, b, l]: [f64; 4]| -> [Corner; 4] {
            let width = (w - l - r).max(0.);
            let height = (h - t - b).max(0.);
            let rx = std::array::from_fn(|i| (radii[i] - [l, r, r, l][i]).max(0.));
            let ry = std::array::from_fn(|i| (radii[i] - [t, t, b, b][i]).max(0.));
            let sx = fit(width, horizontal(rx));
            let sy = fit(height, vertical(ry));
            std::array::from_fn(|i| {
                let rx = rx[i] * sx;
                let ry = ry[i] * sy;
                Corner {
                    x: l + if i == 1 || i == 2 { width - rx } else { rx },
                    y: t + if i >= 2 { height - ry } else { ry },
                    rx,
                    ry,
                }
            })
        };
        let outer = contour([0.; 4]);
        let inner = contour(self.edges.map(|edge| edge.map_or(0., |e| e.0.to_pt())));
        let joins: [f64; 4] = std::array::from_fn(|i| {
            PI + i as f64 * FRAC_PI_2 + join(self.edges[(i + 3) % 4], self.edges[i])
        });
        let mut frame = Frame::soft(size);
        let mut draw = |mut path: Curve, paint| {
            path.close();
            let shape = Geometry::Curve(path).filled(color(paint));
            frame.push(Point::zero(), FrameItem::Shape(shape, Span::detached()));
        };
        let side = |path: &mut Curve, i: usize, inside: bool| {
            let next = (i + 1) % 4;
            let start = joins[i];
            let tangent = (3 + i) as f64 * FRAC_PI_2;
            let end = joins[next] + if next == 0 { TAU } else { 0. };
            if inside {
                inner[next].arc(path, end, tangent);
                inner[i].arc(path, tangent, start);
            } else {
                outer[i].arc(path, start, tangent);
                outer[next].arc(path, tangent, end);
            }
        };
        if let Some(fill) = self.fill {
            let mut path = Curve::new();
            for i in 0..4 {
                side(&mut path, i, false);
            }
            draw(path, fill);
        }
        for (i, edge) in self.edges.iter().enumerate() {
            if let Some((_, paint)) = edge {
                let mut path = Curve::new();
                side(&mut path, i, false);
                side(&mut path, i, true);
                draw(path, *paint);
            }
        }
        frame
    }
}
