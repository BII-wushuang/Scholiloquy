use std::{
    ffi::{c_char, c_void, CStr, CString},
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

// Private scratch directories make partial transfers invisible to the library.
struct Scratch(PathBuf);
impl Scratch {
    fn new(parent: &Path) -> std::io::Result<Self> {
        use std::os::unix::fs::DirBuilderExt;
        let path = parent.join(format!(".marginalia-{}", uuid::Uuid::new_v4()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

extern "C" {
    fn marginalia_drive_pick(context: *mut c_void, callback: extern "C" fn(*mut c_void, i32));
    fn marginalia_drive_enabled() -> bool;
    fn marginalia_drive_off();
    fn marginalia_drive_io(op: i32, name: *const c_char, local: *const c_char) -> *mut c_char;
    fn free(ptr: *mut c_void);
}

extern "C" fn picked(context: *mut c_void, result: i32) {
    let sender = unsafe { Box::from_raw(context.cast::<tokio::sync::oneshot::Sender<i32>>()) };
    let _ = sender.send(result);
}

#[tauri::command]
pub async fn icloud_choose() -> Result<bool, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    unsafe { marginalia_drive_pick(Box::into_raw(Box::new(tx)).cast(), picked) };
    match rx.await {
        Ok(1) => Ok(true),
        Ok(0) => Ok(false),
        _ => Err("Could not retain access to the selected folder.".into()),
    }
}

#[tauri::command]
pub fn icloud_enabled() -> bool {
    unsafe { marginalia_drive_enabled() }
}
#[tauri::command]
pub fn icloud_disable() {
    unsafe { marginalia_drive_off() }
}

fn io(op: i32, name: &str, path: &Path) -> Result<(), String> {
    let key = CString::new(name).map_err(|e| e.to_string())?;
    let local = CString::new(path.as_os_str().as_encoded_bytes()).map_err(|e| e.to_string())?;
    let error = unsafe { marginalia_drive_io(op, key.as_ptr(), local.as_ptr()) };
    if error.is_null() {
        return Ok(());
    }
    let message = unsafe { CStr::from_ptr(error).to_string_lossy().into_owned() };
    unsafe { free(error.cast()) };
    Err(message)
}

fn snapshot(name: &str) -> bool {
    name.strip_prefix("device-")
        .and_then(|s| s.strip_suffix(".json"))
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok() && id.len() == 36)
}

#[tauri::command]
pub async fn icloud_records(
    name: Option<String>,
    content: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let tmp = Scratch::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
        let stage = tmp.0.join("records");
        let op = match (&name, &content) {
            (None, None) => 0,
            (Some(n), None) if snapshot(n) => 1,
            (Some(n), Some(_)) if snapshot(n) => 2,
            _ => return Err("Invalid sync snapshot.".into()),
        };
        if let Some(data) = content {
            fs::write(&stage, data).map_err(|e| e.to_string())?;
        }
        io(op, name.as_deref().unwrap_or(""), &stage)?;
        if op == 2 {
            Ok(String::new())
        } else {
            fs::read_to_string(stage).map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn asset_path(
    app: &AppHandle,
    books: &Path,
    hash: &str,
    filename: &str,
) -> Result<PathBuf, String> {
    if !books.ends_with("Marginalia/Books")
        || hash.len() != 32
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        || filename.starts_with('.')
        || filename.contains(['/', '\\', '\0'])
        || filename.is_empty()
    {
        return Err("Invalid book asset.".into());
    }
    let dir = books.join(hash);
    let file = dir.join(filename);
    let default_books = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("Marginalia/Books");
    let default_library = fs::canonicalize(books)
        .ok()
        .zip(fs::canonicalize(default_books).ok())
        .is_some_and(|(a, b)| a == b);
    if !default_library && !app.fs_scope().is_allowed(&file) {
        return Err("Library folder access is unavailable.".into());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if fs::canonicalize(&dir).map_err(|e| e.to_string())?
        != fs::canonicalize(books)
            .map_err(|e| e.to_string())?
            .join(hash)
        || fs::symlink_metadata(&file).is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("Unexpected link in library folder.".into());
    }
    Ok(file)
}

#[tauri::command]
pub async fn icloud_asset(
    app: AppHandle,
    books: PathBuf,
    hash: String,
    filename: String,
    upload: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = asset_path(&app, &books, &hash, &filename)?;
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if filename != "cover.png"
            && !matches!(
                ext.as_str(),
                "epub"
                    | "pdf"
                    | "mobi"
                    | "azw"
                    | "azw3"
                    | "cbz"
                    | "fb2"
                    | "fbz"
                    | "fb2z"
                    | "zip"
                    | "txt"
                    | "md"
            )
        {
            return Err("Unsupported book asset.".into());
        }
        let key = format!("book-{hash}.{ext}");
        if upload {
            return io(3, &key, &path);
        }
        if path.exists() {
            return Ok(());
        }
        let tmp = Scratch::new(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let stage = tmp.0.join("download");
        io(1, &key, &stage)?;
        if !stage.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err("Invalid cloud asset.".into());
        }
        fs::rename(stage, path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
