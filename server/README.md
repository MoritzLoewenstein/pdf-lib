# PDF render service

The Axum server serves a Leptos dashboard at `/` and accepts [pdf-lib multipart requests](../README.md#generate-typst-for-a-separate-compiler) at `POST /v1/render`. Tokio schedules native Typst child processes. Neither binary needs Node, a browser, a WASM runtime or a system font installation.

## Run with Docker Compose

From the repository root, create a private `data` directory owned by the user running the container. Compose uses UID and GID 1000 by default. Set `PDF_UID` and `PDF_GID` to match the directory owner if different. Compose refuses to create a missing bind mount so Docker cannot silently create a root-owned directory.

```sh
umask 077
mkdir -p ./data
docker compose up --build -d
```

Before starting, set `PUBLIC_ORIGIN`, `SERVER_SECRET`, `INITIAL_EMAIL` and `INITIAL_PASSWORD` in the environment or a private `.env` file beside `docker-compose.yml`. For a local instance use `PUBLIC_ORIGIN=http://localhost:8080`. Generate `SERVER_SECRET` once with `openssl rand -hex 32` and keep it in a secret manager. After setup remove the initial credentials and run `docker compose up -d` again. Compose publishes the service on host loopback port `8080` (override with `PDF_PORT`). For production, use your public HTTPS origin and proxy requests to this port.

The container runs with a read-only root filesystem. The only application data mount is `./data:/app/data`. Point host-side Litestream at **`./data/db.sqlite`** (use its absolute host path in the Litestream service). SQLite's WAL and shared-memory files stay beside it. Compose does not run Litestream. Stop the server before restoring the database and reuse the original `SERVER_SECRET`.

## Run without Docker

From the repository root, with Rust 1.93, a C toolchain and access to the pinned Typst fork. The server build uses the repository's Node.js and pnpm versions to bundle Shiki for the dashboard. The running service needs neither.

```sh
pnpm install --frozen-lockfile
CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=32 CARGO_PROFILE_RELEASE_OPT_LEVEL=2 \
  cargo build --release --locked --manifest-path typst/wasm/Cargo.toml --example pdf-worker -j1
cargo build --release --locked --manifest-path server/Cargo.toml
umask 077
server/target/release/pdf-server
```

Supply these environment variables to the last command through your process manager. There is no `.env` loader.

| Name                                       | Value                                                                                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                            | Required, e.g. `https://render.example.com`. Loopback HTTP is accepted for local development.                                                                     |
| `SERVER_SECRET`                            | Required, stable random secret (generate 32 random bytes, hex encoded). Changing it invalidates keys, sessions, invites, recovery codes and active quota buckets. |
| `INITIAL_EMAIL`, `INITIAL_PASSWORD`        | Required for an empty database. Use a unique password of 12–512 bytes. Remove both after first start.                                                             |
| `DATABASE`                                 | SQLite path, default `pdf.db`. Keep its directory private and writable, including WAL files.                                                                      |
| `BIND`, `PORT`                             | Default `127.0.0.1`, `8080`. Terminate HTTPS upstream. `GET /health` is a liveness check.                                                                         |
| `TRUSTED_PROXY`                            | Optional single peer IP. Only this peer must overwrite `X-Real-IP` with the client IP; otherwise the service uses the TCP peer.                                   |
| `WORKER_PATH`                              | Defaults to `typst/wasm/target/release/examples/pdf-worker`. Ship both binaries together.                                                                         |
| `WORKERS`, `REUSE_WORKERS`                 | Default `2`, `false`. See results below.                                                                                                                          |
| `METRICS_TOKEN`                            | Optional independent random secret of at least 32 characters. Enables bearer-authenticated `GET /metrics`.                                                        |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional OAuth web client. Register exactly `PUBLIC_ORIGIN/google/callback` with Google.                                                                          |

At first password login or invitation acceptance, copy or download the five single-use recovery codes and store them offline. The server keeps only Argon2 hashes. Resetting a password consumes one code and invalidates existing sessions. **settings → security** shows the remaining count. Enter your current password to replace all five. Closing settings dismisses the new codes. Changing your password signs out all sessions without replacing unused codes.

The admin can share single-use invitation links privately under **settings → admin**. Links expire after 14 days; there is no mailer or open registration. Each invited user sets a password, receives recovery codes and manages their own keys. Google sign-in links an existing matching verified Gmail or Workspace account on first use and checks its Google subject thereafter.

## Each API key owns its permissions and files

Create a key and copy its bearer token once. Allowed origins restrict requests with a browser `Origin` header. An empty list accepts only callers without `Origin`. **CORS cannot keep a browser key private**: a non-browser caller can omit or supply that header. Use a backend for private keys. The preflight carries no bearer token; the POST enforces the key's policy.

Choose **rotate key** on the key detail page to replace the token while keeping settings, saved files, metrics and current quota usage. The previous token stops authenticating new requests immediately. Copy the replacement when it appears and update every caller. If you lose it, rotate again from the refreshed detail page.

Resource origins are a separate list of HTTPS origins the server may fetch. Only authorize dedicated public asset hosts. The worker validates the whole manifest before downloads. The server pins a public IPv4 address, disables redirects and forwards no cookies or authorization headers. Set network-level egress controls as well.

Create a key or open its details to configure these limits. Existing keys keep their settings and receive the defaults for new limits on upgrade.

| Limit                                     | Default       | Allowed range                                                  |
| ----------------------------------------- | ------------- | -------------------------------------------------------------- |
| Requests per IP                           | 100 per day   | 1–10,000,000 per day, week or month                            |
| Total requests per key across all IPs     | 5,000 per day | At least the per-IP limit, up to 10,000,000 in the same period |
| Typst validation and compilation combined | 10 seconds    | 1–20 seconds                                                   |
| Each URL, from DNS through the last byte  | 5 seconds     | 1–15 seconds                                                   |
| Each URL response                         | 8 MiB         | 1–16 MiB                                                       |
| Files per render                          | 32            | 1–256                                                          |
| Combined file size per render             | 32 MiB        | 1–32 MiB                                                       |

Both request limits share one UTC period. Reaching either returns HTTP 429 without consuming the other quota. Existing keys start with a total of 5,000 or their current per-IP limit, whichever is higher. Total counting starts at upgrade; existing per-IP counts stay in effect.

Uploaded images and fonts, referenced saved files and URL downloads share the two per-render file limits. The manifest, Typst source, direct document tree, computations and built-in fonts do not count. The worker accepts at most 32 saved files and URL downloads combined, even if the key allows more uploads.

The experimental `direct: true` client sends `document.json` instead of `main.typ` and `computations.json` for supported documents. The manifest and asset fields stay the same. Deploy the server and worker from the same revision as the client because the document tree format is experimental.

The 25-second request deadline includes upload, queueing, fetches and worker time. Fetches run sequentially and do not consume the worker time budget. Hard caps are 24 MiB multipart input and 32 MiB PDF output. A full queue returns 503, exceeding the key's file limits returns 413, an invalid document or missing file 422, and a timeout 504.

For HTTP 422, branch on the JSON `code`. The `message` gives a suggested fix without echoing the document, resource URLs or raw compiler output. Other status codes may return plain text.

| Code                  | What to check                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `invalid-manifest`    | Manifest version, preset and resource origins                                                                 |
| `invalid-resource`    | Saved filenames, downloads and font data                                                                      |
| `missing-font-family` | Registered families and aliases. The worker rejects unknown families instead of silently substituting a font. |
| `horizontal-overflow` | Available width, including space for unbreakable text in table cells                                          |
| `vertical-overflow`   | Heights of dedicated pages, boxes, grid rows and decorations                                                  |
| `invalid-document`    | Other compilation errors, including invalid source or measurement inputs                                      |

Deploy the worker and server together. The worker sends a failure code in place of the normal resource list or PDF when it rejects a job.

Open **Files** to upload a font or logo (8 MiB including form overhead, 32 MiB stored per key). Use `keyFile('logo.png')` in the client. The server resolves names using the authenticated key ID. Replacing a name affects future renders; revoking the key deletes its files and dashboard totals. Treat all saved assets as readable by anyone with the key.

## Retention and operations

- The service does not write render bodies, downloaded resources, computed data or PDFs to disk. The default worker exits after each render. This is not a certified zero-retention deployment. Disable proxy body spooling, sensitive logs, swap and core dumps; account for backups and third-party CDN logs. Run under an unprivileged account with OS-level sandboxing and memory, process and network limits before public exposure. A child process with a cleared environment and Linux memory limit (1 GiB virtual address space) is not a complete sandbox.
- Quotas count authorized attempts, including failed renders. Windows reset at UTC midnight, Monday or the first of the month. An HMAC of key ID, window end and IP identifies each counter. Raw IPs are not stored. Account actions have a separate 30 per IP per 10 minutes limit. Cleanup runs at startup and every minute.
- SQLite persists account and key configuration, password hashes, token digests, explicitly saved files, quota counters and 90 days of daily totals per key and status. Daily metrics expire at startup and after UTC midnight.
- For 14 UTC days, two histograms count successful renders per key and day: elapsed milliseconds (including upload, queueing and downloads) and final PDF size rounded to the nearest decimal kilobyte (1,000 bytes). The chart shows daily nearest-rank percentiles (p100 is the maximum). Each p95 card ranks all recorded successes in its window. Historical totals cannot supply missing percentile data.
- The dashboard uses a separate read-only SQLite connection with WAL on disk. Its query cost scales with the number of distinct buckets in the selected keys and days. The in-memory test server shares one connection.
- Use the OpenTelemetry Collector's Prometheus receiver with `metrics_path: /metrics` and `authorization: {type: Bearer, credentials_file: /run/secrets/pdf-metrics}`. Process-wide counters cover requests, errors, throttles, time and bytes; gauges report configured and active workers. No user, key or IP labels. These counters reset on restart.

## Two warm workers led on changing reports

Use `node server/check.mjs --bench --direct` to compare source and direct rendering over HTTP with two reusable workers. Add `--no-cache` to start a fresh worker for each PDF. This includes process startup and font loading in the timings.

Run `pnpm build`, `node server/check.mjs` and `node server/check.mjs --bench` after building both binaries. The check starts an isolated in-memory service on port 18788. The benchmark sends one key's 80-row statements in 20 batches of three simultaneous HTTP requests per case after three warm-ups. It measures through PDF receipt, excluding `toFormData()`. The changing case varies only the statement heading. One Linux run on two vCPUs, no external downloads or TLS:

| Slots | Reuse | Identical PDFs/s | Changed PDFs/s | Changed p50 / p95 (ms) |
| ----: | :---: | ---------------: | -------------: | ---------------------: |
|     1 |  no   |             12.9 |           12.3 |              160 / 252 |
|     2 |  no   |             16.8 |           19.0 |               88 / 168 |
|     4 |  no   |             21.6 |           23.2 |              116 / 140 |
|     1 |  yes  |             59.7 |           38.4 |                49 / 89 |
|     2 |  yes  |            102.6 |           62.6 |                31 / 54 |
|     4 |  yes  |             99.4 |           49.3 |               46 / 113 |

Four slots used at most three processes at once in this workload. These results combine process startup, font loading and Typst cache effects. They do not isolate incremental compilation or predict mixed-key traffic. `REUSE_WORKERS=true` prefers the key's slot, spills to idle slots and replaces the process on key changes, failures or after 100 jobs. A minute sweep retires workers idle for at least a minute. Warm workers can retain document data in memory between jobs; leave reuse off for sensitive reports.
