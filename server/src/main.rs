mod account;
mod metrics;
mod render;
mod ui;
use axum::{
    Router,
    extract::{ConnectInfo, DefaultBodyLimit, Request, State},
    http::{HeaderMap, StatusCode as Status, header},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use hmac::{Hmac, Mac};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use sha2::Sha256;
use std::{
    env,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use time::OffsetDateTime;
use tokio::sync::Semaphore;

type App = Arc<Service>;
type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
struct Error(Status, &'static str);
const INVALID: Error = Error(Status::BAD_REQUEST, "Invalid input");
const DENIED: Error = Error(Status::FORBIDDEN, "Access denied");
const INTERNAL: Error = Error(Status::INTERNAL_SERVER_ERROR, "Service error");
const LIMITED: Error = Error(Status::TOO_MANY_REQUESTS, "Request limit reached");
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        INTERNAL
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, self.1).into_response()
    }
}
struct Service {
    db: Mutex<Connection>,
    dashboard: Option<Mutex<Connection>>,
    secret: String,
    base: String,
    metrics_token: Option<String>,
    google: Option<(String, String)>,
    auth_slots: Semaphore,
    pool: render::Pool,
    proxy: Option<IpAddr>,
}
fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}
fn token() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}
fn setting(key: &str) -> Option<String> {
    env::var(key).ok().filter(|s| !s.is_empty())
}
fn origin(value: &str) -> Result<String> {
    let u = url::Url::parse(value).map_err(|_| INVALID)?;
    if (u.scheme() != "https"
        && !(u.scheme() == "http"
            && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
        || u.as_str() != format!("{}/", u.origin().ascii_serialization())
    {
        return Err(INVALID);
    }
    Ok(u.origin().ascii_serialization())
}
fn window(period: &str, t: OffsetDateTime) -> i64 {
    let day = t.date();
    let last = match period {
        "week" => day + time::Duration::days(6 - day.weekday().number_days_from_monday() as i64),
        "month" => day.replace_day(day.month().length(day.year())).unwrap(),
        _ => day,
    };
    last.midnight().assume_utc().unix_timestamp() + 86400
}
impl Service {
    fn db(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| INTERNAL)
    }
    fn hash(&self, purpose: &str, value: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.secret.as_bytes()).unwrap();
        mac.update(purpose.as_bytes());
        mac.update(&[0]);
        mac.update(value.as_bytes());
        hex::encode(mac.finalize().into_bytes())
    }
    fn ip(&self, peer: SocketAddr, h: &HeaderMap) -> Result<IpAddr> {
        let ip = peer.ip().to_canonical();
        if self.proxy == Some(ip) {
            return h
                .get("x-real-ip")
                .and_then(|v| v.to_str().ok()?.parse::<IpAddr>().ok())
                .map(|ip| ip.to_canonical())
                .ok_or(DENIED);
        }
        Ok(ip)
    }
    fn limit(
        &self,
        key: i64,
        ip: IpAddr,
        expires: i64,
        quota: i64,
        total: Option<i64>,
    ) -> Result<()> {
        let mut db = self.db()?;
        let tx = db.transaction()?;
        let charge = |bucket: String, max: i64| -> Result<()> {
            if tx.execute(
                "INSERT INTO limits VALUES(?1,1,?2)
                 ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<?3",
                params![bucket, expires, max],
            )? == 0
            {
                return Err(LIMITED);
            }
            Ok(())
        };
        if let Some(max) = total {
            charge(self.hash("total", &format!("{key}:{expires}")), max)?;
        }
        // A per-IP rejection rolls back the shared charge too.
        charge(self.hash("limit", &format!("{key}:{expires}:{ip}")), quota)?;
        tx.commit()?;
        Ok(())
    }
    fn clean(&self) -> Result<()> {
        self.db()?.execute_batch(
            "DELETE FROM limits WHERE expires<=unixepoch();
             DELETE FROM invites WHERE expires<=unixepoch();
             DELETE FROM sessions WHERE expires<=unixepoch();",
        )?;
        Ok(())
    }
    fn clean_metrics(&self) -> Result<()> {
        self.db()?.execute_batch(
            "DELETE FROM render_times WHERE day<unixepoch()/86400-13;
             DELETE FROM pdf_sizes WHERE day<unixepoch()/86400-13;
             DELETE FROM usage WHERE day<unixepoch()/86400-89;",
        )?;
        Ok(())
    }
}
async fn headers(State(app): State<App>, req: Request, next: Next) -> Response {
    if req.method() == "POST"
        && req.uri().path() != "/v1/render"
        && req
            .headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            != Some(app.base.as_str())
    {
        return DENIED.into_response();
    }
    let mut r = next.run(req).await;
    for (k, v) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        ),
    ] {
        r.headers_mut().insert(k, v.parse().unwrap());
    }
    r
}
#[tokio::main]
async fn main() {
    let base = origin(&env::var("PUBLIC_ORIGIN").expect("PUBLIC_ORIGIN"))
        .expect("Set canonical PUBLIC_ORIGIN");
    let secret = setting("SERVER_SECRET")
        .filter(|s| s.len() >= 32)
        .expect("SERVER_SECRET requires at least 32 random bytes");
    let db = Connection::open(setting("DATABASE").unwrap_or("pdf.db".into())).expect("database");
    db.execute_batch(include_str!("schema.sql"))
        .expect("schema");
    if !db
        .prepare("SELECT 1 FROM pragma_table_info('keys') WHERE name='worker_seconds'")
        .unwrap()
        .exists([])
        .unwrap()
    {
        db.execute_batch(
            "BEGIN;
            ALTER TABLE keys ADD COLUMN worker_seconds INTEGER NOT NULL DEFAULT 10;
            ALTER TABLE keys ADD COLUMN fetch_seconds INTEGER NOT NULL DEFAULT 5;
            ALTER TABLE keys ADD COLUMN fetch_mib INTEGER NOT NULL DEFAULT 8;
            COMMIT;",
        )
        .expect("upgrade key limits");
    }
    if !db
        .prepare("SELECT 1 FROM pragma_table_info('keys') WHERE name='file_limit'")
        .unwrap()
        .exists([])
        .unwrap()
    {
        db.execute_batch(
            "BEGIN;
            ALTER TABLE keys ADD COLUMN file_limit INTEGER NOT NULL DEFAULT 32;
            ALTER TABLE keys ADD COLUMN total_mib INTEGER NOT NULL DEFAULT 32;
            COMMIT;",
        )
        .expect("upgrade file limits");
    }
    if !db
        .prepare("SELECT 1 FROM pragma_table_info('keys') WHERE name='total_quota'")
        .unwrap()
        .exists([])
        .unwrap()
    {
        db.execute_batch(
            "BEGIN;
            ALTER TABLE keys ADD COLUMN total_quota INTEGER NOT NULL DEFAULT 5000;
            UPDATE keys SET total_quota=quota WHERE quota>total_quota;
            COMMIT;",
        )
        .expect("upgrade total request limits");
    }
    // A private in-memory database has no second connection. File-backed readers use WAL.
    let dashboard = db.path().filter(|p| !p.is_empty()).map(|path| {
        Mutex::new(
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .expect("dashboard reader"),
        )
    });
    let app = Arc::new(Service {
        db: Mutex::new(db),
        dashboard,
        base,
        secret,
        auth_slots: Semaphore::new(2),
        pool: render::Pool::new(),
        google: setting("GOOGLE_CLIENT_ID").zip(setting("GOOGLE_CLIENT_SECRET")),
        metrics_token: setting("METRICS_TOKEN").filter(|s| s.len() >= 32),
        proxy: setting("TRUSTED_PROXY").map(|s| s.parse().expect("TRUSTED_PROXY must be one IP")),
    });
    account::bootstrap(&app)
        .await
        .expect("Set INITIAL_EMAIL and INITIAL_PASSWORD (12+ characters) on first launch");
    app.clean().unwrap();
    let mut cleaned_day = now() / 86400;
    app.clean_metrics().unwrap();
    let cleaner = app.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            cleaner.pool.retire_idle();
            if cleaner.clean().is_err() {
                eprintln!("Database cleanup failed")
            }
            let day = now() / 86400;
            if day != cleaned_day {
                match cleaner.clean_metrics() {
                    Ok(()) => cleaned_day = day,
                    Err(_) => eprintln!("Metrics cleanup failed"),
                }
            }
        }
    });
    let routes = Router::new()
        .route("/", get(ui::home))
        .route(
            "/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    include_str!("style.css"),
                )
            }),
        )
        .route(
            "/controls.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    include_str!("controls.js"),
                )
            }),
        )
        .route(
            "/highlight.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    include_str!(concat!(env!("OUT_DIR"), "/highlight.js")),
                )
            }),
        )
        .route("/account/{action}", post(account::action))
        .route("/google", get(account::google))
        .route("/google/callback", get(account::callback))
        .route("/keys", post(account::key))
        .route("/keys/{id}", get(ui::home))
        .route(
            "/files",
            post(account::file).layer(DefaultBodyLimit::max(8 << 20)),
        )
        .route(
            "/v1/render",
            post(render::render)
                .options(render::preflight)
                .layer(DefaultBodyLimit::max(24 << 20)),
        )
        .route("/metrics", get(render::metrics))
        .route("/health", get(|| async { "ok" }))
        .layer(middleware::from_fn_with_state(app.clone(), headers))
        .with_state(app);
    let addr = format!(
        "{}:{}",
        setting("BIND").unwrap_or("127.0.0.1".into()),
        setting("PORT").unwrap_or("8080".into())
    );
    let tcp = tokio::net::TcpListener::bind(addr).await.unwrap();
    axum::serve(
        tcp,
        routes.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::{Date, Month};

    #[test]
    fn utc_calendar_windows() {
        let feb = |day| {
            Date::from_calendar_date(2024, Month::February, day)
                .unwrap()
                .midnight()
                .assume_utc()
        };
        let sunday = feb(25) + time::Duration::seconds(86399);
        assert_eq!(window("day", sunday), feb(26).unix_timestamp());
        assert_eq!(window("week", sunday), feb(26).unix_timestamp());
        assert_eq!(
            window("week", feb(26)),
            feb(26).unix_timestamp() + 7 * 86400
        );
        assert_eq!(window("month", feb(1)), feb(29).unix_timestamp() + 86400);
    }
}
