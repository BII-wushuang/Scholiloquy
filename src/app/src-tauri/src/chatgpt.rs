use crate::chatgpt_callback::callback_parameters;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, DecodingKey, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_mobile_account::MobileAccount;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::{oneshot, Mutex, Notify},
};

const AUTH: &str = "https://auth.openai.com/api/accounts/authorize";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const RESOURCE: &str = "https://api.openai.com/v1";

#[derive(Default)]
pub struct ChatGptAccount {
    gate: Mutex<()>,
    cancel: Notify,
    pending: std::sync::Mutex<Option<PendingCallback>>,
}

struct PendingCallback {
    state: String,
    redirect: String,
    sender: oneshot::Sender<HashMap<String, String>>,
}

#[derive(Serialize, Deserialize)]
struct Record {
    host: String,
    #[serde(default)]
    client: Option<String>,
    #[serde(default)]
    subject: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires: u64,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    token_type: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
    expires_in: u64,
    scope: String,
}

#[derive(Deserialize, Clone)]
struct Claims {
    sub: String,
    email: Option<String>,
    nonce: Option<String>,
}

fn native(app: &AppHandle, command: &str, value: Value) -> Result<Value, String> {
    app.state::<MobileAccount<tauri::Wry>>()
        .call(command, value)
}

fn read(app: &AppHandle) -> Result<Record, String> {
    let value = native(app, "readRecord", json!({}))?;
    match value["value"].as_str() {
        Some(value) => serde_json::from_str(value)
            .map_err(|_| "The saved ChatGPT account could not be read.".into()),
        None => Ok(Record {
            host: format!("urn:uuid:{}", uuid::Uuid::new_v4()),
            client: None,
            subject: None,
            email: None,
            id_token: None,
            access_token: None,
            refresh_token: None,
            expires: 0,
        }),
    }
}

fn save(app: &AppHandle, record: &Record) -> Result<(), String> {
    let value = serde_json::to_string(record).map_err(|_| "Could not save ChatGPT account.")?;
    native(app, "writeRecord", json!({ "value": value }))?;
    Ok(())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn random() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start a secure connection.".into())
}

async fn tokens(form: &[(&str, &str)]) -> Result<Tokens, String> {
    let response = client()?
        .post(TOKEN)
        .form(form)
        .send()
        .await
        .map_err(|_| "Could not reach ChatGPT. Check your internet connection.")?;
    if !response.status().is_success() {
        return Err(
            "ChatGPT authorization could not complete. Sign in again and approve plan usage."
                .into(),
        );
    }
    let result: Tokens = response
        .json()
        .await
        .map_err(|_| "ChatGPT returned an invalid authorization response.")?;
    if !result.token_type.eq_ignore_ascii_case("Bearer")
        || result.access_token.is_empty()
        || result.expires_in == 0
    {
        return Err("ChatGPT returned invalid session credentials. Sign in again.".into());
    }
    if !result
        .scope
        .split_whitespace()
        .any(|s| s == "chatgpt.tokens.use.direct")
    {
        return Err("This account has not authorized ChatGPT plan usage. Sign in again and approve the requested access.".into());
    }
    Ok(result)
}

async fn identity(token: &str, audience: &str, nonce: Option<&str>) -> Result<Claims, String> {
    let failed = || "ChatGPT identity verification failed. Start a new sign-in.".to_string();
    let header = decode_header(token).map_err(|_| failed())?;
    let discovery: Value = client()?
        .get("https://auth.openai.com/.well-known/openid-configuration")
        .send()
        .await
        .map_err(|_| failed())?
        .error_for_status()
        .map_err(|_| failed())?
        .json()
        .await
        .map_err(|_| failed())?;
    let uri = discovery["jwks_uri"].as_str().ok_or_else(failed)?;
    let url = tauri::Url::parse(uri).map_err(|_| failed())?;
    if url.scheme() != "https" || url.host_str() != Some("auth.openai.com") {
        return Err(failed());
    }
    let keys: JwkSet = client()?
        .get(url)
        .send()
        .await
        .map_err(|_| failed())?
        .error_for_status()
        .map_err(|_| failed())?
        .json()
        .await
        .map_err(|_| failed())?;
    let key = keys
        .find(header.kid.as_deref().ok_or_else(failed)?)
        .ok_or_else(failed)?;
    let mut validation = Validation::new(jsonwebtoken::Algorithm::RS256);
    validation.set_issuer(&["https://auth.openai.com"]);
    validation.set_audience(&[audience]);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    let claims = decode::<Claims>(
        token,
        &DecodingKey::from_jwk(key).map_err(|_| failed())?,
        &validation,
    )
    .map_err(|_| failed())?
    .claims;
    if nonce.is_some() && claims.nonce.as_deref() != nonce {
        return Err(failed());
    }
    Ok(claims)
}

