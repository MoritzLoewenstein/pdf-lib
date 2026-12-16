use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Form,
    extract::{Multipart, Path, Query},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::distributions::{Alphanumeric, DistString};
use sha2::Digest;

pub struct User {
    pub id: i64,
    pub email: String,
    pub admin: bool,
}
fn email(s: &str) -> Result<String> {
    let s = s.trim().to_ascii_lowercase();
    if s.len() > 254
        || s.contains(char::is_whitespace)
        || !s
            .split_once('@')
            .is_some_and(|(u, h)| !u.is_empty() && h.contains('.') && !h.contains('@'))
    {
        return Err(INVALID);
    }
    Ok(s)
}
async fn password(app: &App, raw: String, existing: Option<String>) -> Result<String> {
    if raw.len() > 512 || (existing.is_none() && raw.len() < 12) {
        return Err(Error(Status::BAD_REQUEST, "use a password of 12–512 bytes"));
    }
    let slot = app.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = slot.auth_slots.try_acquire().map_err(|_| LIMITED)?;
        let algo = Argon2::default();
        if let Some(hash) = existing {
            let parsed = PasswordHash::new(&hash).map_err(|_| DENIED)?;
            algo.verify_password(raw.as_bytes(), &parsed)
                .map_err(|_| DENIED)?;
            Ok(hash)
        } else {
            Ok(algo
                .hash_password(
                    raw.as_bytes(),
                    &SaltString::generate(&mut rand::rngs::OsRng),
                )
                .map_err(|_| INTERNAL)?
                .to_string())
        }
    })
    .await
    .map_err(|_| INTERNAL)?
}
pub async fn bootstrap(app: &App) -> Result<()> {
    if app
        .db()?
        .query_row("SELECT count(*) FROM users", [], |r| r.get::<_, i64>(0))?
        == 0
    {
        let email = email(&setting("INITIAL_EMAIL").ok_or(INVALID)?)?;
        let hash = password(app, setting("INITIAL_PASSWORD").ok_or(INVALID)?, None).await?;
        app.db()?.execute(
            "INSERT INTO users(email,password,admin) VALUES(?,?,1)",
            params![email, hash],
        )?;
    }
    Ok(())
}
fn cookie<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|v| {
            let (k, v) = v.trim().split_once('=')?;
            (k == name).then_some(v)
        })
}
fn set(app: &App, r: &mut Response, name: &str, value: &str, ttl: u32) {
    let secure = if app.base.starts_with("https:") {
        "; Secure"
    } else {
        ""
    };
    r.headers_mut().append(
        header::SET_COOKIE,
        format!("{name}={value}; HttpOnly; SameSite=Lax; Path=/; Max-Age={ttl}{secure}")
            .parse()
            .unwrap(),
    );
}
pub fn user(app: &App, h: &HeaderMap) -> Result<User> {
    let digest = app.hash("session", cookie(h, "pdf_session").ok_or(DENIED)?);
    app.db()?.query_row(
        "SELECT id,email,admin FROM users JOIN sessions ON owner=id WHERE token=? AND expires>unixepoch()",
        [digest], |r| Ok(User { id:r.get(0)?, email:r.get(1)?, admin:r.get(2)? }),
    ).optional()?.ok_or(DENIED)
}
struct RecoveryCodes(Vec<(String, String)>);
impl RecoveryCodes {
    async fn generate(app: &App) -> Result<Self> {
        let mut codes = Vec::new();
        for _ in 0..5 {
            let code = Alphanumeric.sample_string(&mut rand::rngs::OsRng, 22);
            let digest = password(app, code.clone(), None).await?;
            codes.push((code, digest));
        }
        Ok(Self(codes))
    }
    fn replace(self, tx: &rusqlite::Transaction<'_>, id: i64) -> Result<String> {
        tx.execute("UPDATE users SET codes_issued=1 WHERE id=?", [id])?;
        tx.execute("DELETE FROM recovery_codes WHERE owner=?", [id])?;
        let mut insert = tx.prepare("INSERT INTO recovery_codes(owner,digest) VALUES(?,?)")?;
        let mut codes = Vec::new();
        for (code, digest) in self.0 {
            insert.execute(params![id, digest])?;
            codes.push(code);
        }
        Ok(codes.join("\n"))
    }
}
async fn verify_code(app: &App, email: &str, code: &str) -> Result<String> {
    let hashes = app
        .db()?
        .prepare("SELECT digest FROM recovery_codes JOIN users ON users.id=owner WHERE email=?")?
        .query_map([email], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    for hash in hashes {
        match password(app, code.trim().to_owned(), Some(hash)).await {
            Err(Error(Status::FORBIDDEN, _)) => continue,
            result => return result,
        }
    }
    Err(DENIED)
}
fn login(app: &App, db: &Connection, id: i64, codes: Option<String>) -> Result<Response> {
    let mut r = match codes {
        Some(codes) => ui::once(
            "recovery codes",
            codes,
            "save these codes somewhere safe. each one resets your password once. you won’t see them again.",
        ),
        None => Redirect::to("/").into_response(),
    };
    let raw = token();
    db.execute(
        "INSERT INTO sessions VALUES(?,?,unixepoch()+43200)",
        params![app.hash("session", &raw), id],
    )?;
    set(app, &mut r, "pdf_session", &raw, 43200);
    Ok(r)
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Account {
    email: String,
    password: String,
    current: String,
    code: String,
}
pub async fn action(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    h: HeaderMap,
    Path(action): Path<String>,
    Form(f): Form<Account>,
) -> Result<Response> {
    let mut back = Redirect::to("/").into_response();
    app.limit(0, app.ip(peer, &h)?, (now() / 600 + 1) * 600, 30, None)?;
    match action.as_str() {
        "login" => {
            let record = app
                .db()?
                .query_row(
                    "SELECT id,password,codes_issued FROM users WHERE email=?",
                    [email(&f.email)?],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, bool>(2)?,
                        ))
                    },
                )
                .optional()?;
            let Some((id, hash, issued)) = record else {
                password(&app, token(), None).await?;
                return Ok(Redirect::to("/?error=login").into_response());
            };
            if password(&app, f.password, Some(hash.clone()))
                .await
                .is_err()
            {
                return Ok(Redirect::to("/?error=login").into_response());
            }
            let batch = if issued {
                None
            } else {
                Some(RecoveryCodes::generate(&app).await?)
            };
            let mut db = app.db()?;
            let tx = db.transaction()?;
            let issued: bool = tx
                .query_row(
                    "SELECT codes_issued FROM users WHERE id=? AND password=?",
                    params![id, hash],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or(DENIED)?;
            let codes = batch
                .filter(|_| !issued)
                .map(|b| b.replace(&tx, id))
                .transpose()?;
            let response = login(&app, &tx, id, codes)?;
            tx.commit()?;
            return Ok(response);
        }
        "logout" => {
            app.db()?.execute(
                "DELETE FROM sessions WHERE token=?",
                [app.hash("session", cookie(&h, "pdf_session").unwrap_or_default())],
            )?;
            set(&app, &mut back, "pdf_session", "", 0);
        }
        "invite" | "cancel" => {
            if !user(&app, &h)?.admin {
                return Err(DENIED);
            }
            let email = email(&f.email)?;
            if action == "cancel" {
                app.db()?
                    .execute("DELETE FROM invites WHERE email=?", [email])?;
            } else {
                let code = token();
                if app.db()?.execute(
                    "INSERT OR REPLACE INTO invites SELECT ?1,?2,unixepoch()+1209600
                     WHERE NOT EXISTS(SELECT 1 FROM users WHERE email=?1)",
                    params![email, app.hash("invite", &code)],
                )? == 0
                {
                    return Err(INVALID);
                }
                return Ok(ui::once(
                    "invite link",
                    format!("{}/#invite={code}", app.base),
                    "send this link privately to the invited email. it expires in 14 days.",
                ));
            }
        }
        "accept" | "reset" => {
            let email = email(&f.email)?;
            let used = if action == "reset" {
                Some(verify_code(&app, &email, &f.code).await?)
            } else {
                None
            };
            let hash = password(&app, f.password, None).await?;
            let batch = if action == "accept" {
                Some(RecoveryCodes::generate(&app).await?)
            } else {
                None
            };
            let mut db = app.db()?;
            let tx = db.transaction()?;
            let id = if action == "accept" {
                if tx.execute(
                    "DELETE FROM invites WHERE email=? AND token=? AND expires>unixepoch()",
                    params![email, app.hash("invite", &f.code)],
                )? != 1
                {
                    return Err(DENIED);
                }
                tx.execute(
                    "INSERT INTO users(email,password) VALUES(?,?)",
                    params![email, hash],
                )?;
                tx.last_insert_rowid()
            } else {
                let id: i64 = tx
                    .query_row(
                        "DELETE FROM recovery_codes
                     WHERE owner=(SELECT id FROM users WHERE email=?) AND digest=? RETURNING owner",
                        params![email, used],
                        |r| r.get(0),
                    )
                    .optional()?
                    .ok_or(DENIED)?;
                tx.execute("UPDATE users SET password=? WHERE id=?", params![hash, id])?;
                id
            };
            tx.execute("DELETE FROM sessions WHERE owner=?", [id])?;
            let codes = batch.map(|b| b.replace(&tx, id)).transpose()?;
            let response = login(&app, &tx, id, codes)?;
            tx.commit()?;
            return Ok(response);
        }
        "password" | "recovery" => {
            let id = user(&app, &h)?.id;
            let hash = app
                .db()?
                .query_row("SELECT password FROM users WHERE id=?", [id], |r| r.get(0))?;
            let old = password(&app, f.current, Some(hash)).await?;
            if action == "recovery" {
                let batch = RecoveryCodes::generate(&app).await?;
                if user(&app, &h)?.id != id {
                    return Err(DENIED);
                }
                let mut db = app.db()?;
                let tx = db.transaction()?;
                if !tx
                    .prepare("SELECT 1 FROM users WHERE id=? AND password=?")?
                    .exists(params![id, old])?
                {
                    return Err(DENIED);
                }
                let codes = batch.replace(&tx, id)?;
                tx.commit()?;
                return Ok(codes.into_response());
            }
            let hash = password(&app, f.password, None).await?;
            let mut db = app.db()?;
            let tx = db.transaction()?;
            if tx.execute(
                "UPDATE users SET password=? WHERE id=? AND password=?",
                params![hash, id, old],
            )? != 1
            {
                return Err(DENIED);
            }
            tx.execute("DELETE FROM sessions WHERE owner=?", [id])?;
            tx.commit()?;
        }
        _ => return Err(INVALID),
    }
    Ok(back)
}

