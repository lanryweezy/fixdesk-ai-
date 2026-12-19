use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DisplayBounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputAction {
    #[serde(rename = "type")]
    action_type: String,
    x: Option<f64>,
    y: Option<f64>,
    from_x: Option<f64>,
    from_y: Option<f64>,
    display_bounds: Option<DisplayBounds>,
    button: Option<String>,
    key: Option<String>,
    modifiers: Option<Vec<String>>,
    keys: Option<Vec<String>>,
    text: Option<String>,
    press_enter: Option<bool>,
    replace_existing: Option<bool>,
    actions: Option<Vec<InputAction>>,
    window_title: Option<String>,
    window_op: Option<String>,
    url: Option<String>,
    app_name: Option<String>,
    target_name: Option<String>,
    option_value: Option<String>,
    control_type: Option<String>,
    delta_x: Option<i32>,
    delta_y: Option<i32>,
    duration_ms: Option<u64>,
    timeout_ms: Option<u64>,
    steps: Option<u32>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<(i32, i32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
}

fn ok_response() -> ActionResponse {
    ActionResponse {
        ok: true,
        error: None,
        driver: None,
        platform: None,
        display: None,
        cursor: None,
        value: None,
    }
}

fn ok_value_response(val: String) -> ActionResponse {
    ActionResponse {
        ok: true,
        error: None,
        driver: None,
        platform: None,
        display: None,
        cursor: None,
        value: Some(val),
    }
}

fn err_response(msg: impl Into<String>) -> ActionResponse {
    ActionResponse {
        ok: false,
        error: Some(msg.into()),
        driver: None,
        platform: None,
        display: None,
        cursor: None,
        value: None,
    }
}

fn clamp_normalized_coord(norm: f64, span: i32) -> i32 {
    if span <= 1 {
        return 0;
    }
    let clamped = norm.clamp(0.0, 1.0);
    (clamped * (span - 1) as f64).round() as i32
}

fn interpolate_drag_points(
    start_x: i32,
    start_y: i32,
    end_x: i32,
    end_y: i32,
    steps: u32,
) -> Vec<(i32, i32)> {
    let clamped_steps = steps.clamp(2, 60);
    let mut points = Vec::with_capacity(clamped_steps as usize);
    for i in 1..=clamped_steps {
        let t = i as f64 / clamped_steps as f64;
        let px = (start_x as f64 + (end_x - start_x) as f64 * t).round() as i32;
        let py = (start_y as f64 + (end_y - start_y) as f64 * t).round() as i32;
        points.push((px, py));
    }
    points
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
        "Enter" | "Return" | "enter" | "return" => Some(Key::Return),
        "Backspace" | "backspace" => Some(Key::Backspace),
        "Tab" | "tab" => Some(Key::Tab),
        "Escape" | "Esc" | "escape" | "esc" => Some(Key::Escape),
        " " | "Space" | "Spacebar" | "space" => Some(Key::Space),
        "Delete" | "Del" | "delete" | "del" => Some(Key::Delete),
        "Home" | "home" => Some(Key::Home),
        "End" | "end" => Some(Key::End),
        "PageUp" | "pageup" => Some(Key::PageUp),
        "PageDown" | "pagedown" => Some(Key::PageDown),
        "ArrowUp" | "Up" | "up" => Some(Key::UpArrow),
        "ArrowDown" | "Down" | "down" => Some(Key::DownArrow),
        "ArrowLeft" | "Left" | "left" => Some(Key::LeftArrow),
        "ArrowRight" | "Right" | "right" => Some(Key::RightArrow),
        "Control" | "Ctrl" | "ctrl" | "control" => Some(Key::Control),
        "Shift" | "shift" => Some(Key::Shift),
        "Alt" | "Option" | "alt" | "option" => Some(Key::Alt),
        "Meta" | "Super" | "Command" | "OS" | "Win" | "win" | "cmd" | "meta" | "super" => {
            Some(Key::Meta)
        }
        "CapsLock" => Some(Key::CapsLock),
        "F1" | "f1" => Some(Key::F1),
        "F2" | "f2" => Some(Key::F2),
        "F3" | "f3" => Some(Key::F3),
        "F4" | "f4" => Some(Key::F4),
        "F5" | "f5" => Some(Key::F5),
        "F6" | "f6" => Some(Key::F6),
        "F7" | "f7" => Some(Key::F7),
        "F8" | "f8" => Some(Key::F8),
        "F9" | "f9" => Some(Key::F9),
        "F10" | "f10" => Some(Key::F10),
        "F11" | "f11" => Some(Key::F11),
        "F12" | "f12" => Some(Key::F12),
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
        "meta" | "cmd" | "command" | "super" | "win" | "os" => Some(Key::Meta),
        _ => None,
    }
}

fn resolve_abs_point(
    enigo: &Enigo,
    x: f64,
    y: f64,
    bounds: Option<&DisplayBounds>,
) -> Result<(i32, i32), String> {
    if let Some(b) = bounds {
        if b.width > 1 && b.height > 1 {
            let px = b.x + clamp_normalized_coord(x, b.width);
            let py = b.y + clamp_normalized_coord(y, b.height);
            return Ok((px, py));
        }
    }
    let (width, height) = enigo
        .main_display()
        .map_err(|e| format!("Failed to read display dimensions: {e}"))?;
    Ok((clamp_normalized_coord(x, width), clamp_normalized_coord(y, height)))
}

fn move_if_present(
    enigo: &mut Enigo,
    x: Option<f64>,
    y: Option<f64>,
    bounds: Option<&DisplayBounds>,
) -> Result<(), String> {
    if let (Some(nx), Some(ny)) = (x, y) {
        let (abs_x, abs_y) = resolve_abs_point(enigo, nx, ny, bounds)?;
        enigo
            .move_mouse(abs_x, abs_y, Coordinate::Abs)
            .map_err(|e| format!("Failed to move mouse: {e}"))?;
    }
    Ok(())
}

fn execute_hotkey_chord(enigo: &mut Enigo, keys: &[String]) -> Result<(), String> {
    if keys.is_empty() {
        return Err("Hotkey requires at least one key".to_string());
    }
    if keys.len() == 1 {
        let mapped = map_dom_key(&keys[0])
            .ok_or_else(|| format!("Unsupported key name: {}", keys[0]))?;
        return enigo
            .key(mapped, Direction::Click)
            .map_err(|e| format!("Failed to tap key {}: {e}", keys[0]));
    }

    let mut held = Vec::new();
    let (mods, final_key_slice) = keys.split_at(keys.len() - 1);
    let final_key_name = &final_key_slice[0];
    let final_mapped = map_dom_key(final_key_name)
        .ok_or_else(|| format!("Unsupported hotkey target: {final_key_name}"))?;

    for m in mods {
        let mod_key = map_modifier(m)
            .or_else(|| map_dom_key(m))
            .ok_or_else(|| format!("Unsupported modifier key: {m}"))?;
        if let Err(e) = enigo.key(mod_key, Direction::Press) {
            for prev in held.into_iter().rev() {
                let _ = enigo.key(prev, Direction::Release);
            }
            return Err(format!("Failed to hold modifier {m}: {e}"));
        }
        held.push(mod_key);
    }

    thread::sleep(Duration::from_millis(15));
    let tap_res = enigo
        .key(final_mapped, Direction::Click)
        .map_err(|e| format!("Failed to tap hotkey {final_key_name}: {e}"));
    thread::sleep(Duration::from_millis(15));

    for prev in held.into_iter().rev() {
        let _ = enigo.key(prev, Direction::Release);
    }
    tap_res
}

