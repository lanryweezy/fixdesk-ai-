use std::process::Command;

#[derive(Debug, PartialEq, Eq)]
pub struct ValidatedCommand {
    pub executable: String,
    pub args: Vec<String>,
}

const FORBIDDEN_CHARS: &[char] = &[
    ';', '&', '|', '>', '<', '`', '$', '(', ')', '%', '^', '\r', '\n', '\0',
];

pub fn allowed_commands_for_os(os: &str) -> &'static [&'static str] {
    match os {
        "windows" | "win32" => &[
            "ping",
            "ipconfig",
            "netstat",
            "whoami",
            "hostname",
            "systeminfo",
            "tasklist",
            "nslookup",
            "tracert",
            "arp",
            "sc",
            "winget",
        ],
        "macos" | "darwin" => &[
            "ping",
            "ifconfig",
            "netstat",
            "uptime",
            "whoami",
            "hostname",
            "df",
            "ps",
            "nslookup",
            "scutil",
            "sw_vers",
            "dscacheutil",
            "networksetup",
            "lpstat",
            "brew",
        ],
        _ => &[
            "ping",
            "ifconfig",
            "ip",
            "netstat",
            "ss",
            "uptime",
            "whoami",
            "hostname",
            "df",
            "free",
            "ps",
            "nslookup",
            "uname",
            "systemctl",
            "journalctl",
            "resolvectl",
            "lpstat",
        ],
    }
}

pub fn validate_command(raw: &str, os: &str) -> Result<ValidatedCommand, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty command.".to_string());
    }
    if trimmed.chars().any(|c| FORBIDDEN_CHARS.contains(&c)) {
        return Err(
            "Security policy violation: command contains forbidden shell metacharacters.".to_string(),
        );
    }

    let tokens: Vec<String> = trimmed
        .split_whitespace()
        .map(|s| s.to_string())
        .collect();
    if tokens.is_empty() {
        return Err("Empty command.".to_string());
    }

    let executable = tokens[0].to_lowercase();
    let mut args = tokens[1..].to_vec();
    let allowlist = allowed_commands_for_os(os);

    if !allowlist.contains(&executable.as_str()) {
        return Err(format!(
            "Command '{executable}' is not in the {os} diagnostic allowlist."
        ));
    }

    if executable == "systemctl" && args.first().map(|s| s.as_str()) != Some("status") {
        return Err(
            "Only read-only 'systemctl status <unit>' is permitted by the endpoint agent."
                .to_string(),
        );
    }
    if executable == "sc" && args.first().map(|s| s.to_lowercase()).as_deref() != Some("query") {
        return Err("Only read-only 'sc query <service>' is permitted.".to_string());
    }
    if executable == "winget" && args.first().map(|s| s.to_lowercase()).as_deref() != Some("list") {
        return Err("Only read-only 'winget list' is permitted.".to_string());
    }
    if executable == "brew" && args.first().map(|s| s.to_lowercase()).as_deref() != Some("list") {
        return Err("Only read-only 'brew list' is permitted.".to_string());
    }
    if executable == "dscacheutil" && args.first().map(|s| s.as_str()) != Some("-flushcache") {
        return Err("Only 'dscacheutil -flushcache' is permitted.".to_string());
    }
    if executable == "networksetup" && args.first().map(|s| s.as_str()) != Some("-listallnetworkservices") {
        return Err("Only 'networksetup -listallnetworkservices' is permitted.".to_string());
    }
    if executable == "resolvectl" {
        let sub = args.first().map(|s| s.as_str()).unwrap_or("");
        if sub != "status" && sub != "flush-caches" {
            return Err("Only 'resolvectl status' or 'resolvectl flush-caches' is permitted.".to_string());
        }
    }

    if executable == "ping" && os != "windows" && os != "win32" && !args.iter().any(|a| a == "-c") {
        args.insert(0, "4".to_string());
        args.insert(0, "-c".to_string());
    }

    Ok(ValidatedCommand { executable, args })
}

