use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputAction {
    #[serde(rename = "type")]
    action_type: String,
    x: Option<f64>,
    y: Option<f64>,
    button: Option<String>,
    key: Option<String>,
    modifiers: Option<Vec<String>>,
    text: Option<String>,
    delta_x: Option<i32>,
    delta_y: Option<i32>,
}

#[derive(Debug, Serialize)]
struct ActionResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    driver: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    platform: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    display: Option<(i32, i32)>,
}

fn ok_response() -> ActionResponse {
    ActionResponse {
        ok: true,
        error: None,
        driver: None,
        platform: None,
        display: None,
    }
}

fn err_response(msg: impl Into<String>) -> ActionResponse {
    ActionResponse {
        ok: false,
        error: Some(msg.into()),
        driver: None,
        platform: None,
        display: None,
    }
}

fn clamp_normalized_coord(norm: f64, span: i32) -> i32 {
    if span <= 1 {
        return 0;
    }
    let clamped = norm.clamp(0.0, 1.0);
    (clamped * (span - 1) as f64).round() as i32
}

fn map_button(name: Option<&str>) -> Button {
    match name.unwrap_or("left").to_lowercase().as_str() {
        "right" => Button::Right,
        "middle" => Button::Middle,
        _ => Button::Left,
    }
}

fn map_dom_key(key_name: &str) -> Option<Key> {
    match key_name {
        "Enter" | "Return" => Some(Key::Return),
        "Backspace" => Some(Key::Backspace),
        "Tab" => Some(Key::Tab),
        "Escape" | "Esc" => Some(Key::Escape),
        " " | "Space" | "Spacebar" => Some(Key::Space),
        "Delete" | "Del" => Some(Key::Delete),
        "Home" => Some(Key::Home),
        "End" => Some(Key::End),
        "PageUp" => Some(Key::PageUp),
        "PageDown" => Some(Key::PageDown),
        "ArrowUp" | "Up" => Some(Key::UpArrow),
        "ArrowDown" | "Down" => Some(Key::DownArrow),
        "ArrowLeft" | "Left" => Some(Key::LeftArrow),
        "ArrowRight" | "Right" => Some(Key::RightArrow),
        "Control" | "Ctrl" => Some(Key::Control),
        "Shift" => Some(Key::Shift),
        "Alt" | "Option" => Some(Key::Alt),
        "Meta" | "Super" | "Command" | "OS" => Some(Key::Meta),
        "CapsLock" => Some(Key::CapsLock),
        "F1" => Some(Key::F1),
        "F2" => Some(Key::F2),
        "F3" => Some(Key::F3),
        "F4" => Some(Key::F4),
        "F5" => Some(Key::F5),
        "F6" => Some(Key::F6),
        "F7" => Some(Key::F7),
        "F8" => Some(Key::F8),
        "F9" => Some(Key::F9),
        "F10" => Some(Key::F10),
        "F11" => Some(Key::F11),
        "F12" => Some(Key::F12),
        other => {
            let mut chars = other.chars();
            match (chars.next(), chars.next()) {
                (Some(ch), None) => Some(Key::Unicode(ch)),
                _ => None,
            }
        }
    }
}

fn map_modifier(name: &str) -> Option<Key> {
    match name.to_lowercase().as_str() {
        "ctrl" | "control" => Some(Key::Control),
        "shift" => Some(Key::Shift),
        "alt" | "option" => Some(Key::Alt),
        "meta" | "cmd" | "command" | "super" | "win" => Some(Key::Meta),
        _ => None,
    }
}

fn move_if_present(enigo: &mut Enigo, x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    if let (Some(nx), Some(ny)) = (x, y) {
        let (width, height) = enigo
            .main_display()
            .map_err(|e| format!("Failed to read display dimensions: {e}"))?;
        let abs_x = clamp_normalized_coord(nx, width);
        let abs_y = clamp_normalized_coord(ny, height);
        enigo
            .move_mouse(abs_x, abs_y, Coordinate::Abs)
            .map_err(|e| format!("Failed to move mouse: {e}"))?;
    }
    Ok(())
}

