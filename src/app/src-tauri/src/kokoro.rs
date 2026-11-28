//! Launches only the bundled (or development-installed) Kokoro runtime. No shell or caller-controlled executable.
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct KokoroServer(Mutex<Option<Child>>);

#[tauri::command]
pub fn start_kokoro(app: AppHandle, state: State<'_, KokoroServer>) -> Result<(), String> {
    let mut child = state.0.lock().map_err(|_| "Kokoro startup lock failed.")?;
    if let Some(process) = child.as_mut() {
        if matches!(process.try_wait(), Ok(None)) {
            return Ok(());
        }
    }
    let runtime = app
        .path()
        .home_dir()
        .map_err(|e| e.to_string())?
        .join("Library/Application Support/MarginaliaKokoro");
    std::fs::create_dir_all(&runtime).map_err(|e| e.to_string())?;
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    let bundled = resources.join("kokoro-runtime/MarginaliaKokoro");
    let bundled_model = resources.join("KokoroModels");
    let mut command;
    let model;
    if bundled.is_file() && bundled_model.join("model.onnx").is_file() {
        command = Command::new(bundled);
        model = bundled_model;
    } else {
        let python = runtime.join("venv/bin/python");
        model = runtime.join("kokoro-multi-lang-v1_0");
        if !python.is_file() || !model.join("model.onnx").is_file() {
            return Err("The Kokoro voice pack is missing. Reinstall the complete Mac app.".into());
        }
        let script = runtime.join("server.py");
        std::fs::write(&script, include_str!("../../../scripts/kokoro/server.py"))
            .map_err(|e| format!("Could not prepare Kokoro: {e}"))?;
        command = Command::new(python);
        command.arg(script);
    }
    let log = std::fs::File::create(runtime.join("server.log")).map_err(|e| e.to_string())?;
    let process = command
        .arg("--model")
        .arg(model)
        .current_dir(&runtime)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log.try_clone().map_err(|e| e.to_string())?))
        .stderr(Stdio::from(log))
        .spawn()
        .map_err(|e| format!("Could not start Kokoro: {e}"))?;
    *child = Some(process);
    Ok(())
}

impl KokoroServer {
    pub fn shutdown(&self) {
        if let Ok(mut child) = self.0.lock() {
            if let Some(mut process) = child.take() {
                let _ = process.kill();
                let _ = process.wait();
            }
        }
    }
}

impl Drop for KokoroServer {
    fn drop(&mut self) {
        if let Ok(child) = self.0.get_mut() {
            if let Some(process) = child.as_mut() {
                let _ = process.kill();
                let _ = process.wait();
            }
        }
    }
}
