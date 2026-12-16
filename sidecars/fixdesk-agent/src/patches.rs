use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPatch {
    pub package_id: String,
    pub name: String,
    pub current_version: String,
    pub available_version: String,
    pub severity: String,
    pub source: String,
}

fn classify_severity(name: &str, id: &str) -> String {
    let lower = format!("{} {}", name.to_lowercase(), id.to_lowercase());
    if lower.contains("security")
        || lower.contains("openssl")
        || lower.contains("chrome")
        || lower.contains("edge")
        || lower.contains("firefox")
        || lower.contains("defender")
        || lower.contains("kernel")
        || lower.contains("ssh")
        || lower.contains("vpn")
        || lower.contains("tls")
    {
        "critical".to_string()
    } else if lower.contains("runtime")
        || lower.contains("dotnet")
        || lower.contains("java")
        || lower.contains("python")
        || lower.contains("node")
        || lower.contains("git")
        || lower.contains("zoom")
        || lower.contains("teams")
        || lower.contains("slack")
    {
        "important".to_string()
    } else {
        "moderate".to_string()
    }
}

pub fn parse_winget_upgrade_output(raw: &str) -> Vec<PendingPatch> {
    let mut patches = Vec::new();
    let mut in_table = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("---") {
            in_table = true;
            continue;
        }
        if !in_table {
            continue;
        }
        if trimmed.to_lowercase().contains("upgrades available") {
            break;
        }
        // Columns are separated by 2+ spaces: Name  Id  Version  Available  Source
        let cols: Vec<&str> = trimmed
            .split("  ")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if cols.len() >= 4 {
            let name = cols[0].to_string();
            let package_id = cols[1].to_string();
            let current_version = cols[2].to_string();
            let available_version = cols[3].to_string();
            let severity = classify_severity(&name, &package_id);
            patches.push(PendingPatch {
                package_id,
                name,
                current_version,
                available_version,
                severity,
                source: "winget".to_string(),
            });
        }
    }
    patches
}

pub fn parse_apt_upgradable_output(raw: &str) -> Vec<PendingPatch> {
    let mut patches = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("Listing") {
            continue;
        }
        // Format: openssl/jammy-security 3.0.2-0ubuntu1.16 amd64 [upgradable from: 3.0.2-0ubuntu1.15]
        let mut parts = trimmed.split_whitespace();
        let pkg_part = match parts.next() {
            Some(p) => p,
            None => continue,
        };
        let avail = parts.next().unwrap_or("unknown").to_string();
        let pkg_name = pkg_part.split('/').next().unwrap_or(pkg_part).to_string();
        let current = trimmed
            .split("from:")
            .nth(1)
            .map(|s| s.trim().trim_end_matches(']').to_string())
            .unwrap_or_else(|| "installed".to_string());
        let severity = if pkg_part.contains("security") {
            "critical".to_string()
        } else {
            classify_severity(&pkg_name, &pkg_name)
        };
        patches.push(PendingPatch {
            package_id: pkg_name.clone(),
            name: pkg_name,
            current_version: current,
            available_version: avail,
            severity,
            source: "apt".to_string(),
        });
    }
    patches
}

pub fn parse_brew_outdated_output(raw: &str) -> Vec<PendingPatch> {
    let mut patches = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: openssl@3 (3.2.0) < 3.3.1
        let name = trimmed.split_whitespace().next().unwrap_or("").to_string();
        if name.is_empty() {
            continue;
        }
        let current = trimmed
            .split('(')
            .nth(1)
            .and_then(|s| s.split(')').next())
            .unwrap_or("installed")
            .to_string();
        let avail = trimmed
            .split('<')
            .nth(1)
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| "latest".to_string());
        let severity = classify_severity(&name, &name);
        patches.push(PendingPatch {
            package_id: name.clone(),
            name,
            current_version: current,
            available_version: avail,
            severity,
            source: "brew".to_string(),
        });
    }
    patches
}

pub fn scan_pending_patches() -> Vec<PendingPatch> {
    match std::env::consts::OS {
        "windows" => {
            if let Ok(out) = Command::new("winget")
                .args(["upgrade", "--accept-source-agreements", "--disable-interactivity"])
                .output()
            {
                let text = String::from_utf8_lossy(&out.stdout);
                return parse_winget_upgrade_output(&text);
            }
            Vec::new()
        }
        "macos" => {
            if let Ok(out) = Command::new("brew").args(["outdated", "--verbose"]).output() {
                let text = String::from_utf8_lossy(&out.stdout);
                return parse_brew_outdated_output(&text);
            }
            Vec::new()
        }
        _ => {
            if let Ok(out) = Command::new("apt").args(["list", "--upgradable"]).output() {
                let text = String::from_utf8_lossy(&out.stdout);
                return parse_apt_upgradable_output(&text);
            }
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_winget_upgrade_table() {
        let sample = "Name                  Id                       Version  Available  Source\n-------------------------------------------------------------------------\nGoogle Chrome         Google.Chrome            124.0    125.0      winget\nGit                   Git.Git                  2.44.0   2.45.2     winget\n2 upgrades available.\n";
        let list = parse_winget_upgrade_output(sample);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].package_id, "Google.Chrome");
        assert_eq!(list[0].severity, "critical");
        assert_eq!(list[1].package_id, "Git.Git");
        assert_eq!(list[1].severity, "important");
    }

    #[test]
    fn parses_apt_and_brew_outputs() {
        let apt = "Listing...\nopenssl/jammy-security 3.0.2-16 amd64 [upgradable from: 3.0.2-15]\n";
        let apt_list = parse_apt_upgradable_output(apt);
        assert_eq!(apt_list.len(), 1);
        assert_eq!(apt_list[0].severity, "critical");
        assert_eq!(apt_list[0].current_version, "3.0.2-15");

        let brew = "openssl@3 (3.2.0) < 3.3.1\n";
        let brew_list = parse_brew_outdated_output(brew);
        assert_eq!(brew_list.len(), 1);
        assert_eq!(brew_list[0].available_version, "3.3.1");
    }
}
