use super::*;
use axum::{body::Bytes, extract::Multipart};
use std::{
    collections::HashSet,
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering::Relaxed},
    time::Instant,
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::Mutex as AsyncMutex,
    time::timeout,
};

const BUSY: Error = Error(Status::SERVICE_UNAVAILABLE, "Render queue full");
const REJECTED: Error = Error(Status::UNPROCESSABLE_ENTITY, "invalid-document");
const RESOURCE: Error = Error(Status::UNPROCESSABLE_ENTITY, "invalid-resource");
const LARGE: Error = Error(Status::PAYLOAD_TOO_LARGE, "Job too large");
const TIMEOUT: Error = Error(Status::GATEWAY_TIMEOUT, "Render timed out");
struct Key {
    id: i64,
    origins: String,
    resources: String,
    quota: i64,
    total_quota: i64,
    period: String,
    worker_seconds: u64,
    fetch_seconds: u64,
    fetch_mib: usize,
    file_limit: usize,
    total_mib: usize,
}
struct Job {
    manifest: Bytes,
    direct: bool,
    source: Bytes,
    calls: Bytes,
    parts: Vec<(String, Bytes)>,
}
async fn read(mut body: Multipart, file_limit: usize, available: &mut usize) -> Result<Job> {
    let mut seen = HashSet::new();
    let mut parts = Vec::new();
    let (mut manifest, mut source, mut calls) = (None, None, None);
    while let Some(mut f) = body.next_field().await.map_err(|_| INVALID)? {
        let name = f.name().ok_or(INVALID)?.to_string();
        if name.len() > 64 || (name != "font" && !seen.insert(name.clone())) {
            return Err(INVALID);
        }
        if name == "font"
            || name
                .strip_prefix("assets/image-")
                .is_some_and(|n| n.parse::<u32>().is_ok())
        {
            if parts.len() >= file_limit {
                return Err(LARGE);
            }
            let mut data = Vec::new();
            while let Some(chunk) = f.chunk().await.map_err(|_| LARGE)? {
                *available = available.checked_sub(chunk.len()).ok_or(LARGE)?;
                data.extend_from_slice(&chunk);
            }
            parts.push((name, Bytes::from(data)));
            continue;
        }
        let bytes = f.bytes().await.map_err(|_| LARGE)?;
        match name.as_str() {
            "manifest" if bytes.len() <= 65536 => manifest = Some(bytes),
            "main.typ" | "document.json" if source.is_none() => source = Some(bytes),
            "computations.json" => calls = Some(bytes),
            _ => return Err(INVALID),
        }
    }
    let direct = seen.contains("document.json");
    if direct && (!parts.is_empty() || calls.is_some()) {
        return Err(INVALID);
    }
    Ok(Job {
        manifest: manifest.ok_or(INVALID)?,
        direct,
        source: source.ok_or(INVALID)?,
        calls: if direct {
            Bytes::new()
        } else {
            calls.ok_or(INVALID)?
        },
        parts,
    })
}

// Only resolve public IPv4 destinations. Pin the checked address while retaining TLS hostname validation.
async fn resource(app: &App, k: &Key, raw: &str, available: usize) -> Result<Vec<u8>> {
    if let Some(name) = raw.strip_prefix("key-file:") {
        return app
            .db()?
            .query_row(
                "SELECT CASE WHEN length(data)<=? THEN data END FROM files WHERE key_id=? AND name=?",
                params![available, k.id, name],
                |r| r.get::<_, Option<Vec<u8>>>(0),
            )
            .optional()?
            .ok_or(RESOURCE)?
            .ok_or(LARGE);
    }
    let url = url::Url::parse(raw).map_err(|_| DENIED)?;
    if url.scheme() != "https"
        || !k
            .resources
            .split_whitespace()
            .any(|s| s == url.origin().ascii_serialization())
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(DENIED);
    }
    let host = url.domain().ok_or(DENIED)?;
    let addr = tokio::net::lookup_host((host, url.port().unwrap_or(443)))
        .await
        .map_err(|_| RESOURCE)?
        .find(|s| match s.ip() {
            IpAddr::V4(ip) => {
                let [a, b, c, _] = ip.octets();
                !ip.is_private()
                    && !ip.is_loopback()
                    && !ip.is_link_local()
                    && !ip.is_documentation()
                    && a != 0
                    && a < 224
                    && !matches!(
                        (a, b, c),
                        (100, 64..=127, _) | (192, 0, 0) | (192, 88, 99) | (198, 18..=19, _)
                    )
            }
            _ => false,
        })
        .ok_or(DENIED)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, addr)
        .build()
        .map_err(|_| INTERNAL)?;
    let response = client.get(url).send().await.map_err(|_| RESOURCE)?;
    read_resource(response, available.min(k.fetch_mib << 20)).await
}

