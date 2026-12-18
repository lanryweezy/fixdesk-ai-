use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;

fn resolve_input_sidecar() -> Option<PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "fixdesk-input.exe"
    } else {
        "fixdesk-input"
    };
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            candidates.push(dir.join("binaries").join(bin_name));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("sidecars")
                .join("fixdesk-input")
                .join("target")
                .join("release")
                .join(bin_name),
        );
        candidates.push(
            cwd.join("..")
                .join("sidecars")
                .join("fixdesk-input")
                .join("target")
                .join("release")
                .join(bin_name),
        );
    }
    candidates.into_iter().find(|p| p.exists())
}

fn run_sidecar_json(args: &[&str]) -> Value {
    let Some(bin) = resolve_input_sidecar() else {
        return json!({ "ok": false, "error": "fixdesk-input Rust sidecar not found" });
    };
    match Command::new(&bin).args(args).output() {
        Ok(out) => {
            let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
            serde_json::from_str::<Value>(&txt).unwrap_or_else(|_| {
                json!({
                    "ok": out.status.success(),
                    "error": String::from_utf8_lossy(&out.stderr).trim().to_string()
                })
            })
        }
        Err(e) => json!({ "ok": false, "error": format!("Failed to spawn fixdesk-input: {e}") }),
    }
}

#[tauri::command]
fn get_platform_info() -> Value {
    json!({
        "runtime": "tauri-rust",
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "sidecarAvailable": resolve_input_sidecar().is_some()
    })
}

#[tauri::command]
fn get_input_driver_status() -> Value {
    let chk = run_sidecar_json(&["--check"]);
    json!({
        "name": "fixdesk-input (Rust Tauri)",
        "available": chk.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
        "armed": true,
        "platform": std::env::consts::OS,
        "display": chk.get("display").cloned().unwrap_or(Value::Null)
    })
}

#[tauri::command]
fn get_ui_tree() -> Value {
    run_sidecar_json(&["--ui-tree"])
}

#[tauri::command]
fn get_screen_ocr() -> Value {
    run_sidecar_json(&["--ocr"])
}

#[tauri::command]
fn get_open_windows() -> Value {
    run_sidecar_json(&["--windows"])
}

#[tauri::command]
fn execute_input_action(action: Value) -> Value {
    let serialized = match serde_json::to_string(&action) {
        Ok(s) => s,
        Err(e) => return json!({ "ok": false, "error": format!("Invalid action payload: {e}") }),
    };
    run_sidecar_json(&["--action-json", &serialized])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            get_input_driver_status,
            get_ui_tree,
            get_screen_ocr,
            get_open_windows,
            execute_input_action
        ])
        .run(tauri::generate_context!())
        .expect("error while running FixDesk AI Tauri application");
}