fn execute_action_inner(enigo: &mut Enigo, action: &InputAction) -> Result<(), String> {
    match action.action_type.as_str() {
        "move" => {
            if action.x.is_none() || action.y.is_none() {
                Err("Missing normalized x or y coordinate for move action".to_string())
            } else {
                move_if_present(enigo, action.x, action.y)
            }
        }
        "click" => {
            move_if_present(enigo, action.x, action.y)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Click)
                .map_err(|e| format!("Failed to click: {e}"))
        }
        "right_click" => {
            move_if_present(enigo, action.x, action.y)?;
            enigo
                .button(Button::Right, Direction::Click)
                .map_err(|e| format!("Failed to right-click: {e}"))
        }
        "double_click" => {
            move_if_present(enigo, action.x, action.y)?;
            enigo
                .button(Button::Left, Direction::Click)
                .map_err(|e| format!("Failed first click: {e}"))?;
            enigo
                .button(Button::Left, Direction::Click)
                .map_err(|e| format!("Failed second click: {e}"))
        }
        "mouse_down" => {
            move_if_present(enigo, action.x, action.y)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Press)
                .map_err(|e| format!("Failed to press mouse button: {e}"))
        }
        "mouse_up" => {
            move_if_present(enigo, action.x, action.y)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Release)
                .map_err(|e| format!("Failed to release mouse button: {e}"))
        }
        "scroll" => {
            let dy = action.delta_y.unwrap_or(0);
            let dx = action.delta_x.unwrap_or(0);
            if dy != 0 {
                enigo
                    .scroll(dy, Axis::Vertical)
                    .map_err(|e| format!("Failed vertical scroll: {e}"))?;
            }
            if dx != 0 {
                enigo
                    .scroll(dx, Axis::Horizontal)
                    .map_err(|e| format!("Failed horizontal scroll: {e}"))?;
            }
            Ok(())
        }
        "key" => {
            let key_str = action
                .key
                .as_deref()
                .ok_or_else(|| "Missing 'key' field".to_string())?;
            let mapped = map_dom_key(key_str)
                .ok_or_else(|| format!("Unsupported key name: {key_str}"))?;

            let mut held_mods = Vec::new();
            if let Some(mods) = &action.modifiers {
                for m in mods {
                    if let Some(mod_key) = map_modifier(m) {
                        if enigo.key(mod_key, Direction::Press).is_ok() {
                            held_mods.push(mod_key);
                        }
                    }
                }
            }

            let tap_res = enigo
                .key(mapped, Direction::Click)
                .map_err(|e| format!("Failed to tap key {key_str}: {e}"));

            for mod_key in held_mods.into_iter().rev() {
                let _ = enigo.key(mod_key, Direction::Release);
            }
            tap_res
        }
        "type" => {
            let text = action
                .text
                .as_deref()
                .ok_or_else(|| "Missing 'text' field".to_string())?;
            enigo
                .text(text)
                .map_err(|e| format!("Failed to type text: {e}"))
        }
        other => Err(format!("Unknown input action type: {other}")),
    }
}

