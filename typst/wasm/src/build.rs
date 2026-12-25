//! Compile the bundled faces' Latin glyphs and pair advances with
//! the same shaper as the renderer. No font bytes are embedded in WASM.
use base64::{Engine, engine::general_purpose::STANDARD};
use rustybuzz::{Direction, Face, ShapePlan, UnicodeBuffer, script, ttf_parser::Tag};
use std::{
    env, fs,
    hash::{DefaultHasher, Hasher},
    path::PathBuf,
};

fn main() {
    let mut output = String::new();
    for path in ["../../fonts/variable.ts", "../../fonts/variable-italic.ts"] {
        for weight in [400, 700] {
            generate(&mut output, path, weight);
        }
    }
    output.push_str("];\n");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("latin.rs"),
        output,
    )
    .unwrap();
}

fn generate(output: &mut String, path: &str, weight: u16) {
    println!("cargo:rerun-if-changed={path}");
    let source = fs::read_to_string(path).unwrap();
    let bytes = STANDARD.decode(source.split('\'').nth(1).unwrap()).unwrap();
    let mut hash = DefaultHasher::new();
    hash.write(&bytes);
    let mut face = Face::from_slice(&bytes, 0).unwrap();
    face.set_variation(Tag::from_bytes(b"wght"), weight.into())
        .unwrap();
    let coord = face.variation_coordinates()[0].get();
    let lang = "en".parse().unwrap();
    let plan = ShapePlan::new(
        &face,
        Direction::LeftToRight,
        Some(script::LATIN),
        Some(&lang),
        &[],
    );
    let shape = |text: &str| {
        let mut buffer = UnicodeBuffer::new();
        buffer.push_str(text);
        buffer.set_direction(Direction::LeftToRight);
        buffer.set_language(lang.clone());
        buffer.set_script(script::LATIN);
        rustybuzz::shape_with_plan(&face, &plan, buffer)
    };
    let mut tokens: Vec<_> =
        " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,;:!?-/+…"
            .chars()
            .map(|c| c.to_string())
            .collect();
    tokens.extend(["ff", "ft", "fft"].map(String::from));
    let mut index = [u8::MAX; 128];
    let mut ids = vec![];
    let mut widths = vec![];
    for (i, token) in tokens.iter().enumerate() {
        if token.len() == 1 {
            index[token.as_bytes()[0] as usize] = i as u8;
        }
        let run = shape(token);
        assert_eq!(run.len(), 1, "Review Source Sans 3 ligatures");
        ids.push(run.glyph_infos()[0].glyph_id);
        widths.push(run.glyph_positions()[0].x_advance);
    }
    let n = tokens.len();
    let mut advances = vec![];
    for (i, left) in tokens.iter().enumerate() {
        for (j, right) in tokens.iter().enumerate() {
            let pair = shape(&format!("{left}{right}"));
            if (left == "f" && right.starts_with(['f', 't'])) || (left == "ff" && right == "t") {
                advances.push(0); // consumed by the longer ligature
                continue;
            }
            assert_eq!(pair.len(), 2, "Review pair {left}{right}");
            assert_eq!(pair.glyph_infos()[0].glyph_id, ids[i]);
            assert_eq!(pair.glyph_infos()[1].glyph_id, ids[j]);
            assert_eq!(pair.glyph_positions()[1].x_advance, widths[j]);
            assert!(
                pair.glyph_positions()
                    .iter()
                    .all(|p| p.x_offset == 0 && p.y_offset == 0)
            );
            advances.push(pair.glyph_positions()[0].x_advance);
        }
    }
    if output.is_empty() {
        output.push_str(&format!(
            "const INDEX: [u8; 128] = {index:?}; const N: usize = {n}; static TABLES: &[Table] = &["
        ));
    }
    output.push_str(&format!("Table {{ len: {}, hash: {}, coord: {coord}, ids: {ids:?}, widths: {widths:?}, advances: {advances:?} }},", bytes.len(), hash.finish()));
}
