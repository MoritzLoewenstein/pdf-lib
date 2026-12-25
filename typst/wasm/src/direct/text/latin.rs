//! Each generated table is specific to one font file, axis setting and
//! alphabet. All other faces and runs still go through Rustybuzz.
use super::*;
use std::hash::{DefaultHasher, Hasher};
use typst::text::{FontInstance, Glyph};

include!(concat!(env!("OUT_DIR"), "/latin.rs"));

struct Table {
    len: usize,
    hash: u64,
    coord: i16,
    ids: [u16; N],
    widths: [i16; N],
    advances: [i16; N * N],
}

#[comemo::memoize]
fn table(font: &FontInstance) -> Option<&'static Table> {
    let bytes = font.font().data();
    let [coord] = font.ttf().variation_coordinates() else {
        return None;
    };
    if font.font().index() != 0 || !TABLES.iter().any(|t| t.len == bytes.len()) {
        return None;
    }
    let mut hash = DefaultHasher::new();
    hash.write(bytes);
    TABLES
        .iter()
        .find(|t| t.len == bytes.len() && t.coord == coord.get() && t.hash == hash.finish())
}

// Longest match first, as in the bundled face's liga lookup. The final
// four entries in the build-time alphabet are …, ff, ft and fft.
fn token(bytes: &[u8]) -> Option<(usize, usize)> {
    match bytes {
        [b'f', b'f', b't', ..] => Some((N - 1, 3)),
        [b'f', b't', ..] => Some((N - 2, 2)),
        [b'f', b'f', ..] => Some((N - 3, 2)),
        [0xe2, 0x80, 0xa6] => Some((N - 4, 3)),
        [c, ..] => {
            let i = *INDEX.get(*c as usize)?;
            (i != u8::MAX).then_some((i as usize, 1))
        }
        [] => None,
    }
}

fn walk(
    font: &FontInstance,
    text: &str,
    mut emit: impl FnMut(usize, usize, u16, i16),
) -> Option<()> {
    if text.len() > u16::MAX as usize {
        return None;
    }
    let t = table(font)?;
    let bytes = text.as_bytes();
    let (mut idx, mut len) = token(bytes)?;
    let mut start = 0;
    while start + len < bytes.len() {
        let next = token(&bytes[start + len..])?;
        emit(start, start + len, t.ids[idx], t.advances[idx * N + next.0]);
        start += len;
        (idx, len) = next;
    }
    emit(start, bytes.len(), t.ids[idx], t.widths[idx]);
    Some(())
}

pub(super) fn width(font: &FontInstance, value: &str, size: Abs) -> Option<Abs> {
    let mut width = Abs::zero();
    walk(font, value, |_, _, _, advance| {
        width += font.to_em(advance as i32).at(size)
    })?;
    Some(width)
}

// Scan only to the first overflow, without allocating glyphs for the hidden
// tail. Recheck the final cluster if the cut would bisect a ligature.
pub(in crate::direct) fn single_line(
    font: &FontInstance,
    text: &str,
    size: Abs,
    cap: Abs,
    suffix: &str,
) -> Option<String> {
    let t = table(font)?;
    let bytes = text.as_bytes();
    let mut used = Abs::zero();
    let mut end = 0;
    let mut start = 0;
    let ellipsis = N - 4;
    while start < bytes.len() {
        let (idx, len) = token(&bytes[start..])?;
        let next = start + len;
        let last = if suffix.is_empty() {
            t.widths[idx]
        } else {
            t.advances[idx * N + ellipsis] + t.widths[ellipsis]
        };
        if bytes[start] != b' ' && used + font.to_em(last as i32).at(size) <= cap {
            end = next;
        }
        let advance = if next == bytes.len() {
            t.widths[idx]
        } else {
            t.advances[idx * N + token(&bytes[next..])?.0]
        };
        used += font.to_em(advance as i32).at(size);
        if used > cap {
            if end == 0 {
                return None;
            }
            let tail = text[end..].trim_start();
            if tail.starts_with("ff") || tail.starts_with("ft") {
                return None;
            }
            return Some(format!("{}{suffix}", &text[..end]));
        }
        start = next;
    }
    Some(text.to_owned())
}

pub(in crate::direct) fn glyphs(font: &FontInstance, value: &str) -> Option<Vec<Glyph>> {
    let mut glyphs = Vec::with_capacity(value.len());
    walk(font, value, |start, end, id, advance| {
        glyphs.push(Glyph {
            id,
            x_advance: font.to_em(advance as i32),
            x_offset: Em::zero(),
            y_offset: Em::zero(),
            y_advance: Em::zero(),
            range: start as u16..end as u16,
            span: (Span::detached(), start as u16),
        })
    })?;
    Some(glyphs)
}

#[test]
fn bundled_advances_match_full_shaping() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    for source in [
        include_str!("../../../../../fonts/variable.ts"),
        include_str!("../../../../../fonts/variable-italic.ts"),
    ] {
        let bytes = STANDARD.decode(source.split('\'').nth(1).unwrap()).unwrap();
        let font = Font::new(Bytes::new(bytes), 0).unwrap();
        let size = Abs::pt(11.5);
        let regular = font
            .clone()
            .instantiate(FontVariant::default(), size, &Default::default());
        let bold = font.instantiate(
            FontVariant {
                weight: FontWeight::BOLD,
                ..Default::default()
            },
            size,
            &Default::default(),
        );
        for face in [regular, bold] {
            assert!(glyphs(&face, "café").is_none());
            let value = "AV To WA office ff ft fft fffft. A-V / W+Y Left: 0123456789!?…";
            let expected = shape_latin_run(&face, value).unwrap();
            let actual = glyphs(&face, value).unwrap();
            assert_eq!(actual.len(), expected.len());
            for (i, glyph) in actual.iter().enumerate() {
                let info = &expected.glyph_infos()[i];
                assert_eq!(glyph.id as u32, info.glyph_id);
                assert_eq!(glyph.range.start as u32, info.cluster);
                assert_eq!(
                    glyph.x_advance,
                    face.to_em(expected.glyph_positions()[i].x_advance)
                );
            }
        }
    }
}
