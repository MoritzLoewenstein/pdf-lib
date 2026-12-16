use super::{App, HeaderMap, Result, State, account, now};
use axum::{
    http::Uri,
    response::{Html, IntoResponse, Response},
};
use leptos::prelude::*;
use time::OffsetDateTime;

fn page(content: impl IntoView) -> Response {
    let html = view! {
        <html lang="en">
            <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width,initial-scale=1" />
                <title>"pdf-lib / render console"</title>
                <link rel="stylesheet" href="/style.css" />
                <script defer src="/controls.js"></script>
            </head>
            <body>{content}</body>
        </html>
    }
    .to_html();
    Html(format!("<!doctype html>{html}")).into_response()
}
fn brand() -> impl IntoView {
    view! {
        <a class="brand" href="/">
            <i aria-hidden="true"></i>
            "pdf-lib"
            <span>"/ render console"</span>
        </a>
    }
}
pub fn once(title: &'static str, value: String, message: &'static str) -> Response {
    let multiline = value.contains('\n');
    page(view! {
        <main class="small">
            {brand()}<section>
                <h1>{title}</h1>
                <p>{message}</p>
                <code id="secret">{value}</code>
                <div class="row secret-actions">
                    <button data-copy="secret">"copy"</button>
                    {multiline.then(|| view! { <button id="download-codes">"download"</button> })}
                    <a class="btn solid" href="/">
                        "dashboard →"
                    </a>
                </div>
            </section>
        </main>
    })
}
pub fn created_key(base: &str, key: String) -> Response {
    let code = example_code(base, &Key::default(), Some(&key));
    page(view! {
        <main class="created-key">
            {brand()}
            <section>
                <h1>"api key"</h1>
                <p>"copy this key now. only its prefix will be shown again."</p>
                <code id="secret">{key}</code>
                <div class="row secret-actions">
                    <button data-copy="secret">"copy key"</button>
                    <a class="btn solid" href="/">"dashboard →"</a>
                </div>
                <hr />
                <h2>"hello world"</h2>
                <p>"this example contains your live key. run it on the server only."</p>
                {example_panel(code, "replace the key with an environment variable before committing.")}
            </section>
        </main>
    })
}
fn email() -> impl IntoView {
    view! {
        <label>
            "email"
            <input
                type="email"
                name="email"
                placeholder="you@example.com"
                autocomplete="email"
                required
            />
        </label>
    }
}
fn password() -> impl IntoView {
    view! {
        <label>
            "new password"
            <input
                type="password"
                name="password"
                autocomplete="new-password"
                minlength="12"
                placeholder="at least 12 characters"
                required
            />
        </label>
    }
}
fn current() -> impl IntoView {
    view! {
        <label>
            "current password"
            <input type="password" name="current" autocomplete="current-password" required />
        </label>
    }
}
fn login(google: bool, error: bool) -> Response {
    page(view! {
        <main class="small">
            {brand()} <section id="login">
                <h1>"log in"</h1>
                {error
                    .then(|| {
                        view! {
                            <p class="alert">"check your email and password and try again."</p>
                        }
                    })}
                <form action="/account/login" method="post">
                    {email()}
                    <label>
                        "password"
                        <input
                            type="password"
                            name="password"
                            placeholder="••••••••••••"
                            autocomplete="current-password"
                            required
                        />
                    </label>
                    <button class="solid">"log in →"</button>
                </form>
                {google
                    .then(|| {
                        view! {
                            <a class="btn google" href="/google">
                                "continue with google"
                            </a>
                        }
                    })}
                <button data-open="recover" class="link">
                    "forgot password?"
                </button>
            </section>
            <dialog id="recover">
                {close()}<h2>"account recovery"</h2><form method="post" action="/account/reset">
                    {email()}
                    <label>
                        "single-use recovery code"
                        <input type="password" name="code" autocomplete="off" required />
                    </label>
                    {password()}
                    <button class="solid">"reset password"</button>
                </form>
            </dialog> <section id="accept" hidden>
                <h1>"accept invitation"</h1>
                <form action="/account/accept" method="post">
                    <input type="hidden" name="code" />
                    {email()}
                    {password()}
                    <button class="solid">"set up account"</button>
                </form>
            </section> <footer>"private console · invitation only"</footer>
        </main>
    })
}
fn close() -> impl IntoView {
    view! {
        <form method="dialog" class="close">
            <button aria-label="close">"×"</button>
        </form>
    }
}
fn settings(u: account::User, invites: Vec<String>, remaining: i64) -> impl IntoView {
    view! {
        <dialog id="settings" aria-label="settings">
            <header>
                <div role="tablist" aria-label="settings sections">
                    {["account", "security", "admin"]
                        .into_iter()
                        .take(if u.admin { 3 } else { 2 })
                        .map(|tab| {
                            view! {
                                <button
                                    id=format!("tab-{tab}")
                                    role="tab"
                                    aria-controls=tab
                                    aria-selected=if tab == "account" { "true" } else { "false" }
                                    tabindex=if tab == "account" { 0 } else { -1 }
                                >
                                    {tab}
                                </button>
                            }
                        })
                        .collect_view()}
                </div>
                {close()}
            </header>
            <div role="tabpanel" id="account" aria-labelledby="tab-account" tabindex="0">
                <label>
                    "email (readonly)"<input type="text" readonly disabled value=u.email />
                </label>
                <label>
                    "role (readonly)"
                    <input
                        type="text"
                        readonly
                        disabled
                        value=if u.admin { "admin" } else { "user" }
                    />
                </label>
            </div>
            <div role="tabpanel" id="security" aria-labelledby="tab-security" tabindex="0" hidden>
                <h3>"recovery codes"</h3>
                <p>
                    "use a recovery code if you lose access to your account. each code can only be used once."
                </p>
                <p id="remaining">{format!("{remaining} recovery codes left.")}</p>
                <form id="regenerate" action="/account/recovery" method="post">
                    {current()}
                    <p role="alert" hidden></p>
                    <button>"regenerate recovery codes"</button>
                </form>
                <div id="new-codes" hidden>
                    <p>"save these codes in a safe place now. they won’t be shown again."</p>
                    <code id="secret"></code>
                    <div class="actions">
                        <button data-copy="secret">"copy"</button>
                        <button id="download-codes">"download"</button>
                    </div>
                </div>
                <hr />
                <h3>"change password"</h3>
                <p>"signs out all sessions. unused recovery codes remain valid."</p>
                <form action="/account/password" method="post">
                    {current()}
                    {password()}
                    <button>"update password"</button>
                </form>
            </div>
            {u
                .admin
                .then(|| {
                    view! {
                        <div
                            role="tabpanel"
                            id="admin"
                            aria-labelledby="tab-admin"
                            tabindex="0"
                            hidden
                        >
                            <h3>"invitations"</h3>
                            <p>
                                "invitations expire after 14 days. share the link yourself. each user has a separate dashboard."
                            </p>
                            <form action="/account/invite" method="post">
                                {email()}
                                <button class="solid">"create invite link"</button>
                            </form>
                            <hr />
                            <h3>"open invitations"</h3>
                            {invites.is_empty().then_some("no pending invitations.")}
                            {invites
                                .into_iter()
                                .map(|e| {
                                    view! {
                                        <form class="row" method="post" action="/account/cancel">
                                            <span>{e.clone()}</span>
                                            <button name="email" value=e>
                                                "cancel"
                                            </button>
                                        </form>
                                    }
                                })
                                .collect_view()}
                        </div>
                    }
                })}
        </dialog>
    }
}
#[derive(Default)]
struct Key {
    id: i64,
    title: String,
    prefix: String,
    origins: String,
    resources: String,
    period: String,
    quota: i64,
    total_quota: i64,
    worker_seconds: u64,
    fetch_seconds: u64,
    fetch_mib: usize,
    file_limit: usize,
    total_mib: usize,
    count: i64,
    files: Vec<(String, i64)>,
}
fn limit_input(
    label: &'static str,
    name: &'static str,
    value: impl ToString,
    max: u32,
    unit: &'static str,
) -> impl IntoView {
    view! {
        <label>
            {label} <span class="suffix-input">
                <input name=name type="number" min="1" max=max required value=value.to_string() />
                <span>{unit}</span>
            </span>
        </label>
    }
}
fn key_form(k: Key, saved: bool) -> impl IntoView {
    let id = k.id;
    let new = id == 0;
    view! {
        <div class="row heading" id="key-settings">
            <h2>"key settings"</h2>
            {saved.then(|| view! { <span role="status">"changes saved"</span> })}
        </div>
        <section class="editor">
            <form action="/keys" method="post" class="key-form">
                <input type="hidden" name="id" value=id />
                <div class="fields">
                    <h3>"access"</h3>
                    <label>
                        "title"
                        <input
                            name="title"
                            value=k.title.clone()
                            maxlength="80"
                            required
                            placeholder="invoice service"
                        />
                    </label>
                    <label>
                        "allowed origins"
                        <textarea name="origins" placeholder="https://app.example.com">
                            {k.origins}
                        </textarea>
                        <small>
                            "browser callers, one origin per line. blank for server calls only."
                        </small>
                    </label>
                    <label>
                        "resource origins"
                        <textarea name="resources" placeholder="https://cdn.example.com">
                            {k.resources}
                        </textarea>
                        <small>
                            "https hosts for images and fonts. blank disables url downloads."
                        </small>
                    </label>
                </div>
                <div class="fields">
                    <h3>"limits"</h3>
                    <label>
                        "request period (utc)"
                        <select name="period">
                            {["day", "week", "month"]
                                .into_iter()
                                .map(|p| view! { <option selected=k.period == p>{p}</option> })
                                .collect_view()}
                        </select>
                    </label>
                    <div class="pair quotas">
                        {limit_input("limit per ip", "quota", k.quota, 10_000_000, "requests")}
                        {limit_input("total per key", "total_quota", k.total_quota, 10_000_000, "requests")}
                    </div>
                    <small id="quota-error" role="alert" hidden>"the total per key must be at least the limit per ip."</small>
                    {limit_input(
                        "typst worker timeout",
                        "worker_seconds",
                        k.worker_seconds,
                        20,
                        "s",
                    )}
                    <div class="pair">
                        {limit_input("fetch timeout", "fetch_seconds", k.fetch_seconds, 15, "s")}
                        {limit_input("fetch size limit", "fetch_mib", k.fetch_mib, 16, "mib")}
                    </div>
                    <div class="pair">
                        {limit_input("file count limit", "file_limit", k.file_limit, 256, "files")}
                        {limit_input("total file size", "total_mib", k.total_mib, 32, "mib")}
                    </div>
                    <small>
                        "file limits cover uploads, saved files and downloads used in one render. fetch limits apply per url. each request has 25 seconds."
                    </small>
                </div>
                <div class="row form-actions">
                    <a href="/">"back to overview"</a>
                    <button class="solid" name="action" value=if new { "create" } else { "update" }>
                        {if new { "create key →" } else { "save changes" }}
                    </button>
                </div>
            </form>
        </section>
        {(!new)
            .then(|| {
                view! {
                    <div class="row heading"><h2>"key actions"</h2></div>
                    <section class="key-actions">
                        <form
                            class="row"
                            action="/keys"
                            method="post"
                            id="rotate"
                            data-title="rotate key?"
                            data-confirm=format!("the current key for “{}” will stop working immediately. replace it in your apps with the new key, which you’ll see only once. settings, files and metrics stay unchanged.", k.title)
                        >
                            <input type="hidden" name="id" value=id />
                            <input type="hidden" name="prefix" value=k.prefix />
                            <input type="hidden" name="action" value="rotate" />
                            <small>"rotate this key without losing settings, saved files or metrics."</small>
                            <button type="button" data-open="confirm">"rotate key"</button>
                        </form>
                        <form
                            class="row"
                            action="/keys"
                            method="post"
                            id="revoke"
                            data-title="revoke key?"
                            data-confirm=format!("“{}” will stop working immediately. its saved files and metrics will be permanently deleted.", k.title)
                        >
                            <input type="hidden" name="id" value=id />
                            <small>"revoking this key also deletes its saved files and metrics."</small>
                            <input type="hidden" name="action" value="revoke" />
                            <button class="danger" type="button" data-open="confirm">
                                "revoke key"
                            </button>
                        </form>
                    </section>
                }
            })}
    }
}
fn row(k: Key) -> impl IntoView {
    let id = k.id;
    view! {
        <div class="key">
            <div>
                <a href=format!("/keys/{id}")>
                    <strong>{k.title.clone()}</strong>
                </a>
                <small>{format!("{}…", k.prefix)}</small>
            </div>
            <span>
                {format!("{} / {}", k.total_quota, k.period)}
                <small>{format!("{} per ip", k.quota)}</small>
            </span>
            <span>{k.count}</span>
            <div class="actions">
                <button data-open=format!(
                    "files{id}",
                )>{format!("files ({})", k.files.len())}</button>
                <a class="btn" href=format!("/keys/{id}")>
                    "details →"
                </a>
            </div>
        </div>
        {files_dialog(id, k.title, k.files)}
    }
}
fn example_code(base: &str, key: &Key, secret: Option<&str>) -> String {
    let mut names = Vec::new();
    let mut font = None;
    let mut image = None;
    let mut remaining = key.file_limit;
    let mut bytes = key.total_mib * 1024 * 1024;
    for (name, size) in &key.files {
        names.push(format!("'{name}'"));
        if remaining == 0 || *size as usize > bytes {
            continue;
        }
        match name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            Some("ttf" | "otf") if font.is_none() => font = Some(name),
            Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "svg") if image.is_none() => {
                image = Some(name)
            }
            _ => continue,
        }
        remaining -= 1;
        bytes -= *size as usize;
    }
    let names = if names.is_empty() {
        "never".into()
    } else {
        names.join(" | ")
    };
    let imports = if image.is_some() { "Image, " } else { "" };
    let (parameter, bearer) = match secret {
        Some(value) => ("", value),
        None => ("apiKey: string", "${apiKey}"),
    };
    let mut code = format!(
        r#"import {{ {imports}Renderer, Text, keyFile }} from '@moritzloewenstein/pdf-lib/typst-remote';

export type KeyFileName = {names};
export const keyFiles: (name: KeyFileName) => string = keyFile;

export async function renderPdf({parameter}): Promise<Blob> {{
  const renderer = new Renderer();
"#
    );
    if let Some(name) = font {
        code.push_str(&format!("  renderer.addFont(keyFiles('{name}'));\n"));
    }
    if let Some(name) = image {
        code.push_str(&format!(
            "  renderer.add(new Image(keyFiles('{name}'), {{ width: 120, height: 60 }}));\n"
        ));
    }
    code.push_str(&format!(
        r#"  renderer.add(new Text('Hello, world!'));

  const response = await fetch('{base}/v1/render', {{
    method: 'POST',
    headers: {{ Authorization: `Bearer {bearer}` }},
    body: await renderer.toFormData(),
  }});
  if (!response.ok) throw new Error(`Render failed: ${{response.status}}`);
  return response.blob();
}}"#
    ));
    code
}
fn example_panel(code: String, hint: &'static str) -> impl IntoView {
    view! {
        <code id="example-code" tabindex="0">{code}</code>
        <div class="row secret-actions">
            <small>{hint}</small>
            <button class="solid" data-copy="example-code">"copy typescript"</button>
        </div>
    }
}
fn example_dialog(base: &str, key: &Key) -> impl IntoView + use<> {
    let hint = if key.files.is_empty() {
        "add files to enable keyFiles autocomplete."
    } else {
        "copy again after changing saved files."
    };
    view! {
        <dialog id="example" aria-labelledby="example-title">
            {close()}
            <h2 id="example-title">"hello world"</h2>
            <p>"pass your api key to renderPdf on the server. keep private keys out of browser code."</p>
            {example_panel(example_code(base, key, None), hint)}
        </dialog>
    }
}
fn files_dialog(id: i64, title: String, files: Vec<(String, i64)>) -> impl IntoView {
    view! {
        <dialog id=format!(
            "files{id}",
        )>
            {close()}<h2>"saved files"</h2>
            <p>
                {format!(
                    "only for {}. files persist until removed. use keyFile(\"logo.png\") in your document.",
                    title,
                )}
            </p>
            {files
                .into_iter()
                .enumerate()
                .map(|(index, (n, s))| {
                    view! {
                        <form
                            class="row"
                            method="post"
                            action="/keys"
                            id=format!("remove-{id}-{index}")
                            data-title="remove file?"
                            data-confirm=format!("“{n}” will be permanently removed. renders that use this file may fail.")
                        >
                            <input type="hidden" name="id" value=id />
                            <input type="hidden" name="name" value=n.clone() />
                            <span>{format!("{n} · {} kb", (s + 1023) / 1024)}</span>
                            <input type="hidden" name="action" value="remove" />
                            <button type="button" data-open="confirm">
                                "remove"
                            </button>
                        </form>
                    }
                })
                .collect_view()} <hr />
            <form method="post" action="/files" enctype="multipart/form-data">
                <input type="hidden" name="id" value=id />
                <label>
                    "font or image"<span class="upload">
                        <input type="file" name="file" required />
                        <span>"choose file"</span>
                        <span>"no file selected"</span>
                    </span>
                </label>
                <label>
                    "saved name"
                    <input
                        name="name"
                        required
                        maxlength="96"
                        pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,95}"
                        title="start with a letter or digit and use only letters, digits, dots, underscores or hyphens"
                        placeholder="logo.png"
                    />
                </label>
                <small>"8 mib per upload, 32 mib per key. existing names are replaced."</small>
                <button class="solid">"save file"</button>
            </form>
        </dialog>
    }
}
fn chart(days: [[i64; 2]; 14], today: i64) -> impl IntoView {
    let peak = days.iter().map(|v| v[0] + v[1]).max().unwrap().max(1) as f64;
    view! {
        <div class="plot">
            <div class="row">
                <h2>"daily requests"</h2>
                <div class="legend">
                    <b></b>
                    "pdfs"
                    <b class="errors"></b>
                    "errors"
                </div>
            </div>
            <svg viewBox="0 0 980 134" role="img" aria-label="daily renders in utc">
                {[12, 44, 76, 108]
                    .into_iter()
                    .map(|y| {
                        view! {
                            <line
                                x1="0"
                                x2="980"
                                y1=y
                                y2=y
                                stroke="currentColor"
                                stroke-dasharray="3 4"
                            />
                        }
                    })
                    .collect_view()}
                {days
                    .into_iter()
                    .enumerate()
                    .map(|(i, [ok, err])| {
                        let x = i * 70 + 35;
                        let a = 96. * ok as f64 / peak;
                        let b = 96. * err as f64 / peak;
                        let d = OffsetDateTime::from_unix_timestamp((today - 13 + i as i64) * 86400)
                            .unwrap();
                        view! {
                            <g>
                                <rect x=x - 18 y=108. - a width="36" height=a fill="currentColor" />
                                <rect
                                    x=x - 18
                                    y=108. - a - b
                                    width="36"
                                    height=b
                                    fill="none"
                                    stroke="currentColor"
                                />
                                <text
                                    x=x
                                    y="129"
                                    text-anchor="middle"
                                    data-date=d.date().to_string()
                                >
                                    {format!("{:02}/{:02}", d.day(), d.month() as u8)}
                                </text>
                                <rect
                                    class="day"
                                    data-values=format!("{ok} pdfs · {err} errors")
                                    x=x - 35
                                    y="0"
                                    width="70"
                                    height="134"
                                    fill="transparent"
                                >
                                    <title>
                                        {format!("{}: {ok} pdfs, {err} errors", d.date())}
                                    </title>
                                </rect>
                            </g>
                        }
                    })
                    .collect_view()}
            </svg>
        </div>
    }
}
pub async fn home(State(app): State<App>, h: HeaderMap, uri: Uri) -> Result<Response> {
    let Ok(u) = account::user(&app, &h) else {
        return Ok(login(
            app.google.is_some(),
            uri.query() == Some("error=login"),
        ));
    };
    tokio::task::spawn_blocking(move || dashboard(app, u, uri))
        .await
        .map_err(|_| super::INTERNAL)?
}