async fn read_resource(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    if response.status() != Status::OK {
        return Err(RESOURCE);
    }
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(LARGE);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| RESOURCE)? {
        if data.len() + chunk.len() > limit {
            return Err(LARGE);
        }
        data.extend_from_slice(&chunk)
    }
    Ok(data)
}

struct Process {
    child: Child,
    key: i64,
    jobs: u32,
    last_used: Instant,
}
impl Process {
    fn start(key: i64, path: &str) -> Result<Self> {
        let mut cmd = Command::new(path);
        cmd.env_clear()
            .env("RAYON_NUM_THREADS", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "linux")]
        // SAFETY: only async-signal-safe resource limit calls between fork and exec.
        unsafe {
            cmd.pre_exec(|| {
                for (kind, n) in [
                    (libc::RLIMIT_AS, 1024 * 1024 * 1024),
                    (libc::RLIMIT_CORE, 0),
                ] {
                    if libc::setrlimit(
                        kind,
                        &libc::rlimit {
                            rlim_cur: n,
                            rlim_max: n,
                        },
                    ) != 0
                    {
                        return Err(std::io::Error::last_os_error());
                    }
                }
                Ok(())
            });
        }
        Ok(Self {
            child: cmd.spawn().map_err(|_| INTERNAL)?,
            key,
            jobs: 0,
            last_used: Instant::now(),
        })
    }
    async fn send(&mut self, b: &[u8]) -> Result<()> {
        let w = self.child.stdin.as_mut().ok_or(INTERNAL)?;
        w.write_u32(b.len() as u32).await.map_err(|_| REJECTED)?;
        w.write_all(b).await.map_err(|_| REJECTED)
    }
    async fn receive(&mut self, limit: usize) -> Result<Vec<u8>> {
        let r = self.child.stdout.as_mut().ok_or(INTERNAL)?;
        let n = r.read_u32().await.map_err(|_| REJECTED)? as usize;
        if n > limit {
            return Err(LARGE);
        }
        let mut buf = vec![0; n];
        r.read_exact(&mut buf).await.map_err(|_| REJECTED)?;
        if let Some(code) = buf.strip_prefix(b"!") {
            return Err(Error(
                Status::UNPROCESSABLE_ENTITY,
                match code {
                    b"invalid-manifest" => "invalid-manifest",
                    b"invalid-resource" => "invalid-resource",
                    b"horizontal-overflow" => "horizontal-overflow",
                    b"vertical-overflow" => "vertical-overflow",
                    b"missing-font-family" => "missing-font-family",
                    _ => "invalid-document",
                },
            ));
        }
        Ok(buf)
    }
    async fn prepare(&mut self, k: &Key, job: &Job) -> Result<Vec<String>> {
        let origins: Vec<_> = k.resources.split_whitespace().collect();
        let fields: Vec<_> = job.parts.iter().map(|(n, _)| n).collect();
        self.send(&serde_json::to_vec(&(origins, fields, job.direct)).map_err(|_| INVALID)?)
            .await?;
        self.send(&job.manifest).await?;
        let urls: Vec<String> =
            serde_json::from_slice(&self.receive(128 << 10).await?).map_err(|_| REJECTED)?;
        if urls.len() > 32 || urls.len() + job.parts.len() > k.file_limit {
            return Err(LARGE);
        }
        Ok(urls)
    }
    async fn compile(&mut self, job: Job, resources: Vec<Vec<u8>>) -> Result<Vec<u8>> {
        self.send(&job.source).await?;
        self.send(&job.calls).await?;
        for (_, b) in job.parts {
            self.send(&b).await?;
        }
        for bytes in resources {
            self.send(&bytes).await?;
        }
        let pdf = self.receive(32 << 20).await?;
        if !pdf.starts_with(b"%PDF-") {
            return Err(REJECTED);
        }
        self.jobs += 1;
        self.last_used = Instant::now();
        Ok(pdf)
    }
}