async fn callback(
    listener: TcpListener,
    redirect: &str,
    expected_state: &str,
) -> Result<HashMap<String, String>, String> {
    loop {
        let (mut connection, _) = listener
            .accept()
            .await
            .map_err(|_| "Could not receive the sign-in callback.")?;
        let request = tokio::time::timeout(Duration::from_secs(5), async {
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 1024];
            while bytes.len() < 8192 && !bytes.windows(4).any(|part| part == b"\r\n\r\n") {
                let size = connection.read(&mut buffer).await?;
                if size == 0 {
                    break;
                }
                bytes.extend_from_slice(&buffer[..size]);
            }
            Ok::<_, std::io::Error>(bytes)
        })
        .await;
        let bytes = match request {
            Ok(Ok(bytes)) if bytes.len() <= 8192 => bytes,
            _ => continue,
        };
        let request = String::from_utf8_lossy(&bytes);
        let mut parts = request
            .lines()
            .next()
            .unwrap_or_default()
            .split_whitespace();
        let method = parts.next();
        let path = parts.next().unwrap_or_default();
        let url = tauri::Url::parse(redirect).and_then(|base| base.join(path));
        let pairs = url
            .ok()
            .filter(|_| method == Some("GET"))
            .and_then(|url| callback_parameters(&url, redirect, expected_state));
        let body = if pairs.is_some() {
            "<!doctype html><meta name='viewport' content='width=device-width'><title>Scholiloquy</title><p>Sign-in received.</p><p><a href='marginalia-reader://chatgpt-return'>Return to Scholiloquy</a> to finish connecting ChatGPT.</p>"
        } else {
            "Invalid sign-in callback."
        };
        let response = format!("HTTP/1.1 {}\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}", if pairs.is_some() { "200 OK" } else { "400 Bad Request" }, body.len(), body);
        let _ = connection.write_all(response.as_bytes()).await;
        if let Some(pairs) = pairs {
            return Ok(pairs);
        }
    }
}

async fn login(app: &AppHandle, state: &ChatGptAccount) -> Result<Value, String> {
    let mut record = read(app)?;
    save(app, &record)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| "Could not start the local sign-in callback.")?;
    let redirect = format!(
        "http://127.0.0.1:{}/auth/callback",
        listener
            .local_addr()
            .map_err(|_| "Could not start sign-in.")?
            .port()
    );
    let verifier = random();
    let csrf = random();
    let nonce = random();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = tauri::Url::parse(AUTH).map_err(|_| "Could not prepare sign-in.")?;
    {
        let mut params = url.query_pairs_mut();
        params.extend_pairs([
            (
                "client_id",
                record.client.as_deref().unwrap_or("dynamic_agent_client"),
            ),
            ("ext_agent_host_id", record.host.as_str()),
            ("response_type", "code"),
            ("redirect_uri", &redirect),
            (
                "scope",
                "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
            ),
            ("resource", RESOURCE),
            ("state", &csrf),
            ("nonce", &nonce),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ]);
        if record.client.is_none() {
            params.append_pair("agent_name_hint", "Scholiloquy");
        }
        if let Some(hint) = record.id_token.as_deref() {
            params.append_pair("id_token_hint", hint);
        }
    }
    let (sender, receiver) = oneshot::channel();
    *state
        .pending
        .lock()
        .map_err(|_| "Could not start sign-in.")? = Some(PendingCallback {
        state: csrf.clone(),
        redirect: redirect.clone(),
        sender,
    });
    native(app, "showBrowser", json!({ "url": url.as_str() }))?;
    let result = tokio::select! {
        result = callback(listener, &redirect, &csrf) => result,
        result = receiver => result.map_err(|_| "Sign-in was interrupted.".into()),
        _ = state.cancel.notified() => Err("ChatGPT sign-in cancelled.".into()),
        _ = tokio::time::sleep(Duration::from_secs(600)) => Err("ChatGPT sign-in timed out. Please try again.".into()),
    };
    let result = result?;
    if result.contains_key("error") {
        return Err("ChatGPT sign-in was declined or cancelled.".into());
    }
    let issued = result
        .get("client_id")
        .or(record.client.as_ref())
        .ok_or("ChatGPT did not return an app registration.")?;
    if issued == "dynamic_agent_client" || record.client.as_ref().is_some_and(|old| old != issued) {
        return Err(
            "ChatGPT returned a different app registration. Sign out and try again.".into(),
        );
    }
    let code = result
        .get("code")
        .ok_or("ChatGPT did not return an authorization code.")?;
    let result = tokens(&[
        ("grant_type", "authorization_code"),
        ("client_id", issued),
        ("code", code),
        ("code_verifier", &verifier),
        ("redirect_uri", &redirect),
        ("resource", RESOURCE),
    ])
    .await?;
    let id_token = result
        .id_token
        .as_deref()
        .ok_or("ChatGPT did not return an identity token.")?;
    let claims = identity(id_token, issued, Some(&nonce)).await?;
    if record
        .subject
        .as_ref()
        .is_some_and(|old| old != &claims.sub)
    {
        return Err(
            "A different ChatGPT account was selected. Sign out before switching accounts.".into(),
        );
    }
    record.client = Some(issued.to_string());
    record.subject = Some(claims.sub);
    record.email = claims.email;
    record.id_token = result.id_token;
    record.access_token = Some(result.access_token);
    record.refresh_token = result.refresh_token;
    record.expires = now() + result.expires_in;
    save(app, &record)?;
    Ok(json!({ "connected": true, "email": record.email }))
}