fn execute_action(enigo: &mut Enigo, action: &InputAction, dry_run: bool) -> ActionResponse {
    if action.action_type == "ping" {
        let display = enigo.main_display().ok();
        return ActionResponse {
            ok: true,
            error: None,
            driver: Some("fixdesk-input"),
            platform: Some(std::env::consts::OS),
            display,
        };
    }

    if dry_run {
        if action.action_type == "key" {
            let key_str = match action.key.as_deref() {
                Some(k) => k,
                None => return err_response("Missing 'key' field for key action"),
            };
            if map_dom_key(key_str).is_none() {
                return err_response(format!("Unsupported key: {key_str}"));
            }
        }
        return ok_response();
    }

    match execute_action_inner(enigo, action) {
        Ok(()) => ok_response(),
        Err(msg) => err_response(msg),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dry_run = args.iter().any(|a| a == "--dry-run");
    let daemon = args.iter().any(|a| a == "--daemon");
    let check = args.iter().any(|a| a == "--check");

    let mut enigo = match Enigo::new(&Settings::default()) {
        Ok(instance) => instance,
        Err(err) => {
            let resp = err_response(format!("Failed to initialize Enigo input driver: {err}"));
            println!("{}", serde_json::to_string(&resp).unwrap_or_default());
            std::process::exit(1);
        }
    };

    if check {
        let resp = execute_action(
            &mut enigo,
            &InputAction {
                action_type: "ping".to_string(),
                x: None,
                y: None,
                button: None,
                key: None,
                modifiers: None,
                text: None,
                delta_x: None,
                delta_y: None,
            },
            dry_run,
        );
        println!("{}", serde_json::to_string(&resp).unwrap_or_default());
        return;
    }

    if let Some(pos) = args.iter().position(|a| a == "--action-json") {
        let raw_json = match args.get(pos + 1) {
            Some(s) => s,
            None => {
                println!(
                    "{}",
                    serde_json::to_string(&err_response("Missing JSON value after --action-json"))
                        .unwrap_or_default()
                );
                std::process::exit(1);
            }
        };
        let resp = match serde_json::from_str::<InputAction>(raw_json) {
            Ok(action) => execute_action(&mut enigo, &action, dry_run),
            Err(e) => err_response(format!("Invalid action JSON: {e}")),
        };
        println!("{}", serde_json::to_string(&resp).unwrap_or_default());
        if !resp.ok {
            std::process::exit(1);
        }
        return;
    }

    if daemon {
        let stdin = io::stdin();
        let mut stdout = io::stdout();
        for line_res in stdin.lock().lines() {
            let line = match line_res {
                Ok(l) => l,
                Err(_) => break,
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let resp = match serde_json::from_str::<InputAction>(trimmed) {
                Ok(action) => execute_action(&mut enigo, &action, dry_run),
                Err(e) => err_response(format!("Invalid action JSON: {e}")),
            };
            if let Ok(serialized) = serde_json::to_string(&resp) {
                let _ = writeln!(stdout, "{serialized}");
                let _ = stdout.flush();
            }
        }
        return;
    }

    eprintln!("Usage: fixdesk-input [--check | --daemon | --action-json '<json>'] [--dry-run]");
    std::process::exit(2);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_normalized_coordinates_safely() {
        assert_eq!(clamp_normalized_coord(0.0, 1920), 0);
        assert_eq!(clamp_normalized_coord(1.0, 1920), 1919);
        assert_eq!(clamp_normalized_coord(0.5, 1080), 540);
        assert_eq!(clamp_normalized_coord(-0.5, 1920), 0);
        assert_eq!(clamp_normalized_coord(1.5, 1920), 1919);
    }

    #[test]
    fn maps_common_dom_keys_and_modifiers() {
        assert_eq!(map_dom_key("Enter"), Some(Key::Return));
        assert_eq!(map_dom_key("ArrowUp"), Some(Key::UpArrow));
        assert_eq!(map_dom_key("Escape"), Some(Key::Escape));
        assert_eq!(map_dom_key("a"), Some(Key::Unicode('a')));
        assert_eq!(map_dom_key("UnknownDeadKey"), None);
        assert_eq!(map_modifier("ctrl"), Some(Key::Control));
        assert_eq!(map_modifier("cmd"), Some(Key::Meta));
    }

    #[test]
    fn parses_json_actions_cleanly() {
        let raw = r#"{"type":"key","key":"c","modifiers":["ctrl"]}"#;
        let action: InputAction = serde_json::from_str(raw).expect("valid action JSON");
        assert_eq!(action.action_type, "key");
        assert_eq!(action.key.as_deref(), Some("c"));
        assert_eq!(action.modifiers.unwrap(), vec!["ctrl"]);
    }
}
