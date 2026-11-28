use serde::{Deserialize, Serialize};
use std::{env, path::PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
struct Catalogue {
    models: Vec<serde_json::Value>,
}

#[derive(Serialize)]
pub struct ModelLabel {
    id: String,
    name: String,
}

fn listed_models(bytes: &[u8]) -> Result<Vec<ModelLabel>, String> {
    let catalogue: Catalogue = serde_json::from_slice(bytes).map_err(|_| {
        "The local Codex catalogue is unreadable. Try again after Codex refreshes it."
    })?;
    Ok(catalogue
        .models
        .iter()
        .filter_map(|entry| {
            if entry["visibility"].as_str() != Some("list") {
                return None;
            }
            if let Some(inputs) = entry["input_modalities"].as_array() {
                if !inputs.iter().any(|input| input.as_str() == Some("text")) {
                    return None;
                }
            }
            let id = entry["slug"].as_str()?.trim();
            if id.is_empty() {
                return None;
            }
            let name = entry["display_name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            Some(ModelLabel {
                id: id.into(),
                name: name.unwrap_or(id).into(),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn read_codex_catalog(app: AppHandle) -> Result<Vec<ModelLabel>, String> {
    let dir = match env::var_os("CODEX_HOME").filter(|value| !value.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => app
            .path()
            .home_dir()
            .map_err(|_| "Cannot locate the Codex home directory.")?
            .join(".codex"),
    };
    let bytes = tokio::fs::read(dir.join("models_cache.json"))
        .await
        .map_err(|_| "Cannot read the local model catalogue. Open Codex and refresh again.")?;
    listed_models(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_visible_text_models_in_catalogue_order() {
        let models = listed_models(br#"{"models":[
            {"slug":"future","display_name":"Future","visibility":"list","input_modalities":["text","image"]},
            {"slug":"hidden","visibility":"hide"},{"slug":"image","visibility":"list","input_modalities":["image"]},
            {"visibility":"list"},{"slug":"older","visibility":"list"}
        ]}"#).unwrap();
        assert_eq!(
            models
                .iter()
                .map(|m| (m.id.as_str(), m.name.as_str()))
                .collect::<Vec<_>>(),
            [("future", "Future"), ("older", "older")]
        );
        assert!(listed_models(b"{}").is_err());
    }
}