#[tauri::command]
pub async fn chatgpt_sign_in(
    app: AppHandle,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<Value, String> {
    let _guard = state
        .gate
        .try_lock()
        .map_err(|_| "Another ChatGPT account operation is in progress.")?;
    // Consume an earlier cancellation before beginning a fresh attempt.
    let _ = tokio::time::timeout(Duration::from_millis(1), state.cancel.notified()).await;
    let result = login(&app, &state).await;
    if let Ok(mut pending) = state.pending.lock() {
        *pending = None;
    }
    let _ = native(&app, "closeBrowser", json!({}));
    result
}

#[tauri::command]
pub fn chatgpt_submit_return_link(
    link: String,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<(), String> {
    finish_return_link(&link, &state)
}

#[tauri::command]
pub async fn chatgpt_finish_from_clipboard(
    app: AppHandle,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<(), String> {
    if state
        .pending
        .lock()
        .map_err(|_| "Could not complete sign-in.")?
        .is_none()
    {
        return Err("Start ChatGPT sign-in before pasting the return link.".into());
    }
    // Only read the clipboard after the user explicitly presses Paste and finish.
    let clipboard = native(&app, "readReturnLink", json!({}))?;
    let link = clipboard["value"]
        .as_str()
        .ok_or("Copy the full return address from your browser first.")?;
    finish_return_link(link, &state)
}

fn finish_return_link(link: &str, state: &ChatGptAccount) -> Result<(), String> {
    if link.len() > 8192 {
        return Err("The return link is too long.".into());
    }
    let mut pending = state
        .pending
        .lock()
        .map_err(|_| "Could not complete sign-in.")?;
    let attempt = pending
        .as_ref()
        .ok_or("Start ChatGPT sign-in before pasting the return link.")?;
    let url = tauri::Url::parse(link.trim())
        .map_err(|_| "Paste the complete return link from your browser.")?;
    let parameters = callback_parameters(&url, &attempt.redirect, &attempt.state).ok_or(
        "This return link does not match the current sign-in. Copy the latest browser address.",
    )?;
    if !parameters.contains_key("code") && !parameters.contains_key("error") {
        return Err("This return link has no sign-in result.".into());
    }
    let attempt = pending.take().ok_or("Sign-in has already completed.")?;
    attempt
        .sender
        .send(parameters)
        .map_err(|_| "Sign-in expired. Please start again.".into())
}

#[tauri::command]
pub fn chatgpt_cancel_sign_in(state: tauri::State<'_, ChatGptAccount>) {
    state.cancel.notify_one();
}

#[tauri::command]
pub async fn chatgpt_status(
    app: AppHandle,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<Value, String> {
    let _guard = state.gate.lock().await;
    let record = read(&app)?;
    Ok(json!({ "connected": record.access_token.is_some(), "email": record.email }))
}

#[tauri::command]
pub async fn chatgpt_sign_out(
    app: AppHandle,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<(), String> {
    state.cancel.notify_one();
    let _guard = state.gate.lock().await;
    let mut record = read(&app)?;
    record.client = None;
    record.subject = None;
    record.email = None;
    record.id_token = None;
    record.access_token = None;
    record.refresh_token = None;
    record.expires = 0;
    save(&app, &record)
}

#[tauri::command]
pub async fn chatgpt_access_token(
    app: AppHandle,
    state: tauri::State<'_, ChatGptAccount>,
) -> Result<String, String> {
    let _guard = state.gate.lock().await;
    let mut record = read(&app)?;
    if record.expires > now() + 60 {
        return record
            .access_token
            .ok_or_else(|| "Sign in to ChatGPT in AI connection settings.".into());
    }
    let refresh = record
        .refresh_token
        .as_deref()
        .ok_or("Sign in to ChatGPT in AI connection settings.")?;
    let issued = record
        .client
        .as_deref()
        .ok_or("Sign in to ChatGPT again.")?;
    let result = tokens(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh),
        ("client_id", issued),
        ("resource", RESOURCE),
    ])
    .await?;
    if let Some(id) = result.id_token.as_deref() {
        let claims = identity(id, issued, None).await?;
        if record.subject.as_deref() != Some(&claims.sub) {
            return Err("ChatGPT account verification failed. Sign in again.".into());
        }
        record.id_token = result.id_token;
    }
    record.access_token = Some(result.access_token.clone());
    record.refresh_token = result.refresh_token.or(record.refresh_token);
    record.expires = now() + result.expires_in;
    save(&app, &record)?;
    Ok(result.access_token)
}

#[tauri::command]
pub async fn open_claude_handoff(app: AppHandle, text: String) -> Result<(), String> {
    if text.is_empty() || text.len() > 100_000 {
        return Err("Choose a passage and question under 100 KB to copy to Claude.".into());
    }
    native(&app, "openClaude", json!({ "text": text }))?;
    Ok(())
}