fn execute_action_inner(enigo: &mut Enigo, action: &InputAction) -> Result<(), String> {
    let bounds = action.display_bounds.as_ref();
    match action.action_type.as_str() {
        "move" => {
            if action.x.is_none() || action.y.is_none() {
                Err("Missing normalized x or y coordinate for move action".to_string())
            } else {
                move_if_present(enigo, action.x, action.y, bounds)
            }
        }
        "hover" => {
            if action.x.is_none() || action.y.is_none() {
                return Err("Missing normalized x or y coordinate for hover action".to_string());
            }
            move_if_present(enigo, action.x, action.y, bounds)?;
            let dwell = action.duration_ms.unwrap_or(450).clamp(100, 3000);
            thread::sleep(Duration::from_millis(dwell));
            Ok(())
        }
        "click" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Click)
                .map_err(|e| format!("Failed to click: {e}"))
        }
        "right_click" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
            enigo
                .button(Button::Right, Direction::Click)
                .map_err(|e| format!("Failed to right-click: {e}"))
        }
        "double_click" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
            enigo
                .button(Button::Left, Direction::Click)
                .map_err(|e| format!("Failed first click: {e}"))?;
            thread::sleep(Duration::from_millis(45));
            enigo
                .button(Button::Left, Direction::Click)
                .map_err(|e| format!("Failed second click: {e}"))
        }
        "drag" => {
            let fx = action
                .from_x
                .ok_or_else(|| "Missing fromX coordinate for drag".to_string())?;
            let fy = action
                .from_y
                .ok_or_else(|| "Missing fromY coordinate for drag".to_string())?;
            let tx = action
                .x
                .ok_or_else(|| "Missing target x coordinate for drag".to_string())?;
            let ty = action
                .y
                .ok_or_else(|| "Missing target y coordinate for drag".to_string())?;
            let (sx, sy) = resolve_abs_point(enigo, fx, fy, bounds)?;
            let (ex, ey) = resolve_abs_point(enigo, tx, ty, bounds)?;
            let btn = map_button(action.button.as_deref());

            enigo
                .move_mouse(sx, sy, Coordinate::Abs)
                .map_err(|e| format!("Failed to move to drag origin: {e}"))?;
            thread::sleep(Duration::from_millis(25));
            enigo
                .button(btn, Direction::Press)
                .map_err(|e| format!("Failed to press drag button: {e}"))?;

            let points = interpolate_drag_points(sx, sy, ex, ey, action.steps.unwrap_or(14));
            let mut drag_err: Option<String> = None;
            for (px, py) in points {
                if let Err(e) = enigo.move_mouse(px, py, Coordinate::Abs) {
                    drag_err = Some(format!("Drag move failed: {e}"));
                    break;
                }
                thread::sleep(Duration::from_millis(12));
            }
            let release_res = enigo
                .button(btn, Direction::Release)
                .map_err(|e| format!("Failed to release drag button: {e}"));
            if let Some(err) = drag_err {
                return Err(err);
            }
            release_res
        }
        "mouse_down" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Press)
                .map_err(|e| format!("Failed to press mouse button: {e}"))
        }
        "mouse_up" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
            let btn = map_button(action.button.as_deref());
            enigo
                .button(btn, Direction::Release)
                .map_err(|e| format!("Failed to release mouse button: {e}"))
        }
        "scroll" => {
            move_if_present(enigo, action.x, action.y, bounds)?;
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
        "hotkey" => {
            let mut chord: Vec<String> = Vec::new();
            if let Some(keys) = &action.keys {
                chord.extend(keys.iter().cloned());
            } else {
                if let Some(mods) = &action.modifiers {
                    chord.extend(mods.iter().cloned());
                }
                if let Some(k) = &action.key {
                    chord.push(k.clone());
                }
            }
            execute_hotkey_chord(enigo, &chord)
        }
        "key" => {
            let key_str = action
                .key
                .as_deref()
                .ok_or_else(|| "Missing 'key' field".to_string())?;
            let mut chord = action.modifiers.clone().unwrap_or_default();
            chord.push(key_str.to_string());
            execute_hotkey_chord(enigo, &chord)
        }
        "type" => {
            let text = action
                .text
                .as_deref()
                .ok_or_else(|| "Missing 'text' field".to_string())?;
            if action.x.is_some() && action.y.is_some() {
                move_if_present(enigo, action.x, action.y, bounds)?;
                enigo
                    .button(Button::Left, Direction::Click)
                    .map_err(|e| format!("Failed to click before typing: {e}"))?;
                thread::sleep(Duration::from_millis(60));
            }
            if action.replace_existing.unwrap_or(false) {
                let select_all_mod = if cfg!(target_os = "macos") {
                    "meta"
                } else {
                    "ctrl"
                };
                execute_hotkey_chord(enigo, &[select_all_mod.to_string(), "a".to_string()])?;
                thread::sleep(Duration::from_millis(30));
                enigo
                    .key(Key::Backspace, Direction::Click)
                    .map_err(|e| format!("Failed to clear existing text: {e}"))?;
                thread::sleep(Duration::from_millis(30));
            }
            enigo
                .text(text)
                .map_err(|e| format!("Failed to type text: {e}"))?;
            if action.press_enter.unwrap_or(false) {
                thread::sleep(Duration::from_millis(40));
                enigo
                    .key(Key::Return, Direction::Click)
                    .map_err(|e| format!("Failed to press Enter after typing: {e}"))?;
            }
            Ok(())
        }
        "batch" => {
            let sub_actions = action
                .actions
                .as_ref()
                .ok_or_else(|| "Missing 'actions' array for batch".to_string())?;
            if sub_actions.is_empty() || sub_actions.len() > 12 {
                return Err("Batch must contain between 1 and 12 actions".to_string());
            }
            for sub in sub_actions {
                if sub.action_type == "batch" {
                    return Err("Nested batch actions are not allowed".to_string());
                }
                execute_action_inner(enigo, sub)?;
                thread::sleep(Duration::from_millis(25));
            }
            Ok(())
        }
        "paste_text" => {
            let text = action
                .text
                .as_deref()
                .ok_or_else(|| "Missing 'text' field for paste_text".to_string())?;
            if action.x.is_some() && action.y.is_some() {
                move_if_present(enigo, action.x, action.y, bounds)?;
                enigo
                    .button(Button::Left, Direction::Click)
                    .map_err(|e| format!("Failed to click before paste_text: {e}"))?;
                thread::sleep(Duration::from_millis(60));
            }
            if action.replace_existing.unwrap_or(false) {
                let select_all_mod = if cfg!(target_os = "macos") { "meta" } else { "ctrl" };
                execute_hotkey_chord(enigo, &[select_all_mod.to_string(), "a".to_string()])?;
                thread::sleep(Duration::from_millis(30));
            }
            set_os_clipboard(text)?;
            thread::sleep(Duration::from_millis(35));
            let paste_mod = if cfg!(target_os = "macos") { "meta" } else { "ctrl" };
            execute_hotkey_chord(enigo, &[paste_mod.to_string(), "v".to_string()])?;
            if action.press_enter.unwrap_or(false) {
                thread::sleep(Duration::from_millis(45));
                enigo
                    .key(Key::Return, Direction::Click)
                    .map_err(|e| format!("Failed to press Enter after paste_text: {e}"))?;
            }
            Ok(())
        }
        "focus_window" => {
            let query = action
                .window_title
                .as_deref()
                .or(action.target_name.as_deref())
                .or(action.text.as_deref())
                .ok_or_else(|| "Missing 'windowTitle' for focus_window".to_string())?;
            focus_os_window(query)
        }
        "ui_invoke" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_invoke".to_string())?;
            invoke_os_ui_element(name, action.control_type.as_deref(), "invoke", None)
        }
        "ui_toggle" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_toggle".to_string())?;
            invoke_os_ui_element(name, action.control_type.as_deref(), "toggle", None)
        }
        "ui_set_value" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_set_value".to_string())?;
            let val = action
                .text
                .as_deref()
                .ok_or_else(|| "Missing 'text' for ui_set_value".to_string())?;
            invoke_os_ui_element(name, action.control_type.as_deref(), "set_value", Some(val))
        }
        "ui_select" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_select".to_string())?;
            let opt = action
                .option_value
                .as_deref()
                .or(action.text.as_deref())
                .ok_or_else(|| "Missing 'optionValue' for ui_select".to_string())?;
            select_os_ui_option(name, opt, action.control_type.as_deref())
        }
        "ui_read_value" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_read_value".to_string())?;
            let _ = read_os_ui_value(name, action.control_type.as_deref())?;
            Ok(())
        }
        "ui_expand_tree" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_expand_tree".to_string())?;
            expand_os_ui_tree_item(name)
        }
        "ui_scroll_into_view" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_scroll_into_view".to_string())?;
            scroll_os_ui_into_view(name)
        }
        "ui_click_tray" => {
            let name = action
                .target_name
                .as_deref()
                .ok_or_else(|| "Missing 'targetName' for ui_click_tray".to_string())?;
            click_os_tray_icon(name)
        }
        "read_clipboard" => {
            let _ = read_os_clipboard()?;
            Ok(())
        }
        "preflight_check" => {
            let _ = run_os_preflight(enigo);
            Ok(())
        }
        "window_action" => {
            let query = action
                .window_title
                .as_deref()
                .or(action.target_name.as_deref())
                .ok_or_else(|| "Missing 'windowTitle' for window_action".to_string())?;
            let op = action
                .window_op
                .as_deref()
                .ok_or_else(|| "Missing 'windowOp' for window_action".to_string())?;
            execute_os_window_action(query, op)
        }
        "wait_for_ui" => {
            let query = action
                .target_name
                .as_deref()
                .or(action.window_title.as_deref())
                .ok_or_else(|| "Missing 'targetName' or 'windowTitle' for wait_for_ui".to_string())?;
            let timeout = action.timeout_ms.or(action.duration_ms).unwrap_or(5000).clamp(300, 10_000);
            wait_for_os_ui(query, timeout)
        }
        "wait_for_screen_stable" => {
            let timeout = action.timeout_ms.or(action.duration_ms).unwrap_or(4000).clamp(300, 10_000);
            wait_for_os_screen_stable(timeout)
        }
        "launch_url" => {
            let raw_url = action
                .url
                .as_deref()
                .or(action.text.as_deref())
                .ok_or_else(|| "Missing 'url' for launch_url".to_string())?;
            launch_safe_url(raw_url)
        }
        "launch_app" => {
            let app = action
                .app_name
                .as_deref()
                .or(action.target_name.as_deref())
                .ok_or_else(|| "Missing 'appName' for launch_app".to_string())?;
            launch_safe_app(app)
        }
        "wait" => {
            let ms = action.duration_ms.unwrap_or(500).min(5000);
            thread::sleep(Duration::from_millis(ms));
            Ok(())
        }
        other => Err(format!("Unknown input action type: {other}")),
    }
}

