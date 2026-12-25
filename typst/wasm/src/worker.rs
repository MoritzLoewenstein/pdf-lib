//! Native worker entry point. The host supplies the selected preset and uploaded faces.
use super::*;
use serde::Deserialize;
use std::collections::BTreeMap;

fn messages(errors: &[SourceDiagnostic]) -> String {
    errors
        .iter()
        .map(|e| e.message.to_string())
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum FontSource {
    Url { url: String },
    Upload { upload: usize },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RequestManifest {
    version: u8,
    font_preset: String,
    styles: String,
    resources: BTreeMap<String, String>,
    fonts: Vec<FontSource>,
}

/// Only expose URLs after checking the entire request against the authenticated key.
pub struct Manifest {
    pub font_preset: String,
    pub styles: String,
    resources: BTreeMap<String, String>,
    fonts: Vec<FontSource>,
}

impl Manifest {
    /// Supply canonical HTTPS origins from server-side key configuration, never request fields.
    pub fn parse(json: &[u8], allowed_origins: &[&str]) -> Result<Self, String> {
        let manifest: RequestManifest = serde_json::from_slice(json).map_err(|e| e.to_string())?;
        if manifest.version != 2
            || !matches!(
                manifest.font_preset.as_str(),
                "none" | "latin-greek" | "latin-cyrillic" | "full"
            )
            || !matches!(
                manifest.styles.as_str(),
                "none" | "normal" | "italic" | "both"
            )
        {
            return Err("Unsupported resource manifest".into());
        }
        let checked = Self {
            font_preset: manifest.font_preset,
            styles: manifest.styles,
            resources: manifest.resources,
            fonts: manifest.fonts,
        };
        for raw in checked.urls() {
            if let Some(name) = raw.strip_prefix("key-file:") {
                if name.len() <= 96
                    && name
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                {
                    continue;
                }
                return Err("Invalid key file name".into());
            }
            let url = url::Url::parse(raw).map_err(|_| "Invalid resource URL")?;
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.as_str() != raw
                || url.fragment().is_some()
                || !allowed_origins.contains(&url.origin().ascii_serialization().as_str())
            {
                return Err("Resource URL not permitted for this API key".into());
            }
        }
        Ok(checked)
    }

    pub fn urls(&self) -> impl Iterator<Item = &str> {
        self.resources
            .values()
            .map(String::as_str)
            .chain(self.fonts.iter().filter_map(|face| match face {
                FontSource::Url { url } => Some(url.as_str()),
                FontSource::Upload { .. } => None,
            }))
    }

    /// Consume the host's download results and preserve registration order across multipart and URL fonts.
    pub fn resolve(
        self,
        mut assets: HashMap<String, Vec<u8>>,
        uploads: Vec<Vec<u8>>,
        mut downloads: HashMap<String, Vec<u8>>,
        preset: Vec<Vec<u8>>,
    ) -> Result<(Worker, HashMap<String, Vec<u8>>), String> {
        let mut downloaded = |url: &str| {
            downloads
                .remove(url)
                .ok_or_else(|| "Missing or duplicate resource URL".to_string())
        };
        for (path, url) in self.resources {
            if assets.insert(path, downloaded(&url)?).is_some() {
                return Err("Conflicting asset paths".into());
            }
        }
        let mut uploads = uploads.into_iter().enumerate();
        let mut fonts = Vec::new();
        let mut families = Vec::new();
        for source in self.fonts {
            let bytes = match source {
                FontSource::Url { url } => downloaded(&url)?,
                FontSource::Upload { upload } => {
                    uploads
                        .next()
                        .filter(|(i, _)| *i == upload)
                        .ok_or("Invalid font upload index")?
                        .1
                }
            };
            let mut faces = Font::iter(Bytes::new(bytes));
            let font = faces.next().ok_or("Invalid font")?;
            if faces.next().is_some() {
                return Err("Expected a single font per registration".into());
            }
            families.push(font.info().family.to_string());
            fonts.push(font);
        }
        if uploads.next().is_some() {
            return Err("Unreferenced font upload".into());
        }
        fonts.extend(
            preset
                .into_iter()
                .flat_map(|bytes| Font::iter(Bytes::new(bytes))),
        );
        let book = LazyHash::new(FontBook::from_fonts(&fonts));
        Ok((Worker(Compiler { fonts, book }, families), assets))
    }
}

pub struct Worker(Compiler, Vec<String>);

pub struct Rendered {
    pub pdf: Vec<u8>,
    pub warnings: Vec<SourceDiagnostic>,
}

impl Worker {
    pub fn render(&self, json: &str, assets: HashMap<String, Vec<u8>>) -> Result<Rendered, String> {
        let job = Job {
            compiler: &self.0,
            files: assets
                .into_iter()
                .map(|(path, data)| (format!("/{path}"), Bytes::new(data)))
                .collect(),
        };
        let compiled = job.direct(json, &self.1);
        let document = compiled.output.map_err(|e| {
            comemo::evict(10);
            messages(&e)
        })?;
        let exported = typst_pdf::pdf(&document, &PdfOptions::default());
        let mut warnings = compiled.warnings;
        warnings.extend(exported.warnings);
        comemo::evict(10);
        if warnings
            .iter()
            .any(|w| w.message.starts_with("unknown font family:"))
        {
            return Err("missing-font-family".into());
        }
        Ok(Rendered {
            pdf: exported.output.map_err(|e| messages(&e))?,
            warnings: warnings.into_iter().collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn resolves_mixed_fonts_and_delegated_artwork() {
        let json = json!({"version":2,"fontPreset":"none","styles":"none",
            "resources":{"assets/image-0":"https://cdn.example.org/logo"},
            "fonts":[{"url":"https://cdn.example.org/font"},{"upload":0}]});
        let manifest =
            Manifest::parse(json.to_string().as_bytes(), &["https://cdn.example.org"]).unwrap();
        assert_eq!(manifest.urls().count(), 2);
        let downloads = HashMap::from([
            (
                "https://cdn.example.org/font".into(),
                include_bytes!("../../../tests/fixtures/DejaVuSans.ttf").to_vec(),
            ),
            (
                "https://cdn.example.org/logo".into(),
                include_bytes!("../../../images/logo.png").to_vec(),
            ),
        ]);
        let (worker, assets) = manifest
            .resolve(
                HashMap::new(),
                vec![include_bytes!("../../../tests/fixtures/DejaVuSerif-Bold.ttf").to_vec()],
                downloads,
                vec![],
            )
            .unwrap();
        assert_eq!(worker.1, ["DejaVu Sans", "DejaVu Serif"]);
        let document = json!({
            "margins":[10,10,10,10], "fill":[255,255,255,255], "ua":false,
            "sections":[{"size":[200,200], "explicit":false, "body":[
                {"body":{"image":{"path":"assets/image-0", "contain":false,
                    "fit":"fill", "position":[0.5,0.5], "flex":false}}, "width":{"fixed":50}}
            ]}]
        });
        let result = worker.render(&document.to_string(), assets).unwrap();
        assert!(result.pdf.starts_with(b"%PDF-"));
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn requires_the_authenticated_keys_origins_for_every_url() {
        let mut request = json!({"version":2,"fontPreset":"none","styles":"none",
            "resources":{},"fonts":[{"upload":0}]});
        let allowed = ["https://cdn.example.org"];
        let parse = |request: &Value, origins: &[&str]| {
            Manifest::parse(request.to_string().as_bytes(), origins)
        };
        assert!(parse(&request, &[]).is_ok());
        request["resources"]["assets/image-0"] = json!("https://cdn.example.org/logo");
        assert!(parse(&request, &[]).is_err());
        assert!(parse(&request, &["https://other.example.org"]).is_err());
        assert!(parse(&request, &allowed).is_ok());
        for url in [
            "https://other.example.org/font",
            "https://cdn.example.org:8443/font",
            "http://cdn.example.org/font",
            "https://user@cdn.example.org/font",
        ] {
            request["fonts"] = json!([{"url": url}]);
            assert!(parse(&request, &allowed).is_err());
        }
        request["fonts"] = json!([]);
        request["resourceOrigins"] = json!(allowed);
        assert!(parse(&request, &allowed).is_err());
    }

    #[test]
    fn rejects_missing_assets_and_conflicting_uploads() {
        let manifest = json!({"version":2,"fontPreset":"none","styles":"none",
            "resources":{"assets/image-0":"https://cdn.example.org/logo"},"fonts":[]});
        let parse = || {
            Manifest::parse(
                manifest.to_string().as_bytes(),
                &["https://cdn.example.org"],
            )
            .unwrap()
        };
        assert!(
            parse()
                .resolve(HashMap::new(), vec![], HashMap::new(), vec![])
                .is_err()
        );
        assert!(
            parse()
                .resolve(
                    HashMap::from([("assets/image-0".into(), vec![1])]),
                    vec![],
                    HashMap::from([("https://cdn.example.org/logo".into(), vec![2])]),
                    vec![]
                )
                .is_err()
        );
    }
}
