use super::*;
use typst::foundations::{
    Args, Construct, NativeFunc, Recipe, Resolve, Selector, StyledElem, Transformation,
};
use typst::layout::{
    Angle, BoxElem, Fragment, Frame, FrameItem, HAlignment, HideElem, RotateElem, VAlignment,
};
use typst::text::LinebreakElem;
use typst_utils::Numeric;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Limit {
    cross: Cross,
    sideways: Option<String>,
    lines: Option<Lines>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Cross {
    Start,
    Center,
    End,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Lines {
    #[serde(skip)]
    safe_width: Option<Abs>,
    #[serde(skip)]
    plain_size: Option<Abs>,
    #[serde(default)]
    cap: f64,
    advance: f64,
    available: Option<f64>,
    clamp: Option<usize>,
    nowrap: bool,
    overflow: Option<Overflow>,
}

#[derive(Deserialize, Clone, Copy, Debug, Hash)]
#[serde(rename_all = "lowercase")]
enum Overflow {
    Clip,
    Ellipsis,
}

impl Limit {
    pub(super) fn short_words(&mut self, width: f64, size: Option<Abs>) {
        if self.sideways.is_none()
            && let Some(lines) = &mut self.lines
        {
            lines.safe_width = Some(Abs::pt(width));
            if matches!(self.cross, Cross::Start) {
                lines.plain_size = size;
            }
        }
    }

    pub(super) fn tracking_only(&self) -> bool {
        self.sideways.is_none()
            && matches!(self.cross, Cross::Start)
            && self
                .lines
                .as_ref()
                .is_some_and(|l| !l.nowrap && l.clamp.is_none() && l.overflow.is_none())
    }

    pub(super) fn resolve(&mut self, width: f64, height: Option<f64>, page_height: f64) {
        if let Some(lines) = &mut self.lines {
            lines.cap = if self.sideways.is_some() {
                height.unwrap_or(page_height)
            } else {
                width
            };
            if self.sideways.is_none() && (lines.clamp.is_some() || lines.overflow.is_some()) {
                lines.available = height;
            }
        }
    }

    pub(super) fn content(self, mut body: Content, simple_label: bool) -> SourceResult<Content> {
        let span = Span::detached();
        let unwrapped = simple_label && self.lines.is_none();
        if let Some(lines) = self.lines {
            if lines.advance <= 0. || lines.clamp == Some(0) {
                typst::diag::bail!(span, "Invalid text limits");
            }
            let config = LimitElem::new(
                Abs::pt(lines.cap),
                Abs::pt(lines.advance),
                lines.available.map(Abs::pt),
                lines.clamp,
                lines.nowrap,
                lines.overflow,
                lines.safe_width,
                lines.plain_size,
                String::new(),
            );
            // A show rule reaches the actual paragraph inside heading and custom-font
            // wrappers, after the font edges and paragraph leading are resolved.
            let mut args = Args::new(span, [Value::Content(config.pack())]);
            body = body.styled(Recipe::new(
                Some(Selector::Elem(ParElem::ELEM, None)),
                Transformation::Func(limit_paragraph::func().with(&mut args)),
                span,
            ));
        }
        let alignment = if let Some(align) = self.sideways {
            let (reading, vertical) = match align.as_str() {
                "right" => (HAlignment::Right, VAlignment::Top),
                "center" => (HAlignment::Center, VAlignment::Horizon),
                "left" | "justify" => (HAlignment::Left, VAlignment::Bottom),
                _ => typst::diag::bail!(span, "Invalid sideways alignment"),
            };
            let horizontal = match self.cross {
                Cross::Start => HAlignment::Left,
                Cross::Center => HAlignment::Center,
                Cross::End => HAlignment::Right,
            };
            let inner =
                AlignElem::new(body).with_alignment(Alignment::Both(reading, VAlignment::Top));
            let rotate = RotateElem::new(inner.pack())
                .with_angle(Angle::deg(-90.))
                .with_reflow(true);
            body = if unwrapped {
                BlockElem::single_layouter(
                    Packed::new(rotate),
                    |rotate, engine, locator, styles, region| {
                        // A fitting quarter-turn needs no second layout at the
                        // measured size. Keep Typst's reflow for wrapped lines.
                        if text::plain::english_ltr(styles)
                            && let Some(inner) = rotate.body.to_packed::<AlignElem>()
                            && let Some((par, mut frame)) =
                                text::plain::unwrapped(engine.world, &inner.body, None)
                            && region.size.y.fits(frame.width())
                            && region.size.x.fits(frame.height())
                        {
                            tag_frame(&mut frame, par, engine, &mut locator.split(), true);
                            let size = Size::new(frame.height(), frame.width());
                            frame.transform(typst::layout::Transform::rotate(Angle::deg(-90.)));
                            frame.translate_visual(Point::with_y(size.y));
                            frame.set_size(size);
                            frame.clear_baseline();
                            return Ok(frame);
                        }
                        typst_layout::layout_frame(
                            engine,
                            rotate.pack_ref(),
                            locator,
                            styles,
                            region,
                        )
                    },
                )
                .pack()
            } else {
                rotate.pack()
            };
            Alignment::Both(horizontal, vertical)
        } else {
            match self.cross {
                Cross::Start => return Ok(body),
                Cross::Center => Alignment::HORIZON,
                Cross::End => Alignment::BOTTOM,
            }
        };
        Ok(AlignElem::new(body).with_alignment(alignment).pack())
    }
}

/// Plain text and its constraints captured by the native paragraph layouter.
#[typst::foundations::elem(Construct)]
struct LimitElem {
    #[required]
    #[internal]
    cap: Abs,
    #[required]
    #[internal]
    advance: Abs,
    #[required]
    #[internal]
    available: Option<Abs>,
    #[required]
    #[internal]
    clamp: Option<usize>,
    #[required]
    #[internal]
    nowrap: bool,
    #[required]
    #[internal]
    overflow: Option<Overflow>,
    #[required]
    #[internal]
    safe_width: Option<Abs>,
    #[required]
    #[internal]
    plain_size: Option<Abs>,
    #[required]
    #[internal]
    text: String,
}

impl Construct for LimitElem {
    fn construct(_: &mut Engine, args: &mut Args) -> SourceResult<Content> {
        typst::diag::bail!(args.span, "Internal paragraph limit");
    }
}

#[typst::foundations::func]
fn limit_paragraph(config: Content, paragraph: Content) -> SourceResult<Content> {
    let Some(par) = paragraph.to_packed::<ParElem>() else {
        return Ok(paragraph);
    };
    // Only the explicit single styled run from direct::text. Measurement and
    // final layout create implicit paragraphs and must not reapply the rule.
    let (anchor, body) = if let Some(seq) = par.body.to_packed::<SequenceElem>()
        && let [mark, run] = seq.children.as_slice()
        && mark.is::<MetadataElem>()
    {
        (Some(mark), run)
    } else {
        (None, &par.body)
    };
    let Some(run) = body.to_packed::<StyledElem>() else {
        return Ok(paragraph);
    };
    let Some(mut data) = config.to_packed::<LimitElem>().cloned() else {
        typst::diag::bail!(Span::detached(), "Invalid text limit");
    };
    run.child.sequence_recursive_for_each(&mut |part| {
        if let Some(text) = part.to_packed::<TextElem>() {
            data.text.push_str(&text.text);
        } else if part.is::<LinebreakElem>() {
            data.text.push('\n');
        }
    });
    let block = BlockElem::multi_layouter(data, |data, engine, locator, styles, regions| {
        let width = regions.size.x.min(data.cap);
        let mut probe = Probe {
            engine,
            styles,
            width,
            first: Abs::zero(),
            advance: data.advance,
            fitted: None,
        };
        if data.available.is_some() || data.clamp.is_some_and(|n| n > 1 && !data.nowrap) {
            probe.first = if data.plain_size.is_some() {
                data.advance
            } else {
                probe.measure("H", Abs::inf())?.y
            };
        }
        let body = probe.render(data)?;
        // A plain, left-aligned paragraph has the same glyph positions in its
        // natural and expanded regions. Never copy measurement locations or
        // bypass Typst's pagination when the paragraph needs another region.
        if let Some(mut frame) = probe.fitted
            && !data.text.contains('\n')
            && !frame.is_empty()
            && frame.height() <= regions.size.y
            && frame.width() <= regions.size.x
            && (!regions.expand.y || data.plain_size.is_some() && regions.size.y.is_finite())
            && !styles.get(ParElem::justify)
            && styles.get(AlignElem::alignment).x() == Some(HAlignment::Left)
            && frame
                .items()
                .all(|(_, item)| matches!(item, FrameItem::Text(_)))
        {
            if regions.expand.x {
                frame.size_mut().x = regions.size.x;
            }
            if regions.expand.y {
                frame.size_mut().y = regions.size.y;
            }
            return Ok(Fragment::frame(frame));
        }
        typst_layout::layout_fragment(engine, &body, locator, styles, regions)
    });
    let body = block.pack().styled_with_map(run.styles.clone());
    Ok(if let Some(mark) = anchor {
        mark.clone() + body
    } else {
        body
    })
}

struct Probe<'a, 'b, 'c> {
    engine: &'a mut Engine<'b>,
    styles: StyleChain<'c>,
    width: Abs,
    first: Abs,
    advance: Abs,
    fitted: Option<Frame>,
}

impl Probe<'_, '_, '_> {
    fn frame(&mut self, s: &str, width: Abs) -> SourceResult<Frame> {
        let link = LocatorLink::measure(Location::new(1), Span::detached());
        let region = Region::new(Size::new(width, Abs::inf()), Axes::splat(false));
        let text = TextElem::packed(s);
        typst_layout::layout_frame(
            self.engine,
            &text,
            Locator::link(&link),
            self.styles,
            region,
        )
    }

    fn measure(&mut self, s: &str, width: Abs) -> SourceResult<Size> {
        Ok(self.frame(s, width)?.size())
    }

    fn single(&mut self, s: &str) -> SourceResult<bool> {
        Ok(self.measure(s, Abs::inf())?.x <= self.width + Abs::pt(0.001))
    }

    fn overwide(&mut self, s: &str) -> SourceResult<bool> {
        // Typst caps a measured width at the region. Probe just beyond its edge.
        let styles = ParElem::justify.set(false).wrap();
        let mut probe = Probe {
            engine: self.engine,
            styles: self.styles.chain(&styles),
            fitted: None,
            ..*self
        };
        Ok(probe.measure(s, self.width + Abs::pt(0.01))?.x > self.width + Abs::pt(0.005))
    }

    fn fits(&mut self, s: &str, count: usize) -> SourceResult<bool> {
        let frame = self.frame(s, if count == 1 { Abs::inf() } else { self.width })?;
        let fits = self.size_fits(s, count, frame.size())?;
        if fits {
            self.fitted = Some(frame);
        }
        Ok(fits)
    }

    fn size_fits(&mut self, s: &str, count: usize, size: Size) -> SourceResult<bool> {
        if count == 1 {
            return Ok(size.x <= self.width + Abs::pt(0.001));
        }
        Ok(
            size.y <= self.first + self.advance * (count - 1) as f64 + Abs::pt(0.01)
                && (size.x < self.width || !self.overwide(s)?),
        )
    }

    // Reuse the shaped advances on the last visible line. This is only a
    // search hint: the suffix can change kerning, ligatures or wrapping.
    fn visible_end(
        &mut self,
        s: &str,
        count: usize,
        suffix: &str,
        frame: &Frame,
    ) -> SourceResult<usize> {
        let budget = if suffix.is_empty() {
            self.width
        } else {
            self.width - self.measure(suffix, Abs::inf())?.x
        };
        let mut used = Abs::zero();
        let mut baseline = None;
        let mut line = 0;
        let mut end = 0;
        for (pos, item) in frame.items() {
            let FrameItem::Text(run) = item else { continue };
            if baseline != Some(pos.y) {
                baseline = Some(pos.y);
                line += 1;
            }
            if line > count {
                break;
            }
            let Some(start) = s[end..].find(run.text.as_str()) else {
                return Ok(0);
            };
            end += start;
            if line == count {
                for glyph in &run.glyphs {
                    used += glyph.x_advance.at(run.size);
                    if used > budget + Abs::pt(0.001) {
                        return Ok(end + glyph.range().start);
                    }
                }
            }
            end += run.text.len();
        }
        Ok(end)
    }

    fn shorten(
        &mut self,
        s: &str,
        force: bool,
        count: usize,
        marker: Option<&str>,
        measured: Option<&Frame>,
    ) -> SourceResult<String> {
        let measured_here;
        let frame = if let Some(frame) = measured {
            frame
        } else {
            measured_here = self.frame(s, if count == 1 { Abs::inf() } else { self.width })?;
            &measured_here
        };
        if (!force || marker.is_none()) && self.size_fits(s, count, frame.size())? {
            self.fitted = Some(frame.clone());
            return Ok(s.into());
        }
        let Some(suffix) = marker else {
            return overflow();
        };
        let mut boundaries: Vec<_> = s.grapheme_indices(true).map(|(i, _)| i).collect();
        boundaries.push(s.len());
        let prefix = |n: usize| format!("{}{suffix}", s[..boundaries[n]].trim_end());
        let mut low = 0;
        let mut high = boundaries.len() - 1;
        if let Ok(end) = boundaries.binary_search(&self.visible_end(s, count, suffix, frame)?)
            && end > 0
        {
            let mut next = end;
            let mut step = 1;
            while low < high {
                if self.fits(&prefix(next), count)? {
                    low = next;
                    if high < boundaries.len() - 1 {
                        break;
                    }
                    next = (end + step).min(high);
                } else {
                    high = next - 1;
                    if low > 0 || step >= end {
                        break;
                    }
                    next = end - step;
                }
                step *= 2;
            }
        }
        while low < high {
            let mid = low + (high - low).div_ceil(2);
            if self.fits(&prefix(mid), count)? {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        if low != 0 {
            return Ok(prefix(low));
        }
        let last = if self.single(suffix)? { suffix } else { "" };
        if count > 1 && !suffix.is_empty() {
            let earlier = self.shorten(s, true, count - 1, Some(""), None)?;
            self.fitted = None;
            return Ok(format!("{earlier}\n{last}"));
        }
        Ok(last.into())
    }

    fn wrap(
        &mut self,
        s: &str,
        limit: Option<usize>,
        marker: Option<&str>,
    ) -> SourceResult<String> {
        if !self.overwide(s)? {
            return Ok(s.into());
        }
        let mut output = String::new();
        for (i, word) in s.split(' ').enumerate() {
            if i != 0 {
                output.push(' ');
            }
            if word.is_empty() || self.single(word)? {
                output.push_str(word);
                continue;
            }
            // Keep each fragment in a single shaped run to preserve tracking and kerning.
            let mut parts = Vec::new();
            let mut start = 0;
            for (index, cluster) in word.grapheme_indices(true) {
                let end = index + cluster.len();
                if !self.single(&word[start..end])? {
                    if start < index {
                        parts.push(&word[start..index]);
                    }
                    if limit.is_some_and(|n| parts.len() >= n) {
                        parts.push(cluster);
                        start = word.len();
                        break;
                    }
                    start = index;
                    if !self.single(cluster)? {
                        let Some(marker) = marker else {
                            return overflow();
                        };
                        parts.push(if self.single(marker)? { marker } else { "" });
                        start = end;
                    }
                }
            }
            if start < word.len() {
                parts.push(&word[start..]);
            }
            output.push_str(&parts.join("\n"));
        }
        Ok(output)
    }

    // Each break is at a single space. Shape the visible lines independently
    // so the final glyphs include kerning and ligatures next to the marker.
    fn latin_frame(&self, size: Abs, prefix: &str, starts: &[usize]) -> Option<Frame> {
        if self.styles.get(TextElem::region).is_some()
            || self.styles.get(TextElem::dir).resolve(self.styles) != typst::layout::Dir::LTR
            || size <= Abs::zero()
        {
            return None;
        }
        let factor = (self.advance / size).to_bits();
        let mut output = Frame::soft(Size::zero());
        for (i, &start) in starts.iter().enumerate() {
            let end = starts.get(i + 1).map_or(prefix.len(), |n| n - 1);
            let line = text::line_frame(
                self.engine.world,
                &prefix[start..end],
                size,
                factor,
                false,
                self.styles.get_ref(TextElem::fill).clone(),
            )?;
            if !self.width.fits(line.width()) {
                return None;
            }
            if i == 0 {
                output.set_baseline(line.baseline());
            }
            let y = output.height();
            output.size_mut().x = output.width().max(line.width());
            output.size_mut().y += line.height();
            output.push_frame(Point::with_y(y), line);
        }
        Some(output)
    }

    // Predict greedy breaks from the original advances. Leave hyphenation,
    // tracking, custom fonts and complex scripts to Typst.
    fn latin_prefix(&mut self, data: &LimitElem, count: usize, suffix: &str) -> Option<String> {
        let size = data.plain_size?;
        let s = data.text.as_str();
        if self.width < data.safe_width?
            || self.styles.get(TextElem::hyphenate).unwrap_or(false)
            || self.styles.get(TextElem::lang) != typst::text::Lang::ENGLISH
            || s.contains("  ")
            || s.ends_with(' ')
            || !text::plain::eligible(s)
        {
            return None;
        }
        let font = text::label_font(self.engine.world, size, false)?;
        if count == 1
            && let Some(prefix) =
                text::latin::single_line(&font, s, size, self.width + Abs::pt(0.001), suffix)
        {
            self.fitted = self.latin_frame(size, &prefix, &[0]);
            return Some(prefix);
        }
        let glyphs = text::plain::advances(&font, s)?;
        let mut starts = vec![0];
        let mut start = 0;
        let mut used = Abs::zero();
        let mut word = (0, Abs::zero());
        let mut last = 0;
        let budget = if suffix.is_empty() {
            self.width
        } else {
            self.width - text::label_width(self.engine.world, suffix, size, false)?
        };
        for glyph in &glyphs {
            let i = glyph.range.start as usize;
            used += glyph.x_advance.at(size);
            if starts.len() == count && used > budget && last == 0 {
                last = i;
            }
            if s.as_bytes()[i] == b' ' {
                word = (i + 1, used);
            } else if !self.width.fits(used) {
                if starts.len() == count {
                    // Ligatures and kerning can move the boundary. Only accept
                    // a proven fit with a non-fitting immediate successor.
                    let end = s[..last].trim_end().len();
                    if end <= start || (count > 1 && !s[start..end].contains(' ')) {
                        return None;
                    }
                    let next = end + (s.as_bytes()[end] == b' ') as usize + 1;
                    let successor = format!("{}{suffix}", s.get(start..next)?);
                    let next_width = text::label_width(self.engine.world, &successor, size, false)?;
                    let fits = if count == 1 {
                        next_width <= self.width + Abs::pt(0.001)
                    } else {
                        self.width.fits(next_width)
                    };
                    if fits {
                        return None;
                    }
                    let prefix = format!("{}{suffix}", &s[..end]);
                    if count == 1 || text::space_breaks(&s[..end]) {
                        self.fitted = self.latin_frame(size, &prefix, &starts);
                    }
                    return Some(prefix);
                }
                if word.0 <= start {
                    return None;
                }
                start = word.0;
                used -= word.1;
                starts.push(start);
                if starts.len() == count && used > budget {
                    return None;
                }
            }
        }
        None
    }

    fn render(&mut self, data: &LimitElem) -> SourceResult<Content> {
        let mut remaining = data.clamp.unwrap_or(usize::MAX);
        if let Some(height) = data.available {
            let count = 1. + ((height - self.first + Abs::pt(0.001)) / self.advance).floor();
            if count < 1. {
                return Ok(Content::empty());
            }
            remaining = remaining.min(count as usize);
        }
        let marker = data.overflow.map(|m| match m {
            Overflow::Clip => "",
            Overflow::Ellipsis => "…",
        });
        let count = if data.nowrap { 1 } else { remaining };
        if let Some(suffix) = marker
            && count != usize::MAX
            && let Some(prefix) = self.latin_prefix(data, count, suffix)
            && (self.fitted.is_some() || self.fits(&prefix, count)?)
        {
            let text = TextElem::packed(prefix);
            return Ok(if count == 1 {
                BoxElem::new().with_body(Some(text)).pack()
            } else {
                text
            });
        }
        let mut output = vec![];
        let mut lines = data.text.split('\n').peekable();
        if data.nowrap || remaining == 1 {
            for i in 0..remaining {
                let Some(line) = lines.next() else { break };
                let force = i + 1 == remaining && lines.peek().is_some();
                let text = self.shorten(line, force, 1, marker, None)?;
                if i != 0 {
                    output.push(LinebreakElem::new().pack());
                }
                output.push(
                    BoxElem::new()
                        .with_body(Some(TextElem::packed(text)))
                        .pack(),
                );
            }
            return Ok(Content::sequence(output));
        }
        let bounded = remaining != usize::MAX;
        while let Some(line) = lines.next() {
            let wrapped = if data.safe_width.is_some_and(|w| self.width >= w) {
                line.to_owned()
            } else {
                self.wrap(line, bounded.then_some(remaining), marker)?
            };
            let mut parts = wrapped.split('\n').peekable();
            while let Some(part) = parts.next() {
                let more = parts.peek().is_some() || lines.peek().is_some();
                let measured = bounded.then(|| self.frame(part, self.width)).transpose()?;
                let used = if let Some(frame) = &measured {
                    let extra = (frame.height() - self.first) / self.advance;
                    1usize.saturating_add(extra.round() as usize)
                } else {
                    0
                };
                let shortened;
                let text = if used >= remaining {
                    shortened = self.shorten(
                        part,
                        more,
                        remaining,
                        marker,
                        measured.as_ref().filter(|_| remaining > 1),
                    )?;
                    &shortened[..]
                } else {
                    if output.is_empty() && !more {
                        self.fitted = measured;
                    }
                    part
                };
                for line in text.split('\n') {
                    if !output.is_empty() {
                        output.push(LinebreakElem::new().pack());
                    }
                    output.push(if line.is_empty() {
                        // Preserve the line's metrics even if no marker fits.
                        BoxElem::new()
                            .with_width(Abs::zero().into())
                            .with_body(Some(HideElem::new(TextElem::packed("H")).pack()))
                            .pack()
                    } else {
                        TextElem::packed(line)
                    });
                }
                if used >= remaining {
                    if output.len() != 1 {
                        self.fitted = None;
                    }
                    return Ok(Content::sequence(output));
                }
                remaining -= used;
            }
        }
        Ok(Content::sequence(output))
    }
}

fn overflow<T>() -> SourceResult<T> {
    typst::diag::bail!(
        Span::detached(),
        "horizontal-overflow: panicked with: Text does not fit within the available width."
    );
}
