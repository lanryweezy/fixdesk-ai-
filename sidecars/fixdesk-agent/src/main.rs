mod patches;
mod security;
mod service;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;
use sysinfo::{Disks, System};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentConfig {
    server_url: String,
    device_id: String,
    device_token: String,
    organization_id: String,
    organization_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnrollResponse {
    device_id: String,
    device_token: String,
    organization_id: String,
    organization_name: String,
}

#[derive(Debug, Deserialize)]
struct PendingCommand {
    id: String,
    command: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatResponse {
    ok: bool,
    #[serde(default)]
    pending_commands: Vec<PendingCommand>,
}

fn node_platform_name() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
}

fn current_username() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "system".to_string())
}

fn default_config_path() -> PathBuf {
    if let Ok(explicit) = std::env::var("FIXDESK_AGENT_CONFIG") {
        return PathBuf::from(explicit);
    }
    if cfg!(target_os = "windows") {
        let base = std::env::var("PROGRAMDATA").unwrap_or_else(|_| ".".to_string());
        PathBuf::from(base).join("FixDeskAI").join("agent.json")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/FixDeskAI/agent.json")
    } else {
        PathBuf::from("/etc/fixdesk-ai/agent.json")
    }
}

fn collect_metrics(sys: &mut System) -> (u64, u64, u64) {
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu_usage = sys.global_cpu_usage().round().clamp(0.0, 100.0) as u64;
    let total_mem = sys.total_memory().max(1);
    let used_mem = sys.used_memory();
    let mem_usage = ((used_mem as f64 / total_mem as f64) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u64;

    let disks = Disks::new_with_refreshed_list();
    let disk_usage = disks
        .list()
        .first()
        .map(|d| {
            let total = d.total_space().max(1);
            let avail = d.available_space().min(total);
            let used = total - avail;
            ((used as f64 / total as f64) * 100.0)
                .round()
                .clamp(0.0, 100.0) as u64
        })
        .unwrap_or(0);

    (cpu_usage, mem_usage, disk_usage)
}

fn enroll_device(server_url: &str, enrollment_token: &str, config_path: &Path) -> Result<AgentConfig, String> {
    let clean_url = server_url.trim_end_matches('/');
    let mut sys = System::new_all();
    sys.refresh_all();

    let hostname = System::host_name().unwrap_or_else(|| "unknown-host".to_string());
    let os_distro = System::name().unwrap_or_else(|| std::env::consts::OS.to_string());
    let os_release = System::os_version().unwrap_or_default();
    let cpu_model = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_else(|| std::env::consts::ARCH.to_string());
    let total_gb = (sys.total_memory() as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;

    let payload = serde_json::json!({
        "enrollmentToken": enrollment_token.trim(),
        "hostname": hostname,
        "osPlatform": node_platform_name(),
        "osDistro": os_distro,
        "osRelease": os_release,
        "arch": std::env::consts::ARCH,
        "cpuModel": cpu_model,
        "totalMemory": format!("{total_gb} GB"),
        "loggedInUser": current_username(),
        "agentVersion": "0.1.0-rust"
    });

    let resp = ureq::post(&format!("{clean_url}/api/devices/enroll"))
        .set("Content-Type", "application/json")
        .send_json(payload)
        .map_err(|e| format!("Enrollment HTTP error: {e}"))?;

    let enrolled: EnrollResponse = resp
        .into_json()
        .map_err(|e| format!("Invalid enrollment JSON response: {e}"))?;

    let cfg = AgentConfig {
        server_url: clean_url.to_string(),
        device_id: enrolled.device_id,
        device_token: enrolled.device_token,
        organization_id: enrolled.organization_id,
        organization_name: enrolled.organization_name,
    };

    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
    }
    let serialized = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(config_path, serialized).map_err(|e| format!("Failed writing config: {e}"))?;

    Ok(cfg)
}

fn send_heartbeat_and_drain(cfg: &AgentConfig, sys: &mut System) -> Result<usize, String> {
    let (cpu_usage, mem_usage, disk_usage) = collect_metrics(sys);

    // Item #15: Proactive AIOps Anomaly Detection & Safe Auto-Heal telemetry
    let mut auto_heal_events: Vec<serde_json::Value> = Vec::new();
    if disk_usage >= 90 {
        auto_heal_events.push(serde_json::json!({
            "type": "disk_pressure",
            "metric": disk_usage,
            "action": "Flagged critical disk pressure (>=90%) for proactive temp cleanup & IT alert"
        }));
    }
    if mem_usage >= 94 {
        auto_heal_events.push(serde_json::json!({
            "type": "memory_pressure",
            "metric": mem_usage,
            "action": "Captured process memory pressure alert (>=94%)"
        }));
    }

    let payload = serde_json::json!({
        "cpuUsage": cpu_usage,
        "memUsage": mem_usage,
        "diskUsage": disk_usage,
        "loggedInUser": current_username(),
        "servicePrivilege": service::detect_privilege_level(),
        "unattendedReady": true,
        "autoHealEvents": auto_heal_events
    });

    let resp = ureq::post(&format!("{}/api/devices/heartbeat", cfg.server_url))
        .set("Content-Type", "application/json")
        .set("X-Device-Token", &cfg.device_token)
        .send_json(payload)
        .map_err(|e| format!("Heartbeat failed: {e}"))?;

    let body: HeartbeatResponse = resp
        .into_json()
        .map_err(|e| format!("Invalid heartbeat JSON: {e}"))?;

    if !body.ok {
        return Err("Server rejected heartbeat".to_string());
    }

    let mut processed = 0usize;
    for cmd in body.pending_commands {
        if cmd.command.trim() == "__FIXDESK_SCAN_PATCHES__" {
            let found = patches::scan_pending_patches();
            let _ = ureq::post(&format!("{}/api/devices/patches/report", cfg.server_url))
                .set("Content-Type", "application/json")
                .set("X-Device-Token", &cfg.device_token)
                .send_json(serde_json::json!({ "patches": found }));
            let _ = ureq::post(&format!(
                "{}/api/devices/commands/{}/result",
                cfg.server_url, cmd.id
            ))
            .set("Content-Type", "application/json")
            .set("X-Device-Token", &cfg.device_token)
            .send_json(serde_json::json!({
                "status": "completed",
                "stdout": format!("Patch scan complete: {} pending update(s) reported.", found.len()),
                "stderr": ""
            }));
            processed += 1;
            continue;
        }

        let exec = security::execute_safe_command(&cmd.command);
        let result_payload = serde_json::json!({
            "status": exec.status,
            "stdout": exec.stdout,
            "stderr": exec.stderr
        });
        let _ = ureq::post(&format!(
            "{}/api/devices/commands/{}/result",
            cfg.server_url, cmd.id
        ))
        .set("Content-Type", "application/json")
        .set("X-Device-Token", &cfg.device_token)
        .send_json(result_payload);
        processed += 1;
    }

    Ok(processed)
}

fn find_arg_value(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|idx| args.get(idx + 1))
        .cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let subcmd = args.get(1).map(|s| s.as_str()).unwrap_or("--help");
    let config_path = find_arg_value(&args, "--config")
        .map(PathBuf::from)
        .unwrap_or_else(default_config_path);

    match subcmd {
        "--status" | "status" => {
            let mut sys = System::new_all();
            let (cpu, mem, disk) = collect_metrics(&mut sys);
            let enrolled = config_path.exists();
            let info = serde_json::json!({
                "agent": "fixdesk-agent",
                "version": "0.2.0-rust",
                "platform": node_platform_name(),
                "hostname": System::host_name().unwrap_or_default(),
                "enrolled": enrolled,
                "configPath": config_path.to_string_lossy(),
                "service": service::query_service_status(),
                "metrics": { "cpuUsage": cpu, "memUsage": mem, "diskUsage": disk }
            });
            println!("{}", serde_json::to_string(&info).unwrap_or_default());
        }
        "scan-patches" => {
            let found = patches::scan_pending_patches();
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "ok": true,
                    "count": found.len(),
                    "patches": found
                }))
                .unwrap_or_default()
            );
        }
        "service" => {
            let action = args.get(2).map(|s| s.as_str()).unwrap_or("status");
            match action {
                "install" => {
                    let exe = std::env::current_exe()
                        .map(|p| p.to_string_lossy().to_string())
                        .unwrap_or_else(|_| "fixdesk-agent.exe".to_string());
                    let interval: u64 = find_arg_value(&args, "--interval")
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(30);
                    match service::install_native_service(&exe, interval) {
                        Ok(msg) => println!("{}", serde_json::json!({ "ok": true, "message": msg })),
                        Err(err) => {
                            eprintln!("[fixdesk-agent] {err}");
                            std::process::exit(1);
                        }
                    }
                }
                "uninstall" => match service::uninstall_native_service() {
                    Ok(msg) => println!("{}", serde_json::json!({ "ok": true, "message": msg })),
                    Err(err) => {
                        eprintln!("[fixdesk-agent] {err}");
                        std::process::exit(1);
                    }
                },
                _ => {
                    println!("{}", serde_json::to_string(&service::query_service_status()).unwrap_or_default());
                }
            }
        }
        "enroll" => {
            let server_url = find_arg_value(&args, "--server")
                .or_else(|| std::env::var("FIXDESK_SERVER_URL").ok())
                .unwrap_or_else(|| {
                    eprintln!("Error: --server <URL> or FIXDESK_SERVER_URL is required.");
                    std::process::exit(2);
                });
            let token = find_arg_value(&args, "--token")
                .or_else(|| std::env::var("FIXDESK_ENROLLMENT_TOKEN").ok())
                .unwrap_or_else(|| {
                    eprintln!("Error: --token <TOKEN> or FIXDESK_ENROLLMENT_TOKEN is required.");
                    std::process::exit(2);
                });

            match enroll_device(&server_url, &token, &config_path) {
                Ok(cfg) => {
                    println!(
                        "{}",
                        serde_json::json!({
                            "ok": true,
                            "deviceId": cfg.device_id,
                            "organizationName": cfg.organization_name,
                            "configPath": config_path.to_string_lossy()
                        })
                    );
                }
                Err(err) => {
                    eprintln!("[fixdesk-agent] {err}");
                    std::process::exit(1);
                }
            }
        }
        "run" => {
            let once = args.iter().any(|a| a == "--once");
            let interval_secs: u64 = find_arg_value(&args, "--interval")
                .and_then(|s| s.parse().ok())
                .unwrap_or(30);

            let cfg: AgentConfig = if config_path.exists() {
                let raw = fs::read_to_string(&config_path).unwrap_or_else(|e| {
                    eprintln!("[fixdesk-agent] Failed to read config: {e}");
                    std::process::exit(1);
                });
                serde_json::from_str(&raw).unwrap_or_else(|e| {
                    eprintln!("[fixdesk-agent] Invalid config JSON: {e}");
                    std::process::exit(1);
                })
            } else if let (Ok(server), Ok(token)) = (
                std::env::var("FIXDESK_SERVER_URL"),
                std::env::var("FIXDESK_ENROLLMENT_TOKEN"),
            ) {
                enroll_device(&server, &token, &config_path).unwrap_or_else(|e| {
                    eprintln!("[fixdesk-agent] Auto-enrollment failed: {e}");
                    std::process::exit(1);
                })
            } else {
                eprintln!("[fixdesk-agent] Not enrolled. Run: fixdesk-agent enroll --server <URL> --token <TOKEN>");
                std::process::exit(1);
            };

            let mut sys = System::new_all();
            loop {
                match send_heartbeat_and_drain(&cfg, &mut sys) {
                    Ok(count) => {
                        if once {
                            println!(
                                "{}",
                                serde_json::json!({
                                    "ok": true,
                                    "deviceId": cfg.device_id,
                                    "commandsProcessed": count
                                })
                            );
                            break;
                        }
                    }
                    Err(err) => {
                        eprintln!("[fixdesk-agent] {err}");
                        if once {
                            std::process::exit(1);
                        }
                    }
                }
                thread::sleep(Duration::from_secs(interval_secs));
            }
        }
        _ => {
            eprintln!("FixDesk AI Native Rust Endpoint Agent");
            eprintln!("Usage:");
            eprintln!("  fixdesk-agent status [--config <path>]");
            eprintln!("  fixdesk-agent enroll --server <url> --token <fxenroll_...> [--config <path>]");
            eprintln!("  fixdesk-agent run [--once] [--interval <secs>] [--config <path>]");
            std::process::exit(2);
        }
    }
}
