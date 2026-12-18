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
    delta_x: Option<i32>,
    delta_y: Option<i32>,
    duration_ms: Option<u64>,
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
}

fn ok_response() -> ActionResponse {
    ActionResponse {
        ok: true,
        error: None,
        driver: None,
        platform: None,
        display: None,
        cursor: None,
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
        "move" => {
            if action.x.is_none() || action.y.is_none() {
                return Err("Missing normalized x or y coordinate for move action".to_string());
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
        "type" => {
            if action.text.is_none() {
                return Err("Missing 'text' field for type action".to_string());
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
        };
    }

    if dry_run {
        return match validate_dry_run(action) {
            Ok(()) => ok_response(),
            Err(msg) => err_response(msg),
        };
    }

    match execute_action_inner(enigo, action) {
        Ok(()) => ok_response(),
        Err(msg) => err_response(msg),
    }
}

fn dump_os_ui_tree(display_w: i32, display_h: i32) -> (String, Vec<serde_json::Value>) {
    let sw = display_w.max(1);
    let sh = display_h.max(1);
    if cfg!(target_os = "windows") {
        let ps = format!(
            r#"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32FG {{ [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }}' -ErrorAction SilentlyContinue
$sw = {sw}; $sh = {sh};
$hwnd = [Win32FG]::GetForegroundWindow()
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
if ($null -eq $win) {{ Write-Output '{{"windowTitle":"","elements":[]}}'; exit 0 }}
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
      if (-not $el.Current.IsPassword) {{
        $vp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
          $rawVal = [string]$vp.Current.Value
          if ($rawVal) {{ $val = $rawVal.Substring(0, [Math]::Min($rawVal.Length, 60)) }}
        }} else {{
          $tp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {{
            $val = [string]$tp.Current.ToggleState
          }}
        }}
      }}
      $out += [PSCustomObject]@{{
        name = $name.Substring(0, [Math]::Min($name.Length, 90))
        controlType = $ct
        x = [Math]::Round([Math]::Max(0, [Math]::Min(1, $r.X / $sw)), 4)
        y = [Math]::Round([Math]::Max(0, [Math]::Min(1, $r.Y / $sh)), 4)
        width = [Math]::Round([Math]::Min(1, $r.Width / $sw), 4)
        height = [Math]::Round([Math]::Min(1, $r.Height / $sh), 4)
        isEnabled = [bool]$el.Current.IsEnabled
        focused = [bool]$el.Current.HasKeyboardFocus
        value = $val
      }}
    }}
  }} catch {{}}
}}
$payload = [PSCustomObject]@{{ windowTitle = $winTitle; elements = @($out) }}
ConvertTo-Json -InputObject $payload -Depth 4 -Compress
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
                let elems = val
                    .get("elements")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                return (title, elems);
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
                return (title, elems);
            }
        }
    }
    (String::new(), Vec::new())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dry_run = args.iter().any(|a| a == "--dry-run");
    let daemon = args.iter().any(|a| a == "--daemon");
    let check = args.iter().any(|a| a == "--check");
    let ui_tree = args.iter().any(|a| a == "--ui-tree");

    let mut enigo = match Enigo::new(&Settings::default()) {
        Ok(instance) => instance,
        Err(err) => {
            let resp = err_response(format!("Failed to initialize Enigo input driver: {err}"));
            println!("{}", serde_json::to_string(&resp).unwrap_or_default());
            std::process::exit(1);
        }
    };

    if ui_tree {
        // Item #11 + CU 4.0: Read native OS Accessibility / Windows UI Automation elements + active window title
        let (dw, dh) = enigo.main_display().unwrap_or((1920, 1080));
        let (window_title, elements) = dump_os_ui_tree(dw, dh);
        println!(
            "{}",
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "platform": std::env::consts::OS,
                "display": [dw, dh],
                "windowTitle": window_title,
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
                delta_x: None,
                delta_y: None,
                duration_ms: None,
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
    }
}