fn dashboard(app: App, u: account::User, uri: Uri) -> Result<Response> {
    let new = uri.path() == "/keys/new";
    let selected = match uri.path() {
        "/" => None,
        "/keys/new" => Some(0),
        path => Some(
            path.trim_start_matches("/keys/")
                .parse::<i64>()
                .map_err(|_| super::INVALID)?,
        ),
    };
    let mut reader = app
        .dashboard
        .as_ref()
        .unwrap_or(&app.db)
        .lock()
        .map_err(|_| super::INTERNAL)?;
    let db = reader.transaction()?;
    let remaining = db.query_row(
        "SELECT count(*) FROM recovery_codes WHERE owner=?",
        [u.id],
        |row| row.get(0),
    )?;
    let today = now() / 86400;
    let mut invites = vec![];
    if u.admin {
        invites = db
            .prepare("select email from invites where expires>unixepoch() order by email")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    }
    let mut keys = db.prepare(
        "SELECT id,title,prefix,origins,resources,period,quota,worker_seconds,fetch_seconds,fetch_mib,file_limit,total_mib,total_quota
         FROM keys WHERE owner=?1 AND (?2 IS NULL OR id=?2) ORDER BY id DESC",
    )?.query_map(rusqlite::params![u.id,selected], |r| Ok(Key {
        id: r.get(0)?, title: r.get(1)?, prefix: r.get(2)?,
        origins: r.get::<_,String>(3)?.replace(' ',"\n"),
        resources: r.get::<_,String>(4)?.replace(' ',"\n"),
        period: r.get(5)?, quota: r.get(6)?, worker_seconds:r.get(7)?,fetch_seconds:r.get(8)?,fetch_mib:r.get(9)?,
        file_limit:r.get(10)?,total_mib:r.get(11)?,total_quota:r.get(12)?, ..Default::default()
    }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if selected.is_some() && !new && keys.is_empty() {
        return Ok(super::Status::NOT_FOUND.into_response());
    }
    let distribution = super::metrics::Metrics::load(&db, u.id, selected, today)?;
    let mut days = [[0i64; 2]; 14];
    let (mut count, mut ok) = (0i64, 0i64);
    for k in &mut keys {
        k.files = db
            .prepare("select name,length(data) from files where key_id=? order by name")?
            .query_map([k.id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut stmt = db
            .prepare("select day,status,count from usage where key_id=? and day between ? and ?")?;
        let mut rows = stmt.query([k.id, today - 13, today])?;
        while let Some(r) = rows.next()? {
            let day: i64 = r.get(0)?;
            let success = r.get::<_, i64>(1)? == 200;
            let n: i64 = r.get(2)?;
            days[(day + 13 - today) as usize][usize::from(!success)] += n;
            count += n;
            k.count += n;
            if success {
                ok += n;
            }
        }
    }
    drop(db);
    drop(reader);
    let stats = [
        ("pdfs rendered", ok.to_string()),
        ("failed requests", (count - ok).to_string()),
        ("render time p95", distribution.time_p95()),
        ("pdf size p95", distribution.size_p95()),
    ];
    let metrics = || {
        view! {
            <section class="stats">
                <div class="totals">
                    {stats
                        .into_iter()
                        .map(|(label, value)| {
                            view! {
                                <div>
                                    <small>{label}</small>
                                    <strong>{value}</strong>
                                </div>
                            }
                        })
                        .collect_view()}
                </div>
                {distribution.chart(today)}
                {chart(days, today)}
            </section>
        }
    };
    let content = if selected.is_some() {
        let mut k = keys.pop().unwrap_or_else(|| Key {
            quota: 100,
            total_quota: 5000,
            period: "day".into(),
            worker_seconds: 10,
            fetch_seconds: 5,
            fetch_mib: 8,
            file_limit: 32,
            total_mib: 32,
            ..Default::default()
        });
        let example = (!new).then(|| example_dialog(&app.base, &k));
        let files = std::mem::take(&mut k.files);
        let id = k.id;
        view! {
            <div class="row heading">
                <h1>{if new { "create api key".into() } else { k.title.clone() }}</h1>
                {(!new)
                    .then(|| {
                        view! {
                            <div class="actions">
                                <small>{format!("{}…", k.prefix)}</small>
                                <button data-open="example">"example"</button>
                                <button data-open=format!(
                                    "files{id}",
                                )>{format!("files ({})", files.len())}</button>
                            </div>
                        }
                    })}
            </div>
            {(!new)
                .then(|| {
                    view! {
                        {example}
                        {files_dialog(id, k.title.clone(), files)}
                        <div class="row heading">
                            <h2>"metrics"</h2>
                            <span>"last 14 days · utc"</span>
                        </div>
                        {metrics()}
                    }
                })}
            {key_form(k, uri.query() == Some("saved"))}
        }
        .into_any()
    } else {
        view! {
            <div class="row heading">
                <h1>"overview"</h1>
                <span>"last 14 days · utc"</span>
            </div>
            {metrics()}
            <div class="row heading">
                <h2>"api keys "<span class="count">{keys.len()}</span></h2>
                <a class="btn solid" href="/keys/new">
                    "+ new key"
                </a>
            </div>
            <section class="keys">
                {keys
                    .is_empty()
                    .then(|| {
                        view! {
                            <p class="empty">
                                "create your first key to render pdfs and save reusable fonts and images."
                            </p>
                        }
                    })}
                {(!keys.is_empty())
                    .then(|| {
                        view! {
                            <div class="key labels">
                                <span>"name / prefix"</span>
                                <span>"request limits"</span>
                                <span>"requests"</span>
                                <span>"actions"</span>
                            </div>
                        }
                    })} {keys.into_iter().map(row).collect_view()}
            </section>
        }.into_any()
    };
    Ok(page(view! {
        <main>
            <header class="row">
                {brand()} <form class="actions" method="post" action="/account/logout">
                    <button type="button" data-open="settings">
                        "settings"
                    </button>
                    <button>"log out"</button>
                </form>
            </header>
            {content}
            <footer class="row">
                <span>"post /v1/render"</span>
                <span>"pdf-lib · typst"</span>
            </footer>
            {settings(u, invites, remaining)}
            <dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-message">
                {close()}
                <h2 id="confirm-title"></h2>
                <p id="confirm-message"></p>
                <form method="dialog" class="actions">
                    <button autofocus>"cancel"</button>
                    <button class="solid" form=""></button>
                </form>
            </dialog>
        </main>
    }))
}
