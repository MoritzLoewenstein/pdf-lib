//! Native worker entry point. The host supplies the selected preset and uploaded faces.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::{Instant, SystemTime};

#[derive(Deserialize)]
#[serde(
    tag = "op",
    content = "args",
    rename_all = "snake_case",
    deny_unknown_fields
)]
enum Call {
    MeasureLabels(LabelArgs),
    ImageSize { path: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LabelArgs {
    labels: Vec<String>,
    family: String,
    size: f64,
    bold: bool,
    italic: bool,
    width: Option<Width>,
    leading: f64,
    hyphenate: bool,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Width {
    Points(f64),
    Reference {
        r#ref: String,
        index: usize,
        field: Field,
    },
    Min {
        min: Box<[Width; 2]>,
    },
    Sub {
        sub: Vec<Width>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Field {
    Width,
    Height,
}

#[derive(Serialize)]
struct SizePt {
    width: f64,
    height: f64,
}
type Results = BTreeMap<String, Vec<SizePt>>;

impl Width {
    fn resolve(&self, results: &Results) -> Result<Option<f64>, String> {
        Ok(match self {
            Self::Points(n) => Some(*n),
            Self::Reference {
                r#ref: id,
                index,
                field,
            } => {
                let Some(sizes) = results.get(id) else {
                    return Ok(None);
                };
                let size = sizes
                    .get(*index)
                    .ok_or_else(|| format!("Invalid label index {id}[{index}]"))?;
                Some(match field {
                    Field::Width => size.width,
                    Field::Height => size.height,
                })
            }
            Self::Min { min } => min[0]
                .resolve(results)?
                .zip(min[1].resolve(results)?)
                .map(|(a, b)| a.min(b)),
            Self::Sub { sub } => {
                if sub.len() < 2 {
                    return Err("sub requires at least two operands".into());
                }
                let mut remaining = sub[0].resolve(results)?;
                for term in &sub[1..] {
                    remaining = remaining.zip(term.resolve(results)?).map(|(a, b)| a - b);
                }
                remaining
            }
        })
    }
}

fn messages(errors: &[SourceDiagnostic]) -> String {
    errors
        .iter()
        .map(|e| e.message.to_string())
        .collect::<Vec<_>>()
        .join("\n")
}

impl Job<'_> {
    fn image_size(&self, path: &str) -> Result<SizePt, String> {
        use typst::visualize::{ExchangeFormat, RasterImage};
        let file = self
            .files
            .get(&format!("/{path}"))
            .filter(|_| path.starts_with("assets/"))
            .ok_or_else(|| format!("Unknown image asset: {path}"))?;
        let format = ExchangeFormat::detect(&file.bytes)
            .ok_or_else(|| format!("Unsupported raster image: {path}"))?;
        // Reuse Typst's memoized, EXIF-oriented raster for the subsequent paint.
        let image = RasterImage::plain(file.bytes.clone(), format).map_err(|e| e.to_string())?;
        Ok(SizePt {
            width: image.width().into(),
            height: image.height().into(),
        })
    }

    fn compute(&self, json: &[u8], families: &[String]) -> Result<Vec<u8>, String> {
        let mut pending: BTreeMap<String, Call> =
            serde_json::from_slice(json).map_err(|e| e.to_string())?;
        if pending.contains_key("fonts") {
            return Err("Reserved computation ID: fonts".into());
        }
        let mut results = Results::new();
        while !pending.is_empty() {
            let count = pending.len();
            for (id, call) in std::mem::take(&mut pending) {
                let args = match call {
                    Call::ImageSize { path } => {
                        results.insert(id, vec![self.image_size(&path)?]);
                        continue;
                    }
                    Call::MeasureLabels(args) => args,
                };
                let width = match &args.width {
                    None => None,
                    Some(expr) => match expr.resolve(&results)? {
                        None => {
                            pending.insert(id, Call::MeasureLabels(args));
                            continue;
                        }
                        Some(value) => Some(value),
                    },
                };
                let LabelArgs {
                    labels,
                    family,
                    size,
                    bold,
                    italic,
                    leading,
                    hyphenate,
                    ..
                } = args;
                if size <= 0.0 || leading < 0.0 || width.is_some_and(|w| w <= 0.0 || !w.is_finite())
                {
                    return Err(format!("Invalid dimensions for {id}"));
                }
                let sizes = self
                    .measure(
                        labels.into_iter(),
                        &family,
                        size,
                        bold,
                        italic,
                        width,
                        leading,
                        hyphenate,
                    )
                    .map_err(|e| format!("{id}: {}", messages(&e)))?;
                results.insert(
                    id,
                    sizes
                        .chunks_exact(2)
                        .map(|s| SizePt {
                            width: s[0],
                            height: s[1],
                        })
                        .collect(),
                );
            }
            if pending.len() == count {
                return Err(format!(
                    "Unknown or cyclic measurement dependency: {:?}",
                    pending.keys()
                ));
            }
        }
        #[derive(Serialize)]
        struct Computed<'a> {
            #[serde(skip_serializing_if = "<[String]>::is_empty")]
            fonts: &'a [String],
            #[serde(flatten)]
            results: Results,
        }
        serde_json::to_vec(&Computed {
            fonts: families,
            results,
        })
        .map_err(|e| e.to_string())
    }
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
    pub compute_ms: f64,
}

impl Worker {
    pub fn new(faces: impl IntoIterator<Item = Vec<u8>>) -> Self {
        Self(Compiler::from_bytes(faces), Vec::new())
    }

    /// Accept the decoded multipart fields. Only the worker can supply computed.json.
    pub fn render(
        &self,
        source: String,
        assets: HashMap<String, Vec<u8>>,
        computations: Option<&[u8]>,
    ) -> Result<Rendered, String> {
        let mut job = Job {
            compiler: &self.0,
            files: HashMap::new(),
            timestamp: SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs_f64()
                * 1000.0,
        };
        for (path, bytes) in assets {
            if !path.starts_with("assets/") {
                return Err(format!("Invalid asset path: {path}"));
            }
            job.files
                .insert(format!("/{path}"), VirtualFile::new(Bytes::new(bytes)));
        }
        job.files.insert(
            "/main.typ".into(),
            VirtualFile::new(Bytes::from_string(source)),
        );
        let start = Instant::now();
        if computations.is_some() || !self.1.is_empty() {
            let bytes = job.compute(computations.unwrap_or(b"{}"), &self.1)?;
            job.files
                .insert("/computed.json".into(), VirtualFile::new(Bytes::new(bytes)));
        }
        let compute_ms = start.elapsed().as_secs_f64() * 1000.0;
        Self::export(typst::compile::<PagedDocument>(&job), compute_ms)
    }

    pub fn render_direct(
        &self,
        json: &str,
        assets: HashMap<String, Vec<u8>>,
    ) -> Result<Rendered, String> {
        let job = Job {
            compiler: &self.0,
            files: assets
                .into_iter()
                .map(|(path, data)| (format!("/{path}"), VirtualFile::new(Bytes::new(data))))
                .collect(),
            timestamp: 0.0,
        };
        Self::export(job.direct(json, &self.1), 0.0)
    }

    fn export(
        compiled: typst::diag::Warned<typst::diag::SourceResult<PagedDocument>>,
        compute_ms: f64,
    ) -> Result<Rendered, String> {
        let document = compiled.output.map_err(|e| {
            typst::comemo::evict(10);
            messages(&e)
        })?;
        let exported = typst_pdf::pdf(&document, &PdfOptions::default());
        let mut warnings = compiled.warnings;
        warnings.extend(exported.warnings);
        typst::comemo::evict(10);
        if warnings
            .iter()
            .any(|w| w.message.starts_with("unknown font family:"))
        {
            return Err("missing-font-family".into());
        }
        Ok(Rendered {
            pdf: exported.output.map_err(|e| messages(&e))?,
            warnings: warnings.into_iter().collect(),
            compute_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn call(width: Value) -> Value {
        json!({"op":"measure_labels", "args":{
            "labels":["I", "A much longer label"], "family":"DejaVu Sans", "size":12,
            "bold":false, "italic":false, "leading":2, "width":width, "hyphenate":false
        }})
    }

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
        let source = r#"#let c = json("computed.json")
            #assert(c.fonts == ("DejaVu Sans", "DejaVu Serif"))
            #assert(c.i0.at(0).width == 1216 and c.i0.at(0).height == 192)
            #text(font:c.fonts.at(0))[Body]
            #text(font:c.fonts.at(1), weight:"bold")[Title]
            #image("assets/image-0", width:50pt)"#;
        let calls = br#"{"i0":{"op":"image_size","args":{"path":"assets/image-0"}}}"#;
        let result = worker.render(source.into(), assets, Some(calls)).unwrap();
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

    #[test]
    fn measures_forward_references_before_compiling() {
        let worker =
            Worker::new([include_bytes!("../../../tests/fixtures/DejaVuSans.ttf").to_vec()]);
        let calls = json!({
            "a":call(json!({"min":[80,{"sub":[140,{"ref":"b","index":1,"field":"width"}]}]})),
            "b":call(Value::Null)
        });
        let source = r#"#let c = json("computed.json")
            #assert(c.a.at(1).height > c.b.at(1).height)
            #assert(c.b.at(1).width > c.b.at(0).width)
            #text(font:"DejaVu Sans")[OK]"#;
        let result = worker
            .render(
                source.into(),
                HashMap::new(),
                Some(calls.to_string().as_bytes()),
            )
            .unwrap();
        assert!(result.pdf.starts_with(b"%PDF-"));
    }

    #[test]
    fn rejects_missing_cyclic_and_out_of_range_references() {
        let worker = Worker::new([]);
        for id in ["missing", "a", "b"] {
            let calls = json!({
                "a":call(json!({"ref":id,"index":9,"field":"width"})),
                "b":call(Value::Null)
            });
            let error = worker
                .render(
                    String::new(),
                    HashMap::new(),
                    Some(calls.to_string().as_bytes()),
                )
                .err()
                .unwrap();
            assert!(
                error.contains(if id == "b" { "index" } else { "dependency" }),
                "{error}"
            );
        }
    }
}
