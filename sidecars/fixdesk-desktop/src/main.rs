use std::env;
use std::path::PathBuf;
use std::process::Command;

fn parse_arg(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn find_sibling_binary(name: &str) -> Option<PathBuf> {
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(name);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--version") {
        println!("fixdesk-desktop 0.3.0 (native-rust)");
        return;
    }

    let server_url = parse_arg(&args, "--server")
        .or_else(|| env::var("FIXDESK_SERVER_URL").ok())
        .unwrap_or_else(|| "http://localhost:4000".to_string());

    // Optionally start sibling fixdesk-agent if present and --enroll token provided
    if let Some(token) = parse_arg(&args, "--token") {
        let agent_name = if cfg!(target_os = "windows") {
            "fixdesk-agent.exe"
        } else {
            "fixdesk-agent"
        };
        if let Some(agent_bin) = find_sibling_binary(agent_name) {
            let _ = Command::new(agent_bin)
                .args(["--enroll", &server_url, &token])
                .status();
        }
    }

    // Launch FixDesk in chromeless native OS App Window mode (Edge WebView / Chrome App / default browser)
    if cfg!(target_os = "windows") {
        let app_arg = format!("--app={server_url}");
        let candidates = [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ];
        for browser in candidates {
            if PathBuf::from(browser).exists() {
                if Command::new(browser)
                    .args([&app_arg, "--window-size=1280,840"])
                    .spawn()
                    .is_ok()
                {
                    return;
                }
            }
        }
        let _ = Command::new("cmd")
            .args(["/C", "start", "", &server_url])
            .spawn();
    } else if cfg!(target_os = "macos") {
        let _ = Command::new("open").arg(&server_url).spawn();
    } else {
        let _ = Command::new("xdg-open").arg(&server_url).spawn();
    }
}