pub struct Pool {
    slots: Vec<AsyncMutex<Option<Process>>>,
    ready: Semaphore,
    queue: Semaphore,
    path: String,
    reuse: bool,
    requests: AtomicU64,
    errors: AtomicU64,
    ms: AtomicU64,
    bytes: AtomicU64,
    limited: AtomicU64,
}
impl Pool {
    pub fn new() -> Self {
        let n = setting("WORKERS")
            .unwrap_or("2".into())
            .parse::<usize>()
            .expect("WORKERS");
        assert!((1..=64).contains(&n));
        let path = std::fs::canonicalize(
            setting("WORKER_PATH")
                .unwrap_or("typst/wasm/target/release/examples/pdf-worker".into()),
        )
        .expect("Build pdf-worker first")
        .to_string_lossy()
        .into_owned();
        Self {
            slots: (0..n).map(|_| AsyncMutex::new(None)).collect(),
            ready: Semaphore::new(n),
            queue: Semaphore::new(n * 3),
            path,
            reuse: setting("REUSE_WORKERS").as_deref() == Some("true"),
            requests: 0.into(),
            errors: 0.into(),
            ms: 0.into(),
            bytes: 0.into(),
            limited: 0.into(),
        }
    }
    pub fn retire_idle(&self) {
        if !self.reuse {
            return;
        }
        for slot in &self.slots {
            let Ok(_permit) = self.ready.try_acquire() else {
                break;
            };
            if let Ok(mut idle) = slot.try_lock() {
                idle.take_if(|p| p.last_used.elapsed() >= Duration::from_secs(60));
            }
        }
    }
    async fn run(&self, app: &App, k: &Key, body: Multipart) -> Result<Vec<u8>> {
        let _queue = self.queue.try_acquire().map_err(|_| BUSY)?;
        let mut available = k.total_mib << 20;
        let job = read(body, k.file_limit, &mut available).await?;
        let _active = self.ready.acquire().await.map_err(|_| BUSY)?;
        // Prefer the same lane, but take any idle one for simultaneous requests on a single key.
        let n = self.slots.len();
        let mut slot = (0..n)
            .find_map(|i| self.slots[(k.id as usize + i) % n].try_lock().ok())
            .ok_or(BUSY)?;
        let mut process = match slot.take() {
            Some(p) if p.key == k.id => p,
            _ => Process::start(k.id, &self.path)?,
        };
        // Charge manifest validation and compilation to the worker, not network waits.
        let budget = Duration::from_secs(k.worker_seconds);
        let start = Instant::now();
        let urls = timeout(budget, process.prepare(k, &job))
            .await
            .map_err(|_| TIMEOUT)??;
        let remaining = budget.saturating_sub(start.elapsed());
        let mut resources = Vec::new();
        for url in urls {
            if available == 0 {
                return Err(LARGE);
            }
            let bytes = timeout(
                Duration::from_secs(k.fetch_seconds),
                resource(app, k, &url, available),
            )
            .await
            .map_err(|_| Error(Status::GATEWAY_TIMEOUT, "Resource fetch timed out"))??;
            available -= bytes.len();
            resources.push(bytes);
        }
        let pdf = timeout(remaining, process.compile(job, resources))
            .await
            .map_err(|_| TIMEOUT)??;
        if self.reuse && process.jobs < 100 {
            *slot = Some(process)
        } else {
            process.child.kill().await.map_err(|_| INTERNAL)?;
        }
        Ok(pdf)
    }
}
fn bearer(h: &HeaderMap) -> Result<&str> {
    h.get(header::AUTHORIZATION)
        .and_then(|s| s.to_str().ok()?.strip_prefix("Bearer "))
        .ok_or(Error(Status::UNAUTHORIZED, "API key required"))
}
pub async fn preflight(h: HeaderMap) -> Result<Response> {
    let mut r = Status::NO_CONTENT.into_response();
    let origin = h.get(header::ORIGIN).ok_or(DENIED)?;
    r.headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    r.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        "Authorization, Content-Type".parse().unwrap(),
    );
    r.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        "POST".parse().unwrap(),
    );
    r.headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    Ok(r)
}
pub async fn render(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    h: HeaderMap,
    body: Multipart,
) -> Result<Response> {
    let k = app
        .db()?
        .query_row(
            "SELECT id,origins,resources,quota,period,worker_seconds,fetch_seconds,fetch_mib,file_limit,total_mib,total_quota FROM keys WHERE digest=?",
            [app.hash("api", bearer(&h)?)],
            |r| {
                Ok(Key {
                    id: r.get(0)?,
                    origins: r.get(1)?,
                    resources: r.get(2)?,
                    quota: r.get(3)?,
                    period: r.get(4)?,
                    worker_seconds: r.get(5)?,
                    fetch_seconds: r.get(6)?,
                    fetch_mib: r.get(7)?,
                    file_limit: r.get(8)?,
                    total_mib: r.get(9)?,
                    total_quota: r.get(10)?,
                })
            },
        )
        .optional()?
        .ok_or(DENIED)?;
    let origin = h.get(header::ORIGIN);
    if let Some(o) = origin
        && !k.origins.split_whitespace().any(|s| s == o)
    {
        return Err(DENIED);
    }
    let start = Instant::now();
    let end = window(&k.period, OffsetDateTime::now_utc());
    let pool = &app.pool;
    let result = match app.limit(k.id, app.ip(peer, &h)?, end, k.quota, Some(k.total_quota)) {
        Ok(()) => timeout(Duration::from_secs(25), pool.run(&app, &k, body))
            .await
            .unwrap_or(Err(TIMEOUT)),
        Err(e) => Err(e),
    };
    let ms = start.elapsed().as_millis() as u64;
    let bytes = result.as_ref().map_or(0, |b| b.len()) as u64;
    pool.requests.fetch_add(1, Relaxed);
    pool.ms.fetch_add(ms, Relaxed);
    pool.bytes.fetch_add(bytes, Relaxed);
    let mut r = match result {
        Ok(pdf) => (
            [
                (header::CONTENT_TYPE, "application/pdf"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=report.pdf",
                ),
            ],
            pdf,
        )
            .into_response(),
        Err(e) => {
            pool.errors.fetch_add(1, Relaxed);
            if e.0 == Status::UNPROCESSABLE_ENTITY {
                let message = match e.1 {
                    "invalid-manifest" => {
                        "Check the manifest version, font preset and permitted resource origins."
                    }
                    "invalid-resource" => "Check saved files, remote URLs and uploaded fonts.",
                    "horizontal-overflow" => {
                        "Content exceeds the available width. Widen the track or shorten the text."
                    }
                    "vertical-overflow" => {
                        "Content exceeds the available height. Increase the height or allow pagination."
                    }
                    "missing-font-family" => {
                        "Register the requested font family or correct its alias."
                    }
                    _ => "Check the Typst source, measurement inputs and image formats.",
                };
                (
                    e.0,
                    axum::Json(serde_json::json!({"code":e.1, "message":message})),
                )
                    .into_response()
            } else {
                e.into_response()
            }
        }
    };
    if r.status() == Status::TOO_MANY_REQUESTS {
        pool.limited.fetch_add(1, Relaxed);
        r.headers_mut()
            .insert(header::RETRY_AFTER, (end - now()).max(1).into());
    }
    if let Some(o) = origin {
        r.headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o.clone());
        r.headers_mut()
            .insert(header::VARY, "Origin".parse().unwrap());
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let day = now() / 86400;
    let recorded = tx.execute(
        "INSERT INTO usage SELECT id,?,?,1,?,? FROM keys WHERE id=?
         ON CONFLICT(key_id,day,status) DO UPDATE SET
         count=count+1,ms=ms+excluded.ms,bytes=bytes+excluded.bytes",
        params![day, r.status().as_u16(), ms, bytes, k.id],
    )?;
    if recorded == 1 && r.status() == Status::OK {
        tx.execute(
            "INSERT INTO render_times VALUES(?,?,?,1)
            ON CONFLICT(key_id,day,ms) DO UPDATE SET count=count+1",
            params![k.id, day, ms],
        )?;
        tx.execute(
            "INSERT INTO pdf_sizes VALUES(?,?,?,1)
            ON CONFLICT(key_id,day,kb) DO UPDATE SET count=count+1",
            params![k.id, day, (bytes + 500) / 1000],
        )?;
    }
    tx.commit()?;
    Ok(r)
}
pub async fn metrics(State(app): State<App>, h: HeaderMap) -> Result<Response> {
    let expected = app.metrics_token.as_ref().ok_or(DENIED)?;
    if !bool::from(expected.as_bytes().ct_eq(bearer(&h)?.as_bytes())) {
        return Err(DENIED);
    }
    let p = &app.pool;
    let mut out = String::new();
    for (name, c) in [
        ("requests", &p.requests),
        ("errors", &p.errors),
        ("rate_limited", &p.limited),
        ("output_bytes", &p.bytes),
        ("duration_milliseconds", &p.ms),
    ] {
        out += &format!(
            "# TYPE pdf_{name}_total counter\npdf_{name}_total {}\n",
            c.load(Relaxed)
        );
    }
    out += &format!(
        "# TYPE pdf_workers gauge\npdf_workers {}\n# TYPE pdf_workers_active gauge\npdf_workers_active {}\n",
        p.slots.len(),
        p.slots.len() - p.ready.available_permits()
    );
    Ok((
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        out,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn resource_size_includes_the_last_chunk() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0; 1024];
                let mut used = 0;
                while !request[..used].ends_with(b"\r\n\r\n") {
                    let n = stream.read(&mut request[used..]).await.unwrap();
                    assert!(n > 0);
                    used += n;
                }
                stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n").await.unwrap();
            }
        });
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(read_resource(response, 5).await.unwrap(), b"abcde");
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(
            read_resource(response, 4).await.unwrap_err().0,
            Status::PAYLOAD_TOO_LARGE
        );
        server.await.unwrap();
    }
}
