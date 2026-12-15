use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{AppHandle, Manager, State};

#[tauri::command]
fn signal(action: String, state: State<'_, AtomicUsize>) -> Result<usize, String> {
    match action.as_str() {
        "read" => Ok(state.load(Ordering::Relaxed) % 3),
        "next" => Ok((state.fetch_add(1, Ordering::Relaxed) % 3 + 1) % 3),
        "reset" => {
            state.store(0, Ordering::Relaxed);
            Ok(0)
        }
        _ => Err("Unknown signal".into()),
    }
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .manage(AtomicUsize::new(0))
        .setup(|app| {
            let cpu = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x86_64"
            };
            let window = app.get_webview_window("main").ok_or("Missing window")?;
            window.set_title(&format!("Signal Desk ({cpu})"))?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![signal, quit])
        .run(tauri::generate_context!())
        .expect("Signal Desk could not start");
}
