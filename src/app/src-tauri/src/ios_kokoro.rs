use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_mobile_account::MobileAccount;

#[tauri::command]
pub async fn ios_kokoro_operation(
    app: AppHandle,
    command: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let method = match command.as_str() {
        "prepare" => "prepareKokoro",
        "narration" => "kokoroNarration",
        "speech" => "kokoroSpeech",
        "synthesize" => "kokoroSynthesize",
        "audio" => "kokoroAudio",
        _ => return Err("This Kokoro operation is not available.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<MobileAccount<tauri::Wry>>()
            .speech(method, payload.unwrap_or(serde_json::json!({})))
    })
    .await
    .map_err(|e| e.to_string())?
}
