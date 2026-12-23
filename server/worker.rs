//! Local pipe protocol. The worker has no HTTP client or access to server configuration.
use base64::{Engine, engine::general_purpose::STANDARD};
use pdf_lib_typst::worker::Manifest;
use std::{
    collections::HashMap,
    io::{Read, Write},
};

fn frame(input: &mut impl Read) -> Result<Vec<u8>, String> {
    let mut len = [0; 4];
    input.read_exact(&mut len).map_err(|_| "closed")?;
    let len = u32::from_be_bytes(len) as usize;
    if len > 32 << 20 {
        return Err("oversized frame".into());
    }
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes).map_err(|_| "closed")?;
    Ok(bytes)
}
fn send(bytes: &[u8]) {
    let mut out = std::io::stdout().lock();
    out.write_all(&(bytes.len() as u32).to_be_bytes()).unwrap();
    out.write_all(bytes).unwrap();
    out.flush().unwrap();
}
fn preset(m: &Manifest) -> Vec<Vec<u8>> {
    macro_rules! pair {
        ($suffix:literal) => {
            [
                include_str!(concat!("../fonts/variable", $suffix, ".ts")),
                include_str!(concat!("../fonts/variable-italic", $suffix, ".ts")),
            ]
        };
    }
    let faces = match m.font_preset.as_str() {
        "latin-greek" => pair!(""),
        "latin-cyrillic" => pair!("-latin-cyrillic"),
        "full" => pair!("-full"),
        _ => return vec![],
    };
    faces
        .into_iter()
        .zip(["normal", "italic"])
        .filter(|(_, s)| m.styles == "both" || m.styles == *s)
        .map(|(data, _)| {
            STANDARD
                .decode(
                    data.split_once("const data: string = '")
                        .unwrap()
                        .1
                        .split('\'')
                        .next()
                        .unwrap(),
                )
                .unwrap()
        })
        .collect()
}
fn job(input: &mut impl Read) -> Result<Vec<u8>, String> {
    let header = frame(input)?;
    let (origins, fields, direct): (Vec<&str>, Vec<&str>, bool) =
        serde_json::from_slice(&header).map_err(|_| "header")?;
    let manifest = Manifest::parse(&frame(input)?, &origins).map_err(|_| "invalid-manifest")?;
    let urls: Vec<_> = manifest.urls().collect();
    if direct && (!urls.is_empty() || !fields.is_empty()) {
        return Err("invalid-manifest".into());
    }
    if urls.len() > 32 {
        return Err("resource limit".into());
    }
    send(&serde_json::to_vec(&urls).unwrap());
    let mut assets = HashMap::new();
    let mut uploads = vec![];
    let source = String::from_utf8(frame(input)?).map_err(|_| "source")?;
    let calls = frame(input)?;
    for name in fields {
        let bytes = frame(input)?;
        if name == "font" {
            uploads.push(bytes)
        } else {
            assets.insert(name.to_owned(), bytes);
        }
    }
    let mut downloads = HashMap::new();
    for url in urls {
        downloads.insert(url.to_owned(), frame(input)?);
    }
    let fallback = preset(&manifest);
    let (worker, assets) = manifest
        .resolve(assets, uploads, downloads, fallback)
        .map_err(|_| "invalid-resource")?;
    if direct {
        return Ok(worker.render_direct(&source)?.pdf);
    }
    Ok(worker.render(source, assets, Some(&calls))?.pdf)
}
// A failed frame starts with ! rather than a URL array or %PDF. Never echo
// arbitrary Typst diagnostics: they can contain document text or asset URLs.
fn failure(message: &str) -> &'static [u8] {
    match message {
        "invalid-manifest" => b"!invalid-manifest",
        "invalid-resource" => b"!invalid-resource",
        "missing-font-family" => b"!missing-font-family",
        _ if message.contains("horizontal-overflow") || message.contains("No width remains") => {
            b"!horizontal-overflow"
        }
        _ if message.contains("vertical-overflow")
            || message.contains("exceeds track height")
            || message.contains("exceeds reserved height")
            || message.contains("leave no body space") =>
        {
            b"!vertical-overflow"
        }
        _ => b"!invalid-document",
    }
}
fn main() {
    let mut input = std::io::stdin().lock();
    loop {
        match job(&mut input) {
            Ok(bytes) => send(&bytes),
            Err(error) => {
                if error != "closed" {
                    send(failure(&error));
                }
                break;
            }
        }
    }
}
