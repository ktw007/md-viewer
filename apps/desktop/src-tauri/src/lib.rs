mod assets;
mod commands;
mod diagnostics;

use md_viewer_core::{actor::DocumentActor, scope::AccessScope};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Instant,
};
use tauri::{Emitter, Manager};

struct Record {
    path: PathBuf,
    actor: DocumentActor,
}
struct AppState {
    scope: Mutex<AccessScope>,
    documents: Mutex<HashMap<String, Record>>,
    pending_paths: Mutex<Vec<String>>,
    next_id: AtomicU64,
    frontend_ready: AtomicBool,
    allow_close: AtomicBool,
    started: Instant,
    benchmark_output: Option<PathBuf>,
}

pub fn run() {
    let state = AppState {
        scope: Mutex::new(AccessScope::default()),
        documents: Mutex::new(HashMap::new()),
        pending_paths: Mutex::new(Vec::new()),
        next_id: AtomicU64::new(1),
        frontend_ready: AtomicBool::new(false),
        allow_close: AtomicBool::new(false),
        started: Instant::now(),
        benchmark_output: std::env::var_os("MDV_M0_BENCHMARK_OUTPUT").map(PathBuf::from),
    };
    tauri::Builder::default()
        .manage(state)
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            commands::grant_launch_paths(app, args.into_iter().skip(1), &PathBuf::from(cwd));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let paths =
                    std::mem::take(&mut *app.state::<AppState>().pending_paths.lock().unwrap());
                let _ = window.emit("app:open-paths", paths);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("mddoc", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(assets::serve(&app, &request));
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::workspace_pick_file,
            commands::workspace_pick_folder,
            commands::workspace_list,
            commands::docs_open,
            commands::docs_save,
            commands::docs_save_as,
            commands::docs_close,
            commands::app_ready,
            commands::app_close,
            commands::app_benchmark_finish,
            commands::app_benchmark_checkpoint,
            commands::shell_open_external
        ])
        .setup(|app| {
            commands::grant_launch_paths(
                app.handle(),
                std::env::args().skip(1),
                &std::env::current_dir()?,
            );
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::Focused(true) => {
                        for record in handle
                            .state::<AppState>()
                            .documents
                            .lock()
                            .unwrap()
                            .values()
                        {
                            record.actor.inspect();
                        }
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let state = handle.state::<AppState>();
                        if state.frontend_ready.load(Ordering::Relaxed)
                            && !state.allow_close.load(Ordering::Relaxed)
                        {
                            api.prevent_close();
                            if let Some(window) = handle.get_webview_window("main") {
                                let _ = window.emit("app:close-requested", ());
                            }
                        }
                    }
                    tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        commands::grant_launch_paths(
                            &handle,
                            paths.iter().map(|p| p.to_string_lossy().into_owned()),
                            &PathBuf::new(),
                        );
                        let paths = std::mem::take(
                            &mut *handle.state::<AppState>().pending_paths.lock().unwrap(),
                        );
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.emit("app:open-paths", paths);
                        }
                    }
                    _ => {}
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("unable to run md-viewer M0");
}