fn validate_dry_run(action: &InputAction) -> Result<(), String> {
    match action.action_type.as_str() {
        "move" | "hover" => {
            if action.x.is_none() || action.y.is_none() {
                return Err(format!("Missing normalized x or y coordinate for {} action", action.action_type));
            }
        }
        "drag" => {
            if action.from_x.is_none()
                || action.from_y.is_none()
                || action.x.is_none()
                || action.y.is_none()
            {
                return Err("Drag requires fromX, fromY, x, and y coordinates".to_string());
            }
        }
        "key" => {
            let key_str = action
                .key
                .as_deref()
                .ok_or_else(|| "Missing 'key' field for key action".to_string())?;
            if map_dom_key(key_str).is_none() {
                return Err(format!("Unsupported key: {key_str}"));
            }
        }
        "hotkey" => {
            let mut chord: Vec<String> = Vec::new();
            if let Some(keys) = &action.keys {
                chord.extend(keys.iter().cloned());
            } else {
                if let Some(mods) = &action.modifiers {
                    chord.extend(mods.iter().cloned());
                }
                if let Some(k) = &action.key {
                    chord.push(k.clone());
                }
            }
            if chord.is_empty() {
                return Err("Hotkey requires at least one key".to_string());
            }
            for k in &chord {
                if map_modifier(k).is_none() && map_dom_key(k).is_none() {
                    return Err(format!("Unsupported hotkey member: {k}"));
                }
            }
        }
        "type" | "paste_text" => {
            if action.text.is_none() {
                return Err(format!("Missing 'text' field for {} action", action.action_type));
            }
        }
        "batch" => {
            let sub_actions = action
                .actions
                .as_ref()
                .ok_or_else(|| "Missing 'actions' array for batch".to_string())?;
            if sub_actions.is_empty() || sub_actions.len() > 12 {
                return Err("Batch must contain between 1 and 12 actions".to_string());
            }
            for sub in sub_actions {
                if sub.action_type == "batch" {
                    return Err("Nested batch actions are not allowed".to_string());
                }
                validate_dry_run(sub)?;
            }
        }
        "focus_window" => {
            if action.window_title.is_none() && action.target_name.is_none() && action.text.is_none() {
                return Err("focus_window requires windowTitle or targetName".to_string());
            }
        }
        "ui_invoke" | "ui_toggle" => {
            if action.target_name.is_none() {
                return Err(format!("{} requires targetName", action.action_type));
            }
        }
        "ui_set_value" => {
            if action.target_name.is_none() || action.text.is_none() {
                return Err("ui_set_value requires targetName and text".to_string());
            }
        }
        "ui_select" => {
            if action.target_name.is_none() || (action.option_value.is_none() && action.text.is_none()) {
                return Err("ui_select requires targetName and optionValue".to_string());
            }
        }
        "ui_read_value" => {
            if action.target_name.is_none() {
                return Err("ui_read_value requires targetName".to_string());
            }
        }
        "ui_expand_tree" | "ui_scroll_into_view" | "ui_click_tray" => {
            if action.target_name.is_none() {
                return Err(format!("{} requires targetName", action.action_type));
            }
        }
        "read_clipboard" | "preflight_check" => {}
        "window_action" => {
            if action.window_title.is_none() && action.target_name.is_none() {
                return Err("window_action requires windowTitle or targetName".to_string());
            }
            let op = action
                .window_op
                .as_deref()
                .unwrap_or("")
                .to_lowercase();
            if !matches!(op.as_str(), "maximize" | "minimize" | "restore" | "close") {
                return Err("window_action requires windowOp in [maximize, minimize, restore, close]".to_string());
            }
        }
        "wait_for_ui" => {
            if action.target_name.is_none() && action.window_title.is_none() {
                return Err("wait_for_ui requires targetName or windowTitle".to_string());
            }
        }
        "wait_for_screen_stable" => {}
        "launch_url" => {
            let raw_url = action
                .url
                .as_deref()
                .or(action.text.as_deref())
                .ok_or_else(|| "launch_url requires url".to_string())?;
            validate_safe_url(raw_url)?;
        }
        "launch_app" => {
            let app = action
                .app_name
                .as_deref()
                .or(action.target_name.as_deref())
                .ok_or_else(|| "launch_app requires appName".to_string())?;
            resolve_safe_app(app)?;
        }
        "click" | "right_click" | "double_click" | "mouse_down" | "mouse_up" | "scroll"
        | "wait" => {}
        other => return Err(format!("Unknown input action type: {other}")),
    }
    Ok(())
}

fn execute_action(enigo: &mut Enigo, action: &InputAction, dry_run: bool) -> ActionResponse {
    if action.action_type == "ping" {
        let display = enigo.main_display().ok();
        let cursor = enigo.location().ok();
        return ActionResponse {
            ok: true,
            error: None,
            driver: Some("fixdesk-input"),
            platform: Some(std::env::consts::OS),
            display,
            cursor,
            value: None,
        };
    }

    if dry_run {
        return match validate_dry_run(action) {
            Ok(()) => ok_response(),
            Err(msg) => err_response(msg),
        };
    }

    if action.action_type == "ui_read_value" {
        let name = match action.target_name.as_deref() {
            Some(n) => n,
            None => return err_response("Missing 'targetName' for ui_read_value"),
        };
        return match read_os_ui_value(name, action.control_type.as_deref()) {
            Ok(val) => ok_value_response(val),
            Err(msg) => err_response(msg),
        };
    }

    if action.action_type == "read_clipboard" {
        return match read_os_clipboard() {
            Ok(val) => ok_value_response(val),
            Err(msg) => err_response(msg),
        };
    }

    if action.action_type == "preflight_check" {
        let info = run_os_preflight(enigo);
        return ok_value_response(serde_json::to_string(&info).unwrap_or_default());
    }

    match execute_action_inner(enigo, action) {
        Ok(()) => ok_response(),
        Err(msg) => err_response(msg),
    }
}

fn run_os_preflight(enigo: &Enigo) -> serde_json::Value {
    let (lw, lh) = enigo.main_display().unwrap_or((1920, 1080));
    if cfg!(target_os = "windows") {
        let ps = format!(
            r#"
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public class Win32Pre {{
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}}
' -ErrorAction SilentlyContinue
try {{ [Win32Pre]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null }} catch {{}}
$physW = [Win32Pre]::GetSystemMetrics(0)
$physH = [Win32Pre]::GetSystemMetrics(1)
$monitors = [Math]::Max(1, [Win32Pre]::GetSystemMetrics(80))
$dpiPct = if ({lw} -gt 0 -and $physW -gt 0) {{ [Math]::Round(($physW / {lw}) * 100) }} else {{ 100 }}
$hwnd = [Win32Pre]::GetForegroundWindow()
$fgTitle = ''
$fgProc = ''
$uipiBlocked = $false
$agentAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$locked = $false
if (Get-Process -Name 'LogonUI' -ErrorAction SilentlyContinue) {{ $locked = $true }}
if ($hwnd -ne [IntPtr]::Zero) {{
  $pidOut = [uint32]0
  [Win32Pre]::GetWindowThreadProcessId($hwnd, [ref]$pidOut) | Out-Null
  if ($pidOut -gt 0) {{
    try {{
      $p = Get-Process -Id $pidOut -ErrorAction Stop
      $fgProc = [string]$p.ProcessName
      $fgTitle = [string]$p.MainWindowTitle
      if ($fgProc -eq 'LockApp' -or $fgProc -eq 'LogonUI') {{ $locked = $true }}
      try {{ $null = $p.MainModule.FileName }} catch {{
        if (-not $agentAdmin) {{ $uipiBlocked = $true }}
      }}
    }} catch {{}}
  }}
}}
$ready = (-not $locked) -and (-not $uipiBlocked)
$warn = if ($locked) {{ 'Workstation screen is locked; GUI clicks will not reach user desktop.' }} elseif ($uipiBlocked) {{ 'Foreground window is elevated (Administrator) while input driver is non-elevated (UIPI blocked).' }} else {{ '' }}
[PSCustomObject]@{{
  ok = $true
  platform = 'windows'
  logicalDisplay = @({lw}, {lh})
  physicalDisplay = @($physW, $physH)
  dpiScalePercent = [int]$dpiPct
  monitorCount = [int]$monitors
  agentElevated = [bool]$agentAdmin
  sessionLocked = [bool]$locked
  uipiBlocked = [bool]$uipiBlocked
  foregroundProcess = $fgProc
  foregroundTitle = $fgTitle
  readyForInput = [bool]$ready
  warning = $warn
}} | ConvertTo-Json -Compress
"#
        );
        if let Ok(output) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                return val;
            }
        }
    }
    serde_json::json!({
        "ok": true,
        "platform": std::env::consts::OS,
        "logicalDisplay": [lw, lh],
        "physicalDisplay": [lw, lh],
        "dpiScalePercent": 100,
        "monitorCount": 1,
        "agentElevated": false,
        "sessionLocked": false,
        "uipiBlocked": false,
        "foregroundProcess": "",
        "foregroundTitle": "",
        "readyForInput": true,
        "warning": ""
    })
}