pub async fn google(State(app): State<App>) -> Result<Response> {
    let (client, _) = app.google.as_ref().ok_or(DENIED)?;
    let state = token();
    let verifier = token();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = url::Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", client.as_str()),
        ("redirect_uri", &format!("{}/google/callback", app.base)),
        ("response_type", "code"),
        ("scope", "openid email"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    let mut r = Redirect::to(url.as_str()).into_response();
    set(
        &app,
        &mut r,
        "pdf_oauth",
        &format!("{state}.{verifier}"),
        600,
    );
    Ok(r)
}
#[derive(Deserialize)]
pub struct Callback {
    state: String,
    code: String,
}
#[derive(Deserialize)]
struct Access {
    access_token: String,
}
#[derive(Deserialize)]
struct Identity {
    sub: String,
    email: String,
    email_verified: bool,
    hd: Option<String>,
}
pub async fn callback(
    State(app): State<App>,
    h: HeaderMap,
    Query(q): Query<Callback>,
) -> Result<Response> {
    let (client, secret) = app.google.as_ref().ok_or(DENIED)?;
    let (state, verifier) = cookie(&h, "pdf_oauth")
        .and_then(|s| s.split_once('.'))
        .ok_or(DENIED)?;
    if state != q.state {
        return Err(DENIED);
    }
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| INTERNAL)?;
    let access = http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client.as_str()),
            ("client_secret", secret),
            ("grant_type", "authorization_code"),
            ("code", &q.code),
            ("code_verifier", verifier),
            ("redirect_uri", &format!("{}/google/callback", app.base)),
        ])
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| DENIED)?
        .json::<Access>()
        .await
        .map_err(|_| DENIED)?;
    let identity = http
        .get("https://openidconnect.googleapis.com/v1/userinfo")
        .bearer_auth(access.access_token)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| DENIED)?
        .json::<Identity>()
        .await
        .map_err(|_| DENIED)?;
    let email = email(&identity.email)?;
    if !identity.email_verified || (!email.ends_with("@gmail.com") && identity.hd.is_none()) {
        return Err(DENIED);
    }
    let db = app.db()?;
    let id = db.query_row(
        "UPDATE users SET google_id=?1 WHERE email=?2 AND (google_id IS NULL OR google_id=?1) RETURNING id",
        params![identity.sub,email], |r| r.get(0),
    ).optional()?.ok_or(DENIED)?;
    let mut r = login(&app, &db, id, None)?;
    set(&app, &mut r, "pdf_oauth", "", 0);
    Ok(r)
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Key {
    id: i64,
    prefix: String,
    title: String,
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
    action: String,
    name: String,
}
fn origins(input: &str, https: bool) -> Result<String> {
    let mut list = vec![];
    for value in input.split_whitespace() {
        let o = origin(value)?;
        if list.len() >= 32 || (https && !o.starts_with("https:")) {
            return Err(INVALID);
        }
        list.push(o)
    }
    Ok(list.join(" "))
}
pub async fn key(State(app): State<App>, h: HeaderMap, Form(k): Form<Key>) -> Result<Response> {
    let u = user(&app, &h)?;
    let db = app.db()?;
    match k.action.as_str() {
        "rotate" => {
            let key = format!("pdf_{}", token());
            // A resubmitted form or stale tab must not replace the new key again.
            if db.execute(
                "UPDATE keys SET digest=?,prefix=? WHERE id=? AND owner=? AND prefix=?",
                params![app.hash("api", &key), &key[..12], k.id, u.id, k.prefix],
            )? == 0
            {
                return Err(DENIED);
            }
            return Ok(ui::once(
                "api key rotated",
                key,
                "copy the new key now. it won’t be shown again. the previous key no longer works.",
            ));
        }
        "revoke" => {
            db.execute(
                "DELETE FROM keys WHERE id=? AND owner=?",
                params![k.id, u.id],
            )?;
        }
        "remove" => {
            db.execute(
                "DELETE FROM files WHERE name=? AND key_id IN (SELECT id FROM keys WHERE id=? AND owner=?)",
                params![k.name,k.id,u.id],
            )?;
        }
        "create" | "update" => {
            let title = k.title.trim();
            if title.is_empty()
                || title.len() > 80
                || !(1..=10_000_000).contains(&k.total_quota)
                || !(1..=k.total_quota).contains(&k.quota)
                || !(1..=20).contains(&k.worker_seconds)
                || !(1..=15).contains(&k.fetch_seconds)
                || !(1..=16).contains(&k.fetch_mib)
                || !(1..=256).contains(&k.file_limit)
                || !(1..=32).contains(&k.total_mib)
                || !matches!(k.period.as_str(), "day" | "week" | "month")
            {
                return Err(INVALID);
            }
            let resources = origins(&k.resources, true)?;
            let origins = origins(&k.origins, false)?;
            if k.action == "update" {
                if db.execute(
                    "UPDATE keys SET title=?,origins=?,resources=?,quota=?,total_quota=?,period=?,worker_seconds=?,fetch_seconds=?,fetch_mib=?,file_limit=?,total_mib=? WHERE id=? AND owner=?",
                    params![title,origins,resources,k.quota,k.total_quota,k.period,k.worker_seconds,k.fetch_seconds,k.fetch_mib,k.file_limit,k.total_mib,k.id,u.id],
                )? == 0 { return Err(DENIED); }
                return Ok(
                    Redirect::to(&format!("/keys/{}?saved#key-settings", k.id)).into_response()
                );
            } else {
                let key = format!("pdf_{}", token());
                db.execute(
                    "INSERT INTO keys(owner,title,digest,prefix,origins,resources,quota,total_quota,period,worker_seconds,fetch_seconds,fetch_mib,file_limit,total_mib)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    params![
                        u.id,
                        title,
                        app.hash("api", &key),
                        &key[..12],
                        origins,
                        resources,
                        k.quota,
                        k.total_quota,
                        k.period,k.worker_seconds,k.fetch_seconds,k.fetch_mib,k.file_limit,k.total_mib
                    ],
                )?;
                return Ok(ui::created_key(&app.base, key));
            }
        }
        _ => return Err(INVALID),
    }
    Ok(Redirect::to("/").into_response())
}
pub async fn file(State(app): State<App>, h: HeaderMap, mut body: Multipart) -> Result<Redirect> {
    let u = user(&app, &h)?;
    let mut id = 0i64;
    let mut name = String::new();
    let mut bytes = None;
    while let Some(f) = body.next_field().await.map_err(|_| INVALID)? {
        match f.name() {
            Some("id") => {
                id = f
                    .text()
                    .await
                    .map_err(|_| INVALID)?
                    .parse()
                    .map_err(|_| INVALID)?
            }
            Some("name") => name = f.text().await.map_err(|_| INVALID)?,
            Some("file") => bytes = Some(f.bytes().await.map_err(|_| INVALID)?),
            _ => return Err(INVALID),
        }
    }
    let bytes = bytes.filter(|b| !b.is_empty()).ok_or(INVALID)?;
    if name.len() > 96
        || !name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(INVALID);
    }
    if app.db()?.execute(
        "INSERT OR REPLACE INTO files SELECT ?1,?2,?3
         WHERE EXISTS(SELECT 1 FROM keys WHERE id=?1 AND owner=?4)
         AND (SELECT coalesce(sum(length(data)),0) FROM files WHERE key_id=?1 AND name<>?2)
             + length(?3)<=33554432",
        params![id, name, bytes.as_ref(), u.id],
    )? == 0
    {
        return Err(DENIED);
    }
    Ok(Redirect::to("/"))
}
