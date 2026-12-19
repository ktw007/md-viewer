use crate::{AppState, Record, diagnostics};
use md_viewer_core::{
    ErrorKind, FileError, Loaded, Result, SaveOutcome, SaveRequest,
    actor::{DiskEvent, DocumentActor},
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDoc {
    id: String,
    path: String,
    #[serde(flatten)]
    loaded: Loaded,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DiskChange {
    id: String,
    #[serde(flatten)]
    loaded: Loaded,
}
#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    kind: &'static str,
}

async fn blocking<T: Send + 'static>(
    app: AppHandle,
    operation: impl FnOnce(AppHandle) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || operation(app))
        .await
        .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?
}

#[tauri::command]
pub async fn workspace_pick_file(app: AppHandle) -> Result<Option<String>> {
    blocking(app, |app| {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file
            .into_path()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        let path = app
            .state::<AppState>()
            .scope
            .lock()
            .unwrap()
            .grant_file(&path)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
pub async fn workspace_pick_folder(app: AppHandle) -> Result<Option<String>> {
    blocking(app, |app| {
        let Some(folder) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let path = folder
            .into_path()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        let path = app
            .state::<AppState>()
            .scope
            .lock()
            .unwrap()
            .grant_folder(&path)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
pub async fn workspace_list(app: AppHandle, path: String) -> Result<Vec<Entry>> {
    blocking(app, move |app| {
        let path = app
            .state::<AppState>()
            .scope
            .lock()
            .unwrap()
            .check_document(Path::new(&path))?;
        let mut entries = Vec::new();
        for entry in std::fs::read_dir(path)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let kind = if entry.file_type()?.is_dir() {
                "folder"
            } else {
                let extension = entry
                    .path()
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                if ["md", "markdown", "mdown", "mkd"].contains(&extension.as_str()) {
                    "file"
                } else if ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"]
                    .contains(&extension.as_str())
                {
                    "image"
                } else {
                    continue;
                }
            };
            entries.push(Entry {
                name,
                path: entry.path().to_string_lossy().into_owned(),
                kind,
            });
        }
        entries.sort_by(|a, b| (a.kind != "folder", &a.name).cmp(&(b.kind != "folder", &b.name)));
        Ok(entries)
    })
    .await
}

#[tauri::command]
pub async fn docs_open(app: AppHandle, path: String) -> Result<OpenedDoc> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let path = state
            .scope
            .lock()
            .unwrap()
            .check_document(Path::new(&path))?;
        let existing = state
            .documents
            .lock()
            .unwrap()
            .iter()
            .find(|(_, record)| record.path == path)
            .map(|(id, record)| (id.clone(), record.actor.clone()));
        if let Some((id, actor)) = existing {
            return Ok(OpenedDoc {
                id,
                path: path.to_string_lossy().into_owned(),
                loaded: actor.read()?,
            });
        }
        let id = format!("doc-{}", state.next_id.fetch_add(1, Ordering::Relaxed));
        let event_id = id.clone();
        let event_app = app.clone();
        let recovery_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?
            .join("recovery");
        let (actor, loaded) = DocumentActor::open(&path, &recovery_dir, move |event| {
            if let Some(window) = event_app.get_webview_window("main") {
                match event {
                    DiskEvent::Changed(loaded) => {
                        let _ = window.emit(
                            "doc:changed-on-disk",
                            DiskChange {
                                id: event_id.clone(),
                                loaded,
                            },
                        );
                    }
                    DiskEvent::Removed => {
                        let _ = window.emit("doc:removed", event_id.clone());
                    }
                }
            }
        })?;
        state.documents.lock().unwrap().insert(
            id.clone(),
            Record {
                path: path.clone(),
                actor,
            },
        );
        Ok(OpenedDoc {
            id,
            path: path.to_string_lossy().into_owned(),
            loaded,
        })
    })
    .await
}

#[tauri::command]
pub async fn docs_save(app: AppHandle, id: String, request: SaveRequest) -> Result<SaveOutcome> {
    blocking(app, move |app| {
        let actor = app
            .state::<AppState>()
            .documents
            .lock()
            .unwrap()
            .get(&id)
            .map(|record| record.actor.clone())
            .ok_or_else(|| FileError::new(ErrorKind::OutOfScope, "unknown document id"))?;
        actor.save(request)
    })
    .await
}

#[tauri::command]
pub async fn docs_save_as(
    app: AppHandle,
    text: String,
    default_name: Option<String>,
) -> Result<Option<OpenedDoc>> {
    blocking(app, move |app| {
        let suggested = default_name
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| "untitled.md".to_string());
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(&suggested)
            .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = file
            .into_path()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        if path.extension().is_none() {
            path.set_extension("md");
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, text.as_bytes())?;
        let state = app.state::<AppState>();
        let path = state.scope.lock().unwrap().grant_file(&path)?;
        let existing_id = state
            .documents
            .lock()
            .unwrap()
            .iter()
            .find(|(_, record)| record.path == path)
            .map(|(id, _)| id.clone());
        if let Some(id) = existing_id {
            let actor = state
                .documents
                .lock()
                .unwrap()
                .get(&id)
                .map(|record| record.actor.clone())
                .unwrap();
            return Ok(Some(OpenedDoc {
                id,
                path: path.to_string_lossy().into_owned(),
                loaded: actor.read()?,
            }));
        }
        let id = format!("doc-{}", state.next_id.fetch_add(1, Ordering::Relaxed));
        let event_id = id.clone();
        let event_app = app.clone();
        let recovery_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?
            .join("recovery");
        let (actor, loaded) = DocumentActor::open(&path, &recovery_dir, move |event| {
            if let Some(window) = event_app.get_webview_window("main") {
                match event {
                    DiskEvent::Changed(loaded) => {
                        let _ = window.emit(
                            "doc:changed-on-disk",
                            DiskChange {
                                id: event_id.clone(),
                                loaded,
                            },
                        );
                    }
                    DiskEvent::Removed => {
                        let _ = window.emit("doc:removed", event_id.clone());
                    }
                }
            }
        })?;
        state.documents.lock().unwrap().insert(
            id.clone(),
            Record {
                path: path.clone(),
                actor,
            },
        );
        Ok(Some(OpenedDoc {
            id,
            path: path.to_string_lossy().into_owned(),
            loaded,
        }))
    })
    .await
}

#[tauri::command]
pub async fn docs_close(app: AppHandle, id: String) -> Result<()> {
    blocking(app, move |app| {
        app.state::<AppState>()
            .documents
            .lock()
            .unwrap()
            .remove(&id);
        Ok(())
    })
    .await
}

pub fn grant_launch_paths(app: &AppHandle, paths: impl Iterator<Item = String>, cwd: &Path) {
    let state = app.state::<AppState>();
    for value in paths {
        if value.starts_with('-') {
            continue;
        }
        let path = PathBuf::from(value);
        let path = if path.is_absolute() {
            path
        } else {
            cwd.join(path)
        };
        let result = if path.is_dir() {
            state.scope.lock().unwrap().grant_folder(&path)
        } else {
            state.scope.lock().unwrap().grant_file(&path)
        };
        if let Ok(path) = result {
            state
                .pending_paths
                .lock()
                .unwrap()
                .push(path.to_string_lossy().into_owned());
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Startup {
    paths: Vec<String>,
    os: &'static str,
    version: &'static str,
    build: &'static str,
    ready_ms: f64,
    benchmark: bool,
    smoke: bool,
}

#[tauri::command]
pub fn app_ready(app: AppHandle) -> Result<Startup> {
    let state = app.state::<AppState>();
    state.frontend_ready.store(true, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window("main") {
        window
            .show()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
    }
    Ok(Startup {
        paths: std::mem::take(&mut *state.pending_paths.lock().unwrap()),
        os: std::env::consts::OS,
        version: env!("CARGO_PKG_VERSION"),
        build: if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        },
        ready_ms: state.started.elapsed().as_secs_f64() * 1000.0,
        benchmark: state.benchmark_output.is_some(),
        smoke: state.benchmark_output.is_some() && std::env::var_os("MDV_M0_SMOKE").is_some(),
    })
}

#[tauri::command]
pub fn app_close(app: AppHandle) -> Result<()> {
    app.state::<AppState>()
        .allow_close
        .store(true, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window("main") {
        window
            .close()
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn app_benchmark_checkpoint(app: AppHandle, stage: BenchmarkStage) -> Result<()> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let path = state.benchmark_output.as_ref().ok_or_else(|| {
            FileError::new(ErrorKind::OutOfScope, "benchmark launch flag was not set")
        })?;
        std::fs::write(
            path.with_extension("progress.json"),
            serde_json::to_vec(&stage)
                .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?,
        )?;
        Ok(())
    })
    .await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BenchmarkStage {
    ExternalChange,
    SecondInstance,
}

#[tauri::command]
pub async fn app_benchmark_finish(app: AppHandle, mut report: serde_json::Value) -> Result<()> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let path = state.benchmark_output.as_ref().ok_or_else(|| {
            FileError::new(ErrorKind::OutOfScope, "benchmark launch flag was not set")
        })?;
        report["nativeMemory"] = serde_json::to_value(diagnostics::memory())
            .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?;
        report["nativeTotalMs"] = serde_json::json!(state.started.elapsed().as_secs_f64() * 1000.0);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(
            path,
            serde_json::to_vec_pretty(&report)
                .map_err(|error| FileError::new(ErrorKind::Io, error.to_string()))?,
        )?;
        app.exit(0);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn shell_open_external(app: AppHandle, url: String) -> Result<()> {
    blocking(app, move |_| {
        let parsed = tauri::Url::parse(&url)
            .map_err(|_| FileError::new(ErrorKind::OutOfScope, "invalid external URL"))?;
        if !["http", "https", "mailto"].contains(&parsed.scheme()) {
            return Err(FileError::new(
                ErrorKind::OutOfScope,
                "unsupported external protocol",
            ));
        }
        #[cfg(windows)]
        {
            let wide: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
            let result = unsafe {
                windows_sys::Win32::UI::Shell::ShellExecuteW(
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    wide.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                )
            };
            if result as isize <= 32 {
                return Err(FileError::new(ErrorKind::Io, "ShellExecuteW failed"));
            }
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(url).spawn()?;
        }
        #[cfg(target_os = "linux")]
        {
            std::process::Command::new("xdg-open").arg(url).spawn()?;
        }
        Ok(())
    })
    .await
}