fn dump_os_ui_tree(display_w: i32, display_h: i32) -> (String, serde_json::Value, Vec<serde_json::Value>) {
    let sw = display_w.max(1);
    let sh = display_h.max(1);
    let default_bounds = serde_json::json!({ "x": 0, "y": 0, "width": sw, "height": sh });
    if cfg!(target_os = "windows") {
        let ps = format!(
            r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct RECT {{ public int Left, Top, Right, Bottom; }}
[StructLayout(LayoutKind.Sequential)] public struct MONITORINFO {{ public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }}
public class Win32FG {{
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
}}
' -ErrorAction SilentlyContinue
try {{ [Win32FG]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null }} catch {{}}
$physW = [Win32FG]::GetSystemMetrics(0); $physH = [Win32FG]::GetSystemMetrics(1)
$monX = 0; $monY = 0
$sw = if ($physW -gt 0) {{ $physW }} else {{ {sw} }}
$sh = if ($physH -gt 0) {{ $physH }} else {{ {sh} }}
$hwnd = [Win32FG]::GetForegroundWindow()
if ($hwnd -ne [IntPtr]::Zero) {{
  try {{
    $hMon = [Win32FG]::MonitorFromWindow($hwnd, 2)
    if ($hMon -ne [IntPtr]::Zero) {{
      $mi = New-Object MONITORINFO
      $mi.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($mi)
      if ([Win32FG]::GetMonitorInfo($hMon, [ref]$mi)) {{
        $mw = $mi.rcMonitor.Right - $mi.rcMonitor.Left
        $mh = $mi.rcMonitor.Bottom - $mi.rcMonitor.Top
        if ($mw -gt 0 -and $mh -gt 0) {{ $monX = $mi.rcMonitor.Left; $monY = $mi.rcMonitor.Top; $sw = $mw; $sh = $mh }}
      }}
    }}
  }} catch {{}}
}}
$win = $null
if ($hwnd -ne [IntPtr]::Zero) {{
  try {{ $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd) }} catch {{}}
}}
if ($null -eq $win) {{
  try {{
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $kids = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    for ($k = 0; $k -lt $kids.Count; $k++) {{
      $c = $kids.Item($k)
      if ($c.Current.Name -and -not $c.Current.IsOffscreen) {{ $win = $c; break }}
    }}
  }} catch {{}}
}}
if ($null -eq $win) {{ Write-Output ('{{"windowTitle":"","displayBounds":{{"x":' + $monX + ',"y":' + $monY + ',"width":' + $sw + ',"height":' + $sh + '}},"elements":[]}}'); exit 0 }}
$winTitle = [string]($win.Current.Name)
$ctProp = [System.Windows.Automation.AutomationElement]::ControlTypeProperty
$types = @(
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::Edit,
  [System.Windows.Automation.ControlType]::CheckBox,
  [System.Windows.Automation.ControlType]::RadioButton,
  [System.Windows.Automation.ControlType]::ComboBox,
  [System.Windows.Automation.ControlType]::MenuItem,
  [System.Windows.Automation.ControlType]::TabItem,
  [System.Windows.Automation.ControlType]::Hyperlink,
  [System.Windows.Automation.ControlType]::ListItem,
  [System.Windows.Automation.ControlType]::TreeItem,
  [System.Windows.Automation.ControlType]::Slider,
  [System.Windows.Automation.ControlType]::Text
)
$conds = @()
foreach ($t in $types) {{ $conds += New-Object System.Windows.Automation.PropertyCondition($ctProp, $t) }}
$filter = New-Object System.Windows.Automation.OrCondition($conds)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $filter)
$out = @()
for ($i = 0; $i -lt $all.Count -and $out.Count -lt 160; $i++) {{
  try {{
    $el = $all.Item($i)
    if ($el.Current.IsOffscreen) {{ continue }}
    $name = $el.Current.Name
    if (-not $name) {{ $name = $el.Current.AutomationId }}
    $r = $el.Current.BoundingRectangle
    if ($name -and $r.Width -gt 4 -and $r.Height -gt 4 -and -not [double]::IsInfinity($r.X) -and -not [double]::IsNaN($r.X)) {{
      $ct = ($el.Current.ControlType.ProgrammaticName -replace 'ControlType\.','')
      $val = $null
      $togState = $null
      if (-not $el.Current.IsPassword) {{
        $vp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
          $rawVal = [string]$vp.Current.Value
          if ($rawVal) {{ $val = $rawVal.Substring(0, [Math]::Min($rawVal.Length, 60)) }}
        }}
        $tp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {{
          $togState = ([string]$tp.Current.ToggleState).ToLower()
          if (-not $val) {{ $val = [string]$tp.Current.ToggleState }}
        }}
      }}
      $out += [PSCustomObject]@{{
        name = $name.Substring(0, [Math]::Min($name.Length, 90))
        controlType = $ct
        x = [Math]::Round([Math]::Max(0, [Math]::Min(1, ($r.X - $monX) / $sw)), 4)
        y = [Math]::Round([Math]::Max(0, [Math]::Min(1, ($r.Y - $monY) / $sh)), 4)
        width = [Math]::Round([Math]::Min(1, $r.Width / $sw), 4)
        height = [Math]::Round([Math]::Min(1, $r.Height / $sh), 4)
        isEnabled = [bool]$el.Current.IsEnabled
        focused = [bool]$el.Current.HasKeyboardFocus
        value = $val
        toggleState = $togState
      }}
    }}
  }} catch {{}}
}}
$payload = [PSCustomObject]@{{ windowTitle = $winTitle; displayBounds = [PSCustomObject]@{{ x = $monX; y = $monY; width = $sw; height = $sh }}; elements = @($out) }}
ConvertTo-Json -InputObject $payload -Depth 5 -Compress
"#
        );
        if let Ok(output) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                let title = val
                    .get("windowTitle")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let bounds = val
                    .get("displayBounds")
                    .cloned()
                    .unwrap_or_else(|| default_bounds.clone());
                let elems = val
                    .get("elements")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                return (title, bounds, elems);
            }
        }
    } else if cfg!(target_os = "macos") {
        let jxa = format!(
            r#"
const se = Application('System Events');
const front = se.applicationProcesses.whose({{ frontmost: true }})[0];
const out = [];
let winTitle = '';
if (front && front.windows.length > 0) {{
  try {{ winTitle = String(front.windows[0].name() || front.name() || ''); }} catch (_) {{}}
  const elems = front.windows[0].entireContents();
  for (let i = 0; i < elems.length && out.length < 160; i++) {{
    try {{
      const e = elems[i];
      const role = String(e.role() || '');
      const title = String(e.name() || e.title() || e.description() || '').trim();
      if (!title) continue;
      const pos = e.position();
      const sz = e.size();
      let isEnabled = true;
      try {{ isEnabled = Boolean(e.enabled()); }} catch (_) {{}}
      let focused = false;
      try {{ focused = Boolean(e.focused()); }} catch (_) {{}}
      if (sz[0] > 4 && sz[1] > 4) {{
        out.push({{
          name: title.slice(0, 90),
          controlType: role.replace(/^AX/, ''),
          x: Math.round(Math.max(0, Math.min(1, pos[0] / {sw})) * 10000) / 10000,
          y: Math.round(Math.max(0, Math.min(1, pos[1] / {sh})) * 10000) / 10000,
          width: Math.round(Math.min(1, sz[0] / {sw}) * 10000) / 10000,
          height: Math.round(Math.min(1, sz[1] / {sh}) * 10000) / 10000,
          isEnabled,
          focused
        }});
      }}
    }} catch (_) {{}}
  }}
}}
JSON.stringify({{ windowTitle: winTitle, elements: out }});
"#
        );
        if let Ok(output) = std::process::Command::new("osascript")
            .args(["-l", "JavaScript", "-e", &jxa])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                let title = val
                    .get("windowTitle")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let elems = val
                    .get("elements")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                return (title, default_bounds, elems);
            }
        }
    }
    (String::new(), default_bounds, Vec::new())
}

