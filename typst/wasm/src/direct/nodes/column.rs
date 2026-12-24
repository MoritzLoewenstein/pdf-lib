//! Compose only final, unbreakable flex allocations. Keep the ordinary sequence
//! for inherited language changes and regions that do not match the allocation.
use super::*;
use grid::row::LabelFrame;
use typst::foundations::{Construct, Resolve, Synthesize};
use typst::layout::{Dir, Frame, GridCell, GridElem};

#[derive(Clone, Debug, Hash, PartialEq)]
struct Part {
    y: Abs,
    grid: Option<Content>,
    labels: Vec<LabelFrame>,
}

#[typst::foundations::elem(Construct)]
struct FlexColumnElem {
    #[required]
    #[internal]
    body: Content,
    #[required]
    #[internal]
    size: Size,
    #[required]
    #[internal]
    parts: Vec<Part>,
}

impl Construct for FlexColumnElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal flex column")
    }
}

impl Item {
    pub(in crate::direct) fn plain_box(&self) -> bool {
        self.inset.is_none()
            && self.limit.is_none()
            && self.minimum.is_none()
            && self.borders.is_none()
            && self.radii.is_none()
            && self.fill.is_none()
            && self.background.is_none()
            && self.align.is_none()
            && self.id.is_none()
            && self.href.is_none()
            && !self.sticky
            && !self.flex
    }

    pub(in crate::direct) fn flex_column(
        &mut self,
        job: Resources,
    ) -> SourceResult<Option<Content>> {
        let (Some(w), Some(h)) = (self.width, self.height) else {
            return Ok(None);
        };
        if !self.unbreakable || !self.plain_box() || self.grow.is_some() || w <= 0. || h <= 0. {
            return Ok(None);
        }
        let Body::Column(items) = &mut self.body else {
            return Ok(None);
        };
        if !items.iter().any(|item| item.grow.is_some()) {
            return Ok(None);
        }
        let mut parts = Vec::with_capacity(items.len());
        let mut y = 0.;
        for item in items.iter() {
            let Some(height) = item.height else {
                return Ok(None);
            };
            let width = item.width.unwrap_or(w);
            if !item.plain_box() || width > w || width <= 0. || height <= 0. || item.gap < 0. {
                return Ok(None);
            }
            y += item.gap;
            let (grid, labels) = match &item.body {
                Body::Label(..) => {
                    let Some(label) = item.label_frame(job, width, height) else {
                        return Ok(None);
                    };
                    (None, vec![label])
                }
                Body::Grid(row) => {
                    let Some((grid, labels)) = row.flex_row(job, width, height) else {
                        return Ok(None);
                    };
                    (Some(grid), labels)
                }
                _ => return Ok(None),
            };
            parts.push(Part {
                y: Abs::pt(y),
                grid,
                labels,
            });
            y += height;
        }
        if y > h + 1e-8 {
            return Ok(None);
        }
        let body = sequence(std::mem::take(items), job)?;
        let size = Size::new(Abs::pt(w), Abs::pt(h));
        let plan = Packed::new(FlexColumnElem::new(body, size, parts));
        Ok(Some(
            BlockElem::single_layouter(plan, |plan, engine, locator, styles, region| {
                if region.size != plan.size
                    || styles.get(TextElem::lang) != typst::text::Lang::ENGLISH
                    || styles.get(TextElem::region).is_some()
                    || styles.get(TextElem::hyphenate).unwrap_or(false)
                    || styles.get(TextElem::dir).resolve(styles) != Dir::LTR
                {
                    return typst_layout::layout_frame(engine, &plan.body, locator, styles, region);
                }
                let mut locators = locator.split();
                let mut output = Frame::hard(region.size);
                for part in &plan.parts {
                    let mut row = Frame::soft(Size::zero());
                    let mut grid = part.grid.clone();
                    let cells = if let Some(grid) = &mut grid {
                        let grid = grid.to_packed_mut::<GridElem>().unwrap();
                        grid.synthesize(engine, styles)?;
                        Some(&grid.grid.as_ref().unwrap().entries)
                    } else {
                        None
                    };
                    for (i, label) in part.labels.iter().enumerate() {
                        let mut frame = label.frame.clone();
                        tag_frame(
                            &mut frame,
                            label.paragraph.clone(),
                            engine,
                            &mut locators,
                            true,
                        );
                        if let Some(cells) = cells {
                            let mut cell = cells[i].as_cell().unwrap().body.clone();
                            cell.to_packed_mut::<GridCell>()
                                .unwrap()
                                .is_repeated
                                .set(false);
                            let mut slot = Frame::soft(frame.size());
                            slot.push_frame(Point::with_y(label.at.y), frame);
                            tag_frame(&mut slot, cell, engine, &mut locators, true);
                            row.push_frame(Point::with_x(label.at.x), slot);
                        } else {
                            row.push_frame(Point::zero(), frame);
                        }
                    }
                    if let Some(grid) = grid {
                        tag_frame(&mut row, grid, engine, &mut locators, false);
                    }
                    output.push_frame(Point::with_y(part.y), row);
                }
                Ok(output)
            })
            .with_width(Custom(Abs::pt(w).into()))
            .with_height(Abs::pt(h).into())
            .pack(),
        ))
    }
}