pub fn scrub_pii(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for token in input.split_inclusive(char::is_whitespace) {
        let trimmed = token.trim_end();
        let trailing = &token[trimmed.len()..];
        let clean = trimmed.trim_matches(|c: char| matches!(c, ',' | ';' | '"' | '\'' | '(' | ')'));
        if clean.contains('@') && clean.contains('.') && !clean.starts_with('@') {
            out.push_str("[EMAIL_REDACTED]");
            out.push_str(trailing);
        } else if is_ipv4(clean) {
            out.push_str("[IP_REDACTED]");
            out.push_str(trailing);
        } else if clean.starts_with("AIza") && clean.len() >= 30 {
            out.push_str("[API_KEY_REDACTED]");
            out.push_str(trailing);
        } else if let Some((k, _)) = trimmed.split_once('=') {
            let kl = k.to_lowercase();
            if kl.contains("password")
                || kl.contains("secret")
                || kl.contains("token")
                || kl.contains("apikey")
                || kl.contains("api_key")
            {
                out.push_str(k);
                out.push_str("=[REDACTED]");
                out.push_str(trailing);
            } else {
                out.push_str(token);
            }
        } else {
            out.push_str(token);
        }
    }
    out
}

fn is_ipv4(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    parts.iter().all(|p| p.parse::<u8>().is_ok())
}

pub struct ExecResult {
    pub status: &'static str,
    pub stdout: String,
    pub stderr: String,
}

pub fn execute_safe_command(raw: &str) -> ExecResult {
    let os = std::env::consts::OS;
    let validated = match validate_command(raw, os) {
        Ok(v) => v,
        Err(reason) => {
            return ExecResult {
                status: "blocked",
                stdout: String::new(),
                stderr: format!("Blocked: {reason}"),
            };
        }
    };

    match Command::new(&validated.executable).args(&validated.args).output() {
        Ok(output) => {
            let stdout = scrub_pii(&String::from_utf8_lossy(&output.stdout));
            let stderr = scrub_pii(&String::from_utf8_lossy(&output.stderr));
            let status = if output.status.success() {
                "completed"
            } else {
                "failed"
            };
            ExecResult {
                status,
                stdout: stdout.chars().take(64_000).collect(),
                stderr: stderr.chars().take(16_000).collect(),
            }
        }
        Err(err) => ExecResult {
            status: "failed",
            stdout: String::new(),
            stderr: format!("Failed to execute '{}': {err}", validated.executable),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_shell_injection_and_disallowed_binaries() {
        assert!(validate_command("ipconfig && calc.exe", "windows").is_err());
        assert!(validate_command("ping 1.1.1.1; rm -rf /", "linux").is_err());
        assert!(validate_command("pkill chrome", "linux").is_err());
        assert!(validate_command("systemctl restart sshd", "linux").is_err());
        assert!(validate_command("systemctl status sshd", "linux").is_ok());
    }

    #[test]
    fn allows_valid_platform_commands() {
        let win = validate_command("ipconfig /all", "windows").expect("valid windows cmd");
        assert_eq!(win.executable, "ipconfig");
        assert_eq!(win.args, vec!["/all"]);

        let unix = validate_command("ping 1.1.1.1", "linux").expect("valid linux ping");
        assert_eq!(unix.args, vec!["-c", "4", "1.1.1.1"]);
    }

    #[test]
    fn scrubs_sensitive_tokens_and_pii() {
        let raw = "User alice@acme.com on 10.0.1.55 with token=topsecret123";
        let clean = scrub_pii(raw);
        assert!(!clean.contains("alice@acme.com"));
        assert!(!clean.contains("10.0.1.55"));
        assert!(!clean.contains("topsecret123"));
        assert!(clean.contains("[EMAIL_REDACTED]"));
        assert!(clean.contains("[IP_REDACTED]"));
        assert!(clean.contains("token=[REDACTED]"));
    }
}