fn escape_ps_single_quoted(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .replace('\'', "''")
}

fn list_os_windows() -> Vec<serde_json::Value> {
    if cfg!(target_os = "windows") {
        let ps = r#"
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32FG2 { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }' -ErrorAction SilentlyContinue
$fg = [Win32FG2]::GetForegroundWindow()
$wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object -First 25 | ForEach-Object {
  [PSCustomObject]@{
    title = $_.MainWindowTitle.Substring(0, [Math]::Min($_.MainWindowTitle.Length, 100))
    processName = $_.ProcessName
    isForeground = ($_.MainWindowHandle -eq $fg)
  }
})
if ($wins.Count -eq 0) { Write-Output '[]' } else { ConvertTo-Json -InputObject @($wins) -Compress }
"#;
        if let Ok(output) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", ps])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(arr) = val.as_array() {
                    return arr.clone();
                } else if val.is_object() {
                    return vec![val];
                }
            }
        }
    } else if cfg!(target_os = "macos") {
        let jxa = r#"
const se = Application('System Events');
const procs = se.applicationProcesses.whose({ backgroundOnly: false })();
const out = [];
for (const p of procs) {
  try {
    const name = String(p.name() || '');
    const front = Boolean(p.frontmost());
    let title = name;
    if (p.windows.length > 0) title = String(p.windows[0].name() || name);
    if (title) out.push({ title: title.slice(0, 100), processName: name, isForeground: front });
  } catch (_) {}
}
JSON.stringify(out.slice(0, 25));
"#;
        if let Ok(output) = std::process::Command::new("osascript")
            .args(["-l", "JavaScript", "-e", jxa])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(arr) = val.as_array() {
                    return arr.clone();
                }
            }
        }
    }
    Vec::new()
}

