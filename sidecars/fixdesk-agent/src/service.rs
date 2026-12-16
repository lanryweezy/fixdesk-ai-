use std::process::Command;

pub const SERVICE_NAME: &str = "FixDeskAIAgent";

pub fn detect_privilege_level() -> &'static str {
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default()
        .to_lowercase();
    if cfg!(target_os = "windows") {
        if user == "system" || user.ends_with('$') {
            return "LocalSystem";
        }
        // Check elevated membership via `net session` (read-only, exits 0 only when elevated)
        if let Ok(out) = Command::new("net").arg("session").output() {
            if out.status.success() {
                return "Administrator";
            }
        }
        "Standard"
    } else if user == "root" {
        "root"
    } else {
        "Standard"
    }
}

pub fn install_native_service(exe_path: &str, interval_sec: u64) -> Result<String, String> {
    if cfg!(target_os = "windows") {
        let bin_path = format!("\"{}\" run --interval {}", exe_path, interval_sec);
        let create = Command::new("sc.exe")
            .args([
                "create",
                SERVICE_NAME,
                &format!("binPath= {bin_path}"),
                "start=",
                "auto",
                "obj=",
                "LocalSystem",
                "DisplayName=",
                "FixDesk AI Endpoint Agent (LocalSystem / UAC-Ready)",
            ])
            .output()
            .map_err(|e| format!("Failed invoking sc.exe: {e}"))?;

        if !create.status.success() {
            // Update existing service config if already created
            let _ = Command::new("sc.exe")
                .args(["config", SERVICE_NAME, &format!("binPath= {bin_path}"), "start=", "auto"])
                .output();
        }

        // Configure automatic failure recovery (restart after 5s, 15s, 30s)
        let _ = Command::new("sc.exe")
            .args([
                "failure",
                SERVICE_NAME,
                "reset=",
                "86400",
                "actions=",
                "restart/5000/restart/15000/restart/30000",
            ])
            .output();

        let _ = Command::new("sc.exe").args(["start", SERVICE_NAME]).output();
        Ok(format!(
            "Registered Windows LocalSystem service '{SERVICE_NAME}' for unattended + UAC Secure Desktop support."
        ))
    } else {
        Err("Use deploy/fixdesk-agent.service (systemd) on Linux or deploy/install-macos.sh (launchd) on macOS.".to_string())
    }
}

pub fn uninstall_native_service() -> Result<String, String> {
    if cfg!(target_os = "windows") {
        let _ = Command::new("sc.exe").args(["stop", SERVICE_NAME]).output();
        let del = Command::new("sc.exe")
            .args(["delete", SERVICE_NAME])
            .output()
            .map_err(|e| format!("Failed invoking sc.exe delete: {e}"))?;
        if del.status.success() {
            Ok(format!("Removed Windows service '{SERVICE_NAME}'."))
        } else {
            Err(String::from_utf8_lossy(&del.stderr).to_string())
        }
    } else {
        Err("Native service uninstall via sc.exe is Windows-only.".to_string())
    }
}

pub fn query_service_status() -> serde_json::Value {
    let privilege = detect_privilege_level();
    if cfg!(target_os = "windows") {
        let out = Command::new("sc.exe").args(["query", SERVICE_NAME]).output();
        let (installed, running) = match out {
            Ok(o) if o.status.success() => {
                let txt = String::from_utf8_lossy(&o.stdout);
                (true, txt.contains("RUNNING"))
            }
            _ => (false, false),
        };
        serde_json::json!({
            "serviceName": SERVICE_NAME,
            "installed": installed,
            "running": running,
            "privilegeLevel": privilege,
            "uacSecureDesktopReady": privilege == "LocalSystem"
        })
    } else {
        serde_json::json!({
            "serviceName": SERVICE_NAME,
            "privilegeLevel": privilege,
            "uacSecureDesktopReady": privilege == "root"
        })
    }
}
