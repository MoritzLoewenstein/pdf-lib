//! Resolve links and fixed-advance page fields after pagination. Never mutate
//! shared layout frames: a repeated footer can have a different value per page.
use super::*;
use typst::introspection::Tag;
use typst::layout::{Frame, FrameItem};
use typst::model::{Document as _, LinkMarker};
use typst::text::TextItem;

pub(super) fn location(id: &str) -> Location {
    Location::new(typst_utils::hash128(&("pdf-lib-target", id)))
}

pub(super) fn anchor(body: Content, id: &str) -> Content {
    body.labelled(target(id)).located(location(id))
}

pub(super) fn link(href: String, body: Content, lang: Option<&str>) -> SourceResult<Content> {
    let Some(id) = href.strip_prefix('#') else {
        let dest = Destination::Url(Url::new(href).at(Span::detached())?);
        return Ok(LinkElem::new(dest.into(), body).pack());
    };
    // LinkElem resolves the label and generates a localized page description
    // during layout. Keep the language on the marker until both are known.
    Ok(body
        .linked(Destination::Location(location(id)), lang.map(Into::into))
        .styled(TextElem::hyphenate.set(Custom(false))))
}

pub(super) fn finish(
    doc: &PagedDocument,
    job: &Job,
    pass: &mut Sink,
    styles: StyleChain,
    stable: bool,
) -> SourceResult<Option<PagedDocument>> {
    let intro = doc.introspector();
    if stable && intro.frame_link_targets().is_empty() {
        return Ok(Some(doc.clone()));
    }
    let traced = Traced::default();
    let mut engine = Engine {
        world: (job as &dyn World).track(),
        library: &LIBRARY,
        introspector: Protected::new((intro.as_ref() as &dyn Introspector).track()),
        traced: traced.track(),
        sink: pass.track_mut(),
        route: Route::default(),
    };
    let mut language = Styles::new();
    if let Custom(locale) = doc.info().locale {
        language.set(TextElem::lang, locale.lang);
        language.set(TextElem::region, locale.region);
    }
    let mut state = Finalize {
        doc,
        engine: &mut engine,
        styles: styles.chain(&language),
        fields: 0,
        retry: false,
    };
    let mut pages = typst::ecow::EcoVec::new();
    for (i, page) in doc.pages().iter().enumerate() {
        let mut page = page.clone();
        if let Some(frame) = state.frame(&page.frame, i + 1)? {
            page.frame = frame;
        }
        if state.retry {
            return Ok(None);
        }
        pages.push(page);
    }
    if !stable && state.fields == 0 {
        return Ok(None);
    }
    Ok(Some(PagedDocument::new(
        pages,
        doc.info().clone(),
        doc.options().clone(),
    )))
}

struct Finalize<'a, 'b> {
    doc: &'a PagedDocument,
    engine: &'a mut Engine<'b>,
    styles: StyleChain<'a>,
    fields: usize,
    retry: bool,
}

impl Finalize<'_, '_> {
    fn frame(&mut self, frame: &Frame, page: usize) -> SourceResult<Option<Frame>> {
        let mut output = None;
        let mut pending = None;
        for (index, (pos, item)) in frame.items().enumerate() {
            let replacement = match item {
                FrameItem::Group(group) => self.frame(&group.frame, page)?.map(|frame| {
                    FrameItem::Group(typst::layout::GroupItem {
                        frame,
                        ..group.clone()
                    })
                }),
                FrameItem::Tag(Tag::Start(elem, flags)) => {
                    if let Some(marker) = elem.to_packed::<MetadataElem>()
                        && let Value::Array(values) = &marker.value
                        && let [field, Value::Int(digits)] = values.as_slice()
                    {
                        self.fields += 1;
                        let total = self.doc.pages().len();
                        let number = match field {
                            Value::Bool(true) => total,
                            Value::Label(label) => {
                                let intro = self.doc.introspector();
                                let dest = intro.query_label(*label).at(Span::detached())?;
                                let Some(page) = dest.location().and_then(|loc| intro.page(loc))
                                else {
                                    self.retry = true;
                                    return Ok(None);
                                };
                                page.get()
                            }
                            _ => page,
                        };
                        let width = if *digits == 0 {
                            total.ilog10() as usize + 1
                        } else {
                            *digits as usize
                        };
                        let initial = format!("{:0digits$}", 1, digits = *digits as usize);
                        if pending
                            .replace((initial, format!("{number:0width$}")))
                            .is_some()
                        {
                            self.retry = true;
                        }
                        None
                    } else if let Some(link) = elem.to_packed::<LinkMarker>()
                        && let Destination::Location(loc) = link.dest
                    {
                        let intro = self.doc.introspector();
                        let Some(label) = intro.elements().get_by_loc(&loc).and_then(|e| e.label())
                        else {
                            typst::diag::bail!(elem.span(), "missing link target");
                        };
                        intro.query_label(label).at(elem.span())?;
                        let mut local = Styles::new();
                        if let Some(lang) = &link.alt {
                            text::language(&mut local, lang)?;
                        }
                        let alt = link.dest.alt_text(
                            self.engine,
                            self.styles.chain(&local),
                            elem.span(),
                        )?;
                        let mut elem = elem.clone();
                        elem.to_packed_mut::<LinkMarker>().unwrap().alt = Some(alt);
                        Some(FrameItem::Tag(Tag::Start(elem, *flags)))
                    } else {
                        None
                    }
                }
                FrameItem::Text(run) if pending.is_some() => {
                    let (initial, number) = pending.take().unwrap();
                    if run.text != initial {
                        self.retry = true;
                        return Ok(None);
                    }
                    if run.text == number {
                        None
                    } else if let Some(updated) = replace_digits(run, &number) {
                        Some(FrameItem::Text(updated))
                    } else {
                        self.retry = true;
                        return Ok(None);
                    }
                }
                _ => None,
            };
            if replacement.is_some() && output.is_none() {
                let mut copy = frame.clone();
                copy.clear();
                copy.push_multiple(frame.items().take(index).cloned());
                output = Some(copy);
            }
            if let Some(copy) = &mut output {
                copy.push(*pos, replacement.unwrap_or_else(|| item.clone()));
            }
        }
        self.retry |= pending.is_some();
        Ok(output)
    }
}

// Re-shape isolated digits in the actual face, retaining tracking and source
// spans. Changed advances or clusters require contextual layout as before.
fn replace_digits(run: &TextItem, number: &str) -> Option<TextItem> {
    if run.text.len() != number.len() {
        return None;
    }
    let shape = |value: &str| {
        text::latin::glyphs(&run.font, value)
            .or_else(|| text::glyphs(&run.font, value, &shape_latin(&run.font, value)?))
    };
    let before = shape(&run.text)?;
    let after = shape(number)?;
    if before.len() != run.glyphs.len() || before.len() != after.len() {
        return None;
    }
    let mut updated = run.clone();
    for ((glyph, old), new) in updated.glyphs.iter_mut().zip(before).zip(after) {
        if glyph.id != old.id
            || glyph.range != old.range
            || old.range != new.range
            || old.x_advance != new.x_advance
            || old.x_offset != new.x_offset
        {
            return None;
        }
        glyph.id = new.id;
    }
    updated.text = number.into();
    Some(updated)
}