fn focus_os_window(query: &str) -> Result<(), String> {
    let safe_q = escape_ps_single_quoted(query);
    if cfg!(target_os = "windows") {
        let ps = format!(
            r#"
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Focus {{ [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); }}' -ErrorAction SilentlyContinue
$q = '{safe_q}'.ToLower()
$proc = Get-Process | Where-Object {{ $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle.ToLower().Contains($q) -or $_.ProcessName.ToLower().Contains($q)) }} | Select-Object -First 1
if ($null -eq $proc) {{ Write-Error "Window not found: $q"; exit 1 }}
[Win32Focus]::ShowWindowAsync($proc.MainWindowHandle, 9) | Out-Null
[Win32Focus]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
Write-Output 'OK'
"#
        );
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Failed to spawn focus_window helper: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let safe_mac = query.replace('"', "");
        let script = format!(
            r#"tell application "System Events" to set frontmost of (first process whose name contains "{safe_mac}") to true"#
        );
        let output = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("Failed to focus macOS window: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Err("focus_window is supported on Windows and macOS".to_string())
}

fn invoke_os_ui_element(
    target_name: &str,
    control_type: Option<&str>,
    mode: &str,
    value_text: Option<&str>,
) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct UIA pattern invocation is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let safe_ct = escape_ps_single_quoted(control_type.unwrap_or(""));
    let safe_val = escape_ps_single_quoted(value_text.unwrap_or(""));
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32FG3 {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$hwnd = [Win32FG3]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {{ Write-Error 'No active foreground window'; exit 1 }}
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$wantName = '{safe_name}'.ToLower()
$wantCt = '{safe_ct}'.ToLower()
$found = $null
for ($i = 0; $i -lt $all.Count; $i++) {{
  try {{
    $el = $all.Item($i)
    if ($el.Current.IsOffscreen -or -not $el.Current.IsEnabled) {{ continue }}
    $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
    if (-not $n.Contains($wantName)) {{ continue }}
    $ct = ($el.Current.ControlType.ProgrammaticName -replace 'ControlType\.','').ToLower()
    if ($wantCt -and $ct -ne $wantCt) {{ continue }}
    $found = $el; break
  }} catch {{}}
}}
if ($null -eq $found) {{ Write-Error "UIA element not found: {safe_name}"; exit 1 }}
if ('{mode}' -eq 'set_value') {{
  if ($found.Current.IsPassword) {{ Write-Error 'Refusing programmatic set_value on password field'; exit 1 }}
  $vp = $null
  if ($found.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
    $vp.SetValue('{safe_val}')
    Write-Output 'OK'; exit 0
  }}
  Write-Error 'Control does not support ValuePattern'; exit 1
}}
if ('{mode}' -eq 'toggle') {{
  $tp = $null
  if ($found.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {{
    $tp.Toggle()
    Write-Output 'OK'; exit 0
  }}
}}
$ip = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {{
  $ip.Invoke()
  Write-Output 'OK'; exit 0
}}
$tp2 = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp2)) {{
  $tp2.Toggle()
  Write-Output 'OK'; exit 0
}}
$sp = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {{
  $sp.Select()
  Write-Output 'OK'; exit 0
}}
Write-Error 'Control supports neither Invoke, Toggle, nor SelectionItem pattern'; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute UIA invoke helper: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn select_os_ui_option(
    target_name: &str,
    option_value: &str,
    control_type: Option<&str>,
) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct UIA dropdown selection is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let safe_opt = escape_ps_single_quoted(option_value);
    let safe_ct = escape_ps_single_quoted(control_type.unwrap_or(""));
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Sel {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$hwnd = [Win32Sel]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {{ Write-Error 'No active foreground window'; exit 1 }}
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$wantName = '{safe_name}'.ToLower()
$wantOpt = '{safe_opt}'.ToLower()
$wantCt = '{safe_ct}'.ToLower()
$found = $null
for ($i = 0; $i -lt $all.Count; $i++) {{
  try {{
    $el = $all.Item($i)
    if ($el.Current.IsOffscreen -or -not $el.Current.IsEnabled) {{ continue }}
    $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
    if (-not $n.Contains($wantName)) {{ continue }}
    $ct = ($el.Current.ControlType.ProgrammaticName -replace 'ControlType\.','').ToLower()
    if ($wantCt -and $ct -ne $wantCt) {{ continue }}
    $found = $el; break
  }} catch {{}}
}}
if ($null -eq $found) {{ Write-Error "Dropdown control not found: {safe_name}"; exit 1 }}
$ec = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ec)) {{
  try {{ $ec.Expand() }} catch {{}}
  Start-Sleep -Milliseconds 150
}}
$items = $found.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
for ($j = 0; $j -lt $items.Count; $j++) {{
  try {{
    $it = $items.Item($j)
    if (($it.Current.Name).ToLower().Contains($wantOpt)) {{
      $sp = $null
      if ($it.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {{
        $sp.Select()
        if ($null -ne $ec) {{ try {{ $ec.Collapse() }} catch {{}} }}
        Write-Output 'OK'; exit 0
      }}
    }}
  }} catch {{}}
}}
$vp = $null
if ($found.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
  $vp.SetValue('{safe_opt}')
  Write-Output 'OK'; exit 0
}}
Write-Error "Option '{safe_opt}' not found inside '{safe_name}'"; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute ui_select helper: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn read_os_ui_value(target_name: &str, control_type: Option<&str>) -> Result<String, String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct UIA value read is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let safe_ct = escape_ps_single_quoted(control_type.unwrap_or(""));
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Rd {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$hwnd = [Win32Rd]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {{ Write-Error 'No active foreground window'; exit 1 }}
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$wantName = '{safe_name}'.ToLower()
$wantCt = '{safe_ct}'.ToLower()
for ($i = 0; $i -lt $all.Count; $i++) {{
  try {{
    $el = $all.Item($i)
    $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
    if (-not $n.Contains($wantName)) {{ continue }}
    $ct = ($el.Current.ControlType.ProgrammaticName -replace 'ControlType\.','').ToLower()
    if ($wantCt -and $ct -ne $wantCt) {{ continue }}
    if ($el.Current.IsPassword) {{ Write-Error 'Refusing to read password field'; exit 1 }}
    $vp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
      Write-Output ([string]$vp.Current.Value); exit 0
    }}
    $tp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {{
      Write-Output ([string]$tp.Current.ToggleState); exit 0
    }}
    Write-Output ([string]$el.Current.Name); exit 0
  }} catch {{}}
}}
Write-Error "UIA element not found: {safe_name}"; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute ui_read_value helper: {e}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn execute_os_window_action(query: &str, op: &str) -> Result<(), String> {
    let safe_q = escape_ps_single_quoted(query);
    let op_lower = op.to_lowercase();
    if cfg!(target_os = "windows") {
        let cmd_code = match op_lower.as_str() {
            "maximize" => 3,
            "minimize" => 6,
            "restore" => 9,
            "close" => 0,
            _ => return Err(format!("Unsupported window_action op: {op}")),
        };
        let ps = if op_lower == "close" {
            format!(
                r#"
$q = '{safe_q}'.ToLower()
$proc = Get-Process | Where-Object {{ $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle.ToLower().Contains($q) -or $_.ProcessName.ToLower().Contains($q)) }} | Select-Object -First 1
if ($null -eq $proc) {{ Write-Error "Window not found: $q"; exit 1 }}
$proc.CloseMainWindow() | Out-Null
Write-Output 'OK'
"#
            )
        } else {
            format!(
                r#"
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32WinOp {{ [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); }}' -ErrorAction SilentlyContinue
$q = '{safe_q}'.ToLower()
$proc = Get-Process | Where-Object {{ $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle.ToLower().Contains($q) -or $_.ProcessName.ToLower().Contains($q)) }} | Select-Object -First 1
if ($null -eq $proc) {{ Write-Error "Window not found: $q"; exit 1 }}
[Win32WinOp]::ShowWindowAsync($proc.MainWindowHandle, {cmd_code}) | Out-Null
if ({cmd_code} -ne 6) {{ [Win32WinOp]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null }}
Write-Output 'OK'
"#
            )
        };
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Failed to spawn window_action helper: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let safe_mac = query.replace('"', "");
        let script = match op_lower.as_str() {
            "minimize" => format!(r#"tell application "System Events" to set value of attribute "AXMinimized" of window 1 of (first process whose name contains "{safe_mac}") to true"#),
            "close" => format!(r#"tell application "{safe_mac}" to close front window"#),
            _ => format!(r#"tell application "System Events" to set frontmost of (first process whose name contains "{safe_mac}") to true"#),
        };
        let output = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("Failed to execute macOS window_action: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Err("window_action is supported on Windows and macOS".to_string())
}

fn validate_safe_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err("URL must be between 1 and 1024 characters".to_string());
    }
    let lower = trimmed.to_lowercase();
    let allowed = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("ms-settings:")
        || lower.starts_with("mailto:");
    if !allowed {
        return Err(format!(
            "Blocked URL scheme for launch_url (allowed: https, http, ms-settings, mailto): {trimmed}"
        ));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\'' | ';' | '|' | '`' | '$' | '<' | '>' | '\n' | '\r'))
    {
        return Err("URL contains forbidden shell or control characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn launch_safe_url(raw: &str) -> Result<(), String> {
    let url = validate_safe_url(raw)?;
    if cfg!(target_os = "windows") {
        let safe = escape_ps_single_quoted(&url);
        let ps = format!("Start-Process -FilePath '{safe}'");
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Failed to launch URL: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let status = std::process::Command::new("open")
            .arg(&url)
            .status()
            .map_err(|e| format!("Failed to launch URL via open: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err("open exited with error".to_string());
    } else {
        let status = std::process::Command::new("xdg-open")
            .arg(&url)
            .status()
            .map_err(|e| format!("Failed to launch URL via xdg-open: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err("xdg-open exited with error".to_string());
    }
}

fn resolve_safe_app(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_lowercase().as_str() {
        "outlook" | "microsoft outlook" => Ok("outlook.exe"),
        "teams" | "microsoft teams" | "ms-teams" => Ok("ms-teams.exe"),
        "slack" => Ok("slack.exe"),
        "chrome" | "google chrome" => Ok("chrome.exe"),
        "edge" | "msedge" | "microsoft edge" => Ok("msedge.exe"),
        "wireguard" => Ok("wireguard.exe"),
        "notepad" => Ok("notepad.exe"),
        "calc" | "calculator" => Ok("calc.exe"),
        "taskmgr" | "task manager" => Ok("taskmgr.exe"),
        "control" | "control panel" => Ok("control.exe"),
        "devmgmt" | "devmgmt.msc" | "device manager" => Ok("devmgmt.msc"),
        "services" | "services.msc" => Ok("services.msc"),
        "ncpa" | "ncpa.cpl" | "network connections" => Ok("ncpa.cpl"),
        "eventvwr" | "eventvwr.msc" | "event viewer" => Ok("eventvwr.msc"),
        "cleanmgr" | "disk cleanup" => Ok("cleanmgr.exe"),
        other => Err(format!("Application \"{other}\" is not in the safe enterprise allowlist")),
    }
}

fn launch_safe_app(raw: &str) -> Result<(), String> {
    let exe = resolve_safe_app(raw)?;
    if cfg!(target_os = "windows") {
        let ps = format!("Start-Process -FilePath '{exe}'");
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Failed to launch app {exe}: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let mac_app = match exe {
            "outlook.exe" => "Microsoft Outlook",
            "ms-teams.exe" => "Microsoft Teams",
            "slack.exe" => "Slack",
            "chrome.exe" => "Google Chrome",
            "msedge.exe" => "Microsoft Edge",
            "calc.exe" => "Calculator",
            _ => "System Settings",
        };
        let status = std::process::Command::new("open")
            .args(["-a", mac_app])
            .status()
            .map_err(|e| format!("Failed to launch macOS app {mac_app}: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err(format!("open -a {mac_app} failed"));
    }
    Err("launch_app is currently supported on Windows and macOS".to_string())
}

fn wait_for_os_screen_stable(timeout_ms: u64) -> Result<(), String> {
    let started = std::time::Instant::now();
    let deadline = Duration::from_millis(timeout_ms);
    let mut prev_sig: Option<(String, usize)> = None;
    loop {
        let (title, _bounds, elems) = dump_os_ui_tree(1920, 1080);
        let sig = (title, elems.len());
        if let Some(prev) = &prev_sig {
            if prev == &sig {
                return Ok(());
            }
        }
        prev_sig = Some(sig);
        if started.elapsed() >= deadline {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(250));
    }
}

fn wait_for_os_ui(query: &str, timeout_ms: u64) -> Result<(), String> {
    let want = query.trim().to_lowercase();
    if want.is_empty() {
        return Err("Empty query for wait_for_ui".to_string());
    }
    let started = std::time::Instant::now();
    let deadline = Duration::from_millis(timeout_ms);
    loop {
        let (title, _bounds, elems) = dump_os_ui_tree(1920, 1080);
        if title.to_lowercase().contains(&want) {
            return Ok(());
        }
        if elems.iter().any(|e| {
            e.get("name")
                .and_then(|v| v.as_str())
                .map(|n| n.to_lowercase().contains(&want))
                .unwrap_or(false)
        }) {
            return Ok(());
        }
        if started.elapsed() >= deadline {
            return Err(format!("Timed out after {timeout_ms}ms waiting for UI element/window \"{query}\""));
        }
        thread::sleep(Duration::from_millis(350));
    }
}

fn scroll_os_ui_into_view(target_name: &str) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct UIA scroll_into_view is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Scrl {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$hwnd = [Win32Scrl]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {{ Write-Error 'No active foreground window'; exit 1 }}
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$wantName = '{safe_name}'.ToLower()
for ($i = 0; $i -lt $all.Count; $i++) {{
  try {{
    $el = $all.Item($i)
    $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
    if (-not $n.Contains($wantName)) {{ continue }}
    $sip = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$sip)) {{
      $sip.ScrollIntoView()
      Write-Output 'OK'; exit 0
    }}
  }} catch {{}}
}}
Write-Error "Scrollable UIA item not found: {safe_name}"; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute ui_scroll_into_view helper: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn click_os_tray_icon(target_name: &str) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct system tray icon invocation is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$want = '{safe_name}'.ToLower()
$classes = @('Shell_TrayWnd', 'NotifyIconOverflowWindow')
foreach ($cls in $classes) {{
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, $cls)
  $tray = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
  if ($null -eq $tray) {{ continue }}
  $all = $tray.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  for ($i = 0; $i -lt $all.Count; $i++) {{
    try {{
      $el = $all.Item($i)
      $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
      if (-not $n.Contains($want)) {{ continue }}
      $ip = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {{
        $ip.Invoke(); Write-Output 'OK'; exit 0
      }}
      $tp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {{
        $tp.Toggle(); Write-Output 'OK'; exit 0
      }}
    }} catch {{}}
  }}
}}
Write-Error "System tray icon not found: {safe_name}"; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute ui_click_tray helper: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn expand_os_ui_tree_item(target_name: &str) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Direct UIA tree expansion is currently Windows-only".to_string());
    }
    let safe_name = escape_ps_single_quoted(target_name);
    let ps = format!(
        r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32Tree {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$hwnd = [Win32Tree]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) {{ Write-Error 'No active foreground window'; exit 1 }}
$win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$wantName = '{safe_name}'.ToLower()
for ($i = 0; $i -lt $all.Count; $i++) {{
  try {{
    $el = $all.Item($i)
    if ($el.Current.IsOffscreen -or -not $el.Current.IsEnabled) {{ continue }}
    $n = ($el.Current.Name + ' ' + $el.Current.AutomationId).ToLower()
    if (-not $n.Contains($wantName)) {{ continue }}
    $ec = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ec)) {{
      $ec.Expand()
      Write-Output 'OK'; exit 0
    }}
  }} catch {{}}
}}
Write-Error "Expandable tree node not found: {safe_name}"; exit 1
"#
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .map_err(|e| format!("Failed to execute ui_expand_tree helper: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
}

fn sanitize_clipboard_output(raw: &str) -> String {
    let trimmed = raw.trim();
    let truncated: String = trimmed.chars().take(4000).collect();
    let lower = truncated.to_lowercase();
    if lower.contains("-----begin") && lower.contains("private key") {
        return "[REDACTED_PRIVATE_KEY]".to_string();
    }
    if lower.starts_with("eyj") && truncated.matches('.').count() == 2 && truncated.len() > 60 {
        return "[REDACTED_JWT_TOKEN]".to_string();
    }
    if lower.starts_with("sk-") || lower.starts_with("ghp_") || lower.starts_with("xoxb-") {
        return "[REDACTED_API_SECRET]".to_string();
    }
    truncated
}

fn read_os_clipboard() -> Result<String, String> {
    if cfg!(target_os = "windows") {
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"])
            .output()
            .map_err(|e| format!("Failed to invoke Get-Clipboard: {e}"))?;
        if output.status.success() {
            return Ok(sanitize_clipboard_output(&String::from_utf8_lossy(&output.stdout)));
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let output = std::process::Command::new("pbpaste")
            .output()
            .map_err(|e| format!("Failed to invoke pbpaste: {e}"))?;
        if output.status.success() {
            return Ok(sanitize_clipboard_output(&String::from_utf8_lossy(&output.stdout)));
        }
        return Err("pbpaste exited with error".to_string());
    } else {
        let output = std::process::Command::new("xclip")
            .args(["-o", "-selection", "clipboard"])
            .output()
            .map_err(|e| format!("Failed to invoke xclip: {e}"))?;
        if output.status.success() {
            return Ok(sanitize_clipboard_output(&String::from_utf8_lossy(&output.stdout)));
        }
        return Err("xclip exited with error".to_string());
    }
}

fn set_os_clipboard(text: &str) -> Result<(), String> {
    if cfg!(target_os = "windows") {
        let safe = escape_ps_single_quoted(text);
        let ps = format!("Set-Clipboard -Value '{safe}'");
        let output = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Failed to invoke Set-Clipboard: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    } else if cfg!(target_os = "macos") {
        let mut child = std::process::Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to spawn pbcopy: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let status = child
            .wait()
            .map_err(|e| format!("pbcopy wait failed: {e}"))?;
        if status.success() {
            return Ok(());
        }
        return Err("pbcopy exited with error".to_string());
    }
    Err("Clipboard paste helper currently supports Windows and macOS".to_string())
}

fn dump_os_screen_ocr(display_w: i32, display_h: i32) -> Vec<serde_json::Value> {
    let sw = display_w.max(1);
    let sh = display_h.max(1);
    if cfg!(target_os = "windows") {
        let ps = format!(
            r#"
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32DpiOcr {{ [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext); [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex); }}' -ErrorAction SilentlyContinue
try {{ [Win32DpiOcr]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null }} catch {{}}
$physW = [Win32DpiOcr]::GetSystemMetrics(0); $physH = [Win32DpiOcr]::GetSystemMetrics(1)
$sw = if ($physW -gt 0) {{ $physW }} else {{ {sw} }}
$sh = if ($physH -gt 0) {{ $physH }} else {{ {sh} }}
$tmp = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "fixdesk_ocr_" + [Guid]::NewGuid().ToString("N") + ".png")
try {{
  $bmp = New-Object System.Drawing.Bitmap($sw, $sh)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size)
  $g.Dispose()
  $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]
  function Await($op, $t) {{ $m = $asTaskGeneric.MakeGenericMethod($t); $task = $m.Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }}
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $softBmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  $res = Await ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
  $out = @()
  foreach ($line in $res.Lines) {{
    if ($out.Count -ge 140) {{ break }}
    $txt = [string]$line.Text
    if (-not $txt -or $line.Words.Count -eq 0) {{ continue }}
    $minX = 999999.0; $minY = 999999.0; $maxX = 0.0; $maxY = 0.0
    foreach ($w in $line.Words) {{
      $r = $w.BoundingRect
      if ($r.X -lt $minX) {{ $minX = $r.X }}
      if ($r.Y -lt $minY) {{ $minY = $r.Y }}
      if (($r.X + $r.Width) -gt $maxX) {{ $maxX = $r.X + $r.Width }}
      if (($r.Y + $r.Height) -gt $maxY) {{ $maxY = $r.Y + $r.Height }}
    }}
    $bw = $maxX - $minX; $bh = $maxY - $minY
    if ($bw -gt 4 -and $bh -gt 4) {{
      $out += [PSCustomObject]@{{
        text = $txt.Substring(0, [Math]::Min($txt.Length, 100))
        x = [Math]::Round([Math]::Max(0, [Math]::Min(1, $minX / $sw)), 4)
        y = [Math]::Round([Math]::Max(0, [Math]::Min(1, $minY / $sh)), 4)
        width = [Math]::Round([Math]::Min(1, $bw / $sw), 4)
        height = [Math]::Round([Math]::Min(1, $bh / $sh), 4)
      }}
    }}
  }}
  if ($out.Count -eq 0) {{ Write-Output '[]' }} else {{ ConvertTo-Json -InputObject @($out) -Compress }}
}} catch {{
  Write-Output '[]'
}} finally {{
  if (Test-Path $tmp) {{ Remove-Item -Force $tmp -ErrorAction SilentlyContinue }}
}}
"#
        );
        if let Ok(output) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
        {
            let txt = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(arr) = val.as_array() {
                    return arr.clone();
                } else if val.is_object() {
                    return vec![val];
                }
            }
        }
    }
    Vec::new()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dry_run = args.iter().any(|a| a == "--dry-run");
    let daemon = args.iter().any(|a| a == "--daemon");
    let check = args.iter().any(|a| a == "--check");
    let ui_tree = args.iter().any(|a| a == "--ui-tree");
    let ocr = args.iter().any(|a| a == "--ocr");
    let windows = args.iter().any(|a| a == "--windows");
    let preflight = args.iter().any(|a| a == "--preflight");

    let mut enigo = match Enigo::new(&Settings::default()) {
        Ok(instance) => instance,
        Err(err) => {
            let resp = err_response(format!("Failed to initialize Enigo input driver: {err}"));
            println!("{}", serde_json::to_string(&resp).unwrap_or_default());
            std::process::exit(1);
        }
    };

    if preflight {
        let info = run_os_preflight(&enigo);
        println!("{}", serde_json::to_string(&info).unwrap_or_default());
        return;
    }

    if windows {
        let open_windows = list_os_windows();
        println!(
            "{}",
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "platform": std::env::consts::OS,
                "count": open_windows.len(),
                "windows": open_windows
            }))
            .unwrap_or_default()
        );
        return;
    }

    if ocr {
        let (dw, dh) = enigo.main_display().unwrap_or((1920, 1080));
        let blocks = dump_os_screen_ocr(dw, dh);
        println!(
            "{}",
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "platform": std::env::consts::OS,
                "display": [dw, dh],
                "count": blocks.len(),
                "blocks": blocks
            }))
            .unwrap_or_default()
        );
        return;
    }

    if ui_tree {
        // Item #11 + CU 7.0: Read native OS Accessibility elements + active monitor displayBounds + active window title + open desktop windows
        let (dw, dh) = enigo.main_display().unwrap_or((1920, 1080));
        let (window_title, display_bounds, elements) = dump_os_ui_tree(dw, dh);
        let open_windows = list_os_windows();
        println!(
            "{}",
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "platform": std::env::consts::OS,
                "display": [dw, dh],
                "displayBounds": display_bounds,
                "windowTitle": window_title,
                "openWindows": open_windows,
                "count": elements.len(),
                "elements": elements
            }))
            .unwrap_or_default()
        );
        return;
    }

    if check {
        let resp = execute_action(
            &mut enigo,
            &InputAction {
                action_type: "ping".to_string(),
                x: None,
                y: None,
                from_x: None,
                from_y: None,
                display_bounds: None,
                button: None,
                key: None,
                modifiers: None,
                keys: None,
                text: None,
                press_enter: None,
                replace_existing: None,
                actions: None,
                window_title: None,
                window_op: None,
                url: None,
                app_name: None,
                target_name: None,
                option_value: None,
                control_type: None,
                delta_x: None,
                delta_y: None,
                duration_ms: None,
                timeout_ms: None,
                steps: None,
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
    fn interpolates_drag_points_smoothly() {
        let pts = interpolate_drag_points(100, 200, 300, 400, 4);
        assert_eq!(pts.len(), 4);
        assert_eq!(pts[0], (150, 250));
        assert_eq!(pts[3], (300, 400));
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
        assert_eq!(map_modifier("win"), Some(Key::Meta));
    }

    #[test]
    fn validates_rich_actions_in_dry_run() {
        let drag: InputAction =
            serde_json::from_str(r#"{"type":"drag","fromX":0.1,"fromY":0.2,"x":0.6,"y":0.7}"#)
                .expect("valid drag json");
        assert!(validate_dry_run(&drag).is_ok());

        let hotkey: InputAction =
            serde_json::from_str(r#"{"type":"hotkey","keys":["ctrl","shift","Escape"]}"#)
                .expect("valid hotkey json");
        assert!(validate_dry_run(&hotkey).is_ok());

        let bad_hotkey: InputAction =
            serde_json::from_str(r#"{"type":"hotkey","keys":["UnknownDeadKey"]}"#)
                .expect("valid json");
        assert!(validate_dry_run(&bad_hotkey).is_err());

        let wait: InputAction =
            serde_json::from_str(r#"{"type":"wait","durationMs":1200}"#).expect("valid wait json");
        assert!(validate_dry_run(&wait).is_ok());

        let replace_type: InputAction = serde_json::from_str(
            r#"{"type":"type","text":"mail.acme.com","replaceExisting":true,"pressEnter":true}"#,
        )
        .expect("valid replace_existing type json");
        assert!(validate_dry_run(&replace_type).is_ok());

        let batch: InputAction = serde_json::from_str(
            r#"{"type":"batch","actions":[{"type":"hotkey","keys":["meta","r"]},{"type":"wait","durationMs":300},{"type":"type","text":"ncpa.cpl","pressEnter":true}]}"#,
        )
        .expect("valid batch json");
        assert!(validate_dry_run(&batch).is_ok());

        let nested_batch: InputAction = serde_json::from_str(
            r#"{"type":"batch","actions":[{"type":"batch","actions":[{"type":"wait","durationMs":100}]}]}"#,
        )
        .expect("nested batch json");
        assert!(validate_dry_run(&nested_batch).is_err());

        let focus_win: InputAction =
            serde_json::from_str(r#"{"type":"focus_window","windowTitle":"Microsoft Outlook"}"#)
                .expect("valid focus_window");
        assert!(validate_dry_run(&focus_win).is_ok());

        let ui_invoke: InputAction =
            serde_json::from_str(r#"{"type":"ui_invoke","targetName":"Disconnect","controlType":"Button"}"#)
                .expect("valid ui_invoke");
        assert!(validate_dry_run(&ui_invoke).is_ok());

        let ui_set: InputAction =
            serde_json::from_str(r#"{"type":"ui_set_value","targetName":"Server Name","text":"vpn.acme.com"}"#)
                .expect("valid ui_set_value");
        assert!(validate_dry_run(&ui_set).is_ok());

        let paste: InputAction =
            serde_json::from_str(r#"{"type":"paste_text","text":"https://sso.acme.com/auth?org=1","replaceExisting":true,"pressEnter":true}"#)
                .expect("valid paste_text");
        assert!(validate_dry_run(&paste).is_ok());

        let wait_ui: InputAction =
            serde_json::from_str(r#"{"type":"wait_for_ui","windowTitle":"Device Manager","timeoutMs":4000}"#)
                .expect("valid wait_for_ui");
        assert!(validate_dry_run(&wait_ui).is_ok());

        let ui_select: InputAction = serde_json::from_str(
            r#"{"type":"ui_select","targetName":"Power Plan","optionValue":"High Performance"}"#,
        )
        .expect("valid ui_select");
        assert!(validate_dry_run(&ui_select).is_ok());

        let ui_read: InputAction = serde_json::from_str(
            r#"{"type":"ui_read_value","targetName":"IPv4 Address"}"#,
        )
        .expect("valid ui_read_value");
        assert!(validate_dry_run(&ui_read).is_ok());

        let win_act: InputAction = serde_json::from_str(
            r#"{"type":"window_action","windowTitle":"Microsoft Outlook","windowOp":"maximize"}"#,
        )
        .expect("valid window_action");
        assert!(validate_dry_run(&win_act).is_ok());

        let bad_win_act: InputAction = serde_json::from_str(
            r#"{"type":"window_action","windowTitle":"Microsoft Outlook","windowOp":"explode"}"#,
        )
        .expect("invalid window_action");
        assert!(validate_dry_run(&bad_win_act).is_err());

        let launch_ok: InputAction = serde_json::from_str(
            r#"{"type":"launch_url","url":"https://portal.office.com"}"#,
        )
        .expect("valid launch_url");
        assert!(validate_dry_run(&launch_ok).is_ok());

        let launch_bad: InputAction = serde_json::from_str(
            r#"{"type":"launch_url","url":"javascript:alert(1)"}"#,
        )
        .expect("blocked launch_url");
        assert!(validate_dry_run(&launch_bad).is_err());

        let app_ok: InputAction = serde_json::from_str(
            r#"{"type":"launch_app","appName":"Microsoft Teams"}"#,
        )
        .expect("valid launch_app");
        assert!(validate_dry_run(&app_ok).is_ok());

        let app_bad: InputAction = serde_json::from_str(
            r#"{"type":"launch_app","appName":"cmd.exe"}"#,
        )
        .expect("blocked launch_app");
        assert!(validate_dry_run(&app_bad).is_err());

        let stable_ok: InputAction = serde_json::from_str(
            r#"{"type":"wait_for_screen_stable","timeoutMs":3000}"#,
        )
        .expect("valid wait_for_screen_stable");
        assert!(validate_dry_run(&stable_ok).is_ok());

        let hover_ok: InputAction = serde_json::from_str(
            r#"{"type":"hover","x":0.4,"y":0.5,"durationMs":400}"#,
        )
        .expect("valid hover");
        assert!(validate_dry_run(&hover_ok).is_ok());

        let tree_ok: InputAction = serde_json::from_str(
            r#"{"type":"ui_expand_tree","targetName":"Network adapters"}"#,
        )
        .expect("valid ui_expand_tree");
        assert!(validate_dry_run(&tree_ok).is_ok());

        let clip_ok: InputAction = serde_json::from_str(r#"{"type":"read_clipboard"}"#)
            .expect("valid read_clipboard");
        assert!(validate_dry_run(&clip_ok).is_ok());

        let scroll_view_ok: InputAction = serde_json::from_str(
            r#"{"type":"ui_scroll_into_view","targetName":"Print Spooler"}"#,
        )
        .expect("valid ui_scroll_into_view");
        assert!(validate_dry_run(&scroll_view_ok).is_ok());

        let tray_ok: InputAction = serde_json::from_str(
            r#"{"type":"ui_click_tray","targetName":"OneDrive"}"#,
        )
        .expect("valid ui_click_tray");
        assert!(validate_dry_run(&tray_ok).is_ok());

        let preflight_ok: InputAction = serde_json::from_str(r#"{"type":"preflight_check"}"#)
            .expect("valid preflight_check");
        assert!(validate_dry_run(&preflight_ok).is_ok());

        assert_eq!(sanitize_clipboard_output("-----BEGIN RSA PRIVATE KEY-----\nabc"), "[REDACTED_PRIVATE_KEY]");
        assert_eq!(sanitize_clipboard_output("sk-live-secret-123456"), "[REDACTED_API_SECRET]");
        assert_eq!(sanitize_clipboard_output("ERR_CONNECTION_TIMED_OUT"), "ERR_CONNECTION_TIMED_OUT");

        assert_eq!(escape_ps_single_quoted("O'Connor\nTest"), "O''ConnorTest");
    }
}
