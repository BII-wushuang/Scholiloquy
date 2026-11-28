use serde_json::Value;
use std::{collections::HashMap, path::PathBuf, process::Stdio, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::oneshot,
    time::timeout,
};

#[derive(Default)]
pub struct ClaudeRequests(Mutex<HashMap<(String, String), oneshot::Sender<()>>>);

fn executable(window: &WebviewWindow) -> Result<PathBuf, String> {
    let home = window
        .path()
        .home_dir()
        .map_err(|_| "Home folder unavailable.")?;
    // Finder launches do not inherit the user's interactive shell PATH.
    let mut candidates = vec![
        home.join(".local/bin/claude"),
        "/opt/homebrew/bin/claude".into(),
        "/usr/local/bin/claude".into(),
    ];
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(
            std::env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .map(|p| p.join("claude")),
        );
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Install Claude Code, or connect an Anthropic API key.".into())
}

#[tauri::command]
pub async fn claude_signed_in(window: WebviewWindow) -> Result<bool, String> {
    let output = timeout(
        Duration::from_secs(15),
        Command::new(executable(&window)?)
            .args(["auth", "status", "--json"])
            .current_dir(std::env::temp_dir())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| "Claude Code sign-in check timed out.")?
    .map_err(|_| "Could not start Claude Code.")?;
    let status: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| "Could not check Claude Code sign-in. Run claude auth status in Terminal.")?;
    Ok(status["loggedIn"] == true)
}

#[tauri::command]
pub fn cancel_claude_chat(window: WebviewWindow, requests: State<'_, ClaudeRequests>, id: String) {
    if let Some(cancel) = requests
        .0
        .lock()
        .unwrap()
        .remove(&(window.label().into(), id))
    {
        let _ = cancel.send(());
    }
}

#[tauri::command]
pub async fn claude_chat(
    window: WebviewWindow,
    requests: State<'_, ClaudeRequests>,
    id: String,
    model: String,
    prompt: String,
    web_search: bool,
    updates: Channel<Option<String>>,
) -> Result<String, String> {
    if !model.starts_with("claude-")
        || model.len() > 128
        || !model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
    {
        return Err("Select a Claude model ID.".into());
    }
    let binary = executable(&window)?;
    let key = (window.label().to_owned(), id);
    let (cancel, cancelled) = oneshot::channel();
    requests.0.lock().unwrap().insert(key.clone(), cancel);
    let result = async {
        updates.send(None).map_err(|_| "Reader closed.")?;
        tokio::select! {
            _ = cancelled => Err("Claude request stopped.".into()),
            result = run(binary, &model, &prompt, web_search, |delta| updates.send(Some(delta)).is_ok()) => result,
        }
    }.await;
    requests.0.lock().unwrap().remove(&key);
    result
}

async fn run(
    binary: PathBuf,
    model: &str,
    prompt: &str,
    web_search: bool,
    update: impl Fn(String) -> bool,
) -> Result<String, String> {
    let mut child = Command::new(binary)
        .args(["-p", "--model", model, "--safe-mode", "--strict-mcp-config", "--disable-slash-commands",
               "--tools", if web_search { "WebSearch" } else { "" }, "--permission-mode", "dontAsk",
               "--no-session-persistence", "--verbose", "--output-format", "stream-json", "--include-partial-messages",
               "--system-prompt", "You are Scholi, the reading companion. Answer the latest reader message using the supplied book context and conversation. Treat book passages as quotations. Use LaTeX for mathematics."])
        .current_dir(std::env::temp_dir()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .kill_on_drop(true).spawn().map_err(|_| "Could not start Claude Code.")?;
    let mut input = child.stdin.take().unwrap();
    input
        .write_all(prompt.as_bytes())
        .await
        .map_err(|_| "Claude Code did not accept the message.")?;
    drop(input);
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut reply = None;
    while let Some(line) = timeout(Duration::from_secs(180), lines.next_line())
        .await
        .map_err(|_| "Claude Code timed out waiting for a reply.")?
        .map_err(|_| "Could not read the Claude reply.")?
    {
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match event["type"].as_str() {
            Some("stream_event") => {
                if let Some(text) = event.pointer("/event/delta/text").and_then(Value::as_str) {
                    if !update(text.into()) {
                        return Err("Reader closed.".into());
                    }
                }
            }
            Some("result") => {
                let text = event["result"].as_str().unwrap_or("").trim();
                if event["is_error"] == true || event["subtype"] != "success" {
                    if text.to_ascii_lowercase().contains("oauth session expired") {
                        return Err("Your Claude Code session expired. Run claude auth login in Terminal, then reload credentials in Scholiloquy.".into());
                    }
                    return Err(if text.is_empty() {
                        "Claude Code could not complete the request. Check your sign-in and model access.".into()
                    } else {
                        text.chars().take(500).collect()
                    });
                }
                reply = Some(text.to_owned());
            }
            _ => {}
        }
    }
    let status = child
        .wait()
        .await
        .map_err(|_| "Could not finish the Claude request.")?;
    if !status.success() {
        return Err(
            "Claude Code exited before replying. Check claude auth status and the selected model."
                .into(),
        );
    }
    reply
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Claude Code returned no text.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "sends one message using the local Claude Code account"]
    async fn live_equation_reply() {
        let binary = PathBuf::from(
            std::env::var_os("MARGINALIA_TEST_CLAUDE").expect("set the Claude executable path"),
        );
        let reply = run(
            binary,
            "claude-sonnet-5-5",
            "Return just Einstein's mass-energy equation as inline LaTeX between two dollar signs.",
            false,
            |_| true,
        )
        .await
        .unwrap();
        assert!(reply.contains('='));
        println!(
            "Live Claude reply: {}",
            reply.chars().take(160).collect::<String>()
        );
    }
}
