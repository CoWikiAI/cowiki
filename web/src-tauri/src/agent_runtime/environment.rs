//! The environment an Agent CLI gets when CoWiki starts it directly.
//!
//! A desktop app launched from Finder has a minimal PATH. Capture the login
//! shell's environment once, filter it and use fixed argv for both native and
//! terminal sessions. Starting another login shell could restore credentials
//! from its startup files.
//!
//! Windows has no login shell to probe: the app inherits the environment of
//! the process that started it and `augment_path` appends the usual install
//! folders (including `%APPDATA%\npm`), so Agents installed for the user are
//! still found.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;
#[cfg(not(windows))]
use std::time::Duration;

#[cfg(any(not(windows), test))]
const MARKER: &str = "__COWIKI_AGENT_ENV__";

static LOGIN_ENVIRONMENT: OnceLock<BTreeMap<String, String>> = OnceLock::new();

pub(crate) fn is_cowiki_variable(key: &str) -> bool {
    key.split_once('_')
        .is_some_and(|(prefix, _)| prefix.eq_ignore_ascii_case("COWIKI"))
}

fn filter_environment(environment: &mut BTreeMap<String, String>, profile: Option<String>) {
    // Keep the CLI's own credentials. CoWiki Cloud, embedding keys and
    // internal overrides have no role in local Agent sessions.
    environment.retain(|key, _| !is_cowiki_variable(key));
    // Read-only MCP must use the same profile as the desktop process.
    if let Some(home) = profile {
        environment.insert("COWIKI_HOME".into(), home);
    }
}

pub(crate) fn terminal_environment() -> &'static BTreeMap<String, String> {
    LOGIN_ENVIRONMENT.get_or_init(|| {
        let mut environment = capture_login_environment().unwrap_or_else(|| {
            std::env::vars_os()
                .filter_map(|(key, value)| {
                    let key = key.into_string().ok()?;
                    // A Windows "Path" would overwrite the augmented "PATH"
                    // when the command builder applies case-insensitive keys.
                    let key = if cfg!(windows) && key.eq_ignore_ascii_case("PATH") {
                        "PATH".into()
                    } else {
                        key
                    };
                    Some((key, value.into_string().ok()?))
                })
                .collect()
        });
        filter_environment(&mut environment, std::env::var("COWIKI_HOME").ok());
        augment_path(&mut environment);
        environment
    })
}

pub fn agent_environment() -> Vec<(String, String)> {
    let mut environment = terminal_environment().clone();
    // Only non-interactive sessions and probes need plain output.
    environment.insert("NO_COLOR".into(), "1".into());
    environment.insert("TERM".into(), "dumb".into());
    environment.into_iter().collect()
}

fn capture_login_environment() -> Option<BTreeMap<String, String>> {
    #[cfg(windows)]
    {
        None
    }
    #[cfg(not(windows))]
    {
        let shell = crate::terminal::resolve_agent_lookup_shell();
        let script = format!("printf '\\0{MARKER}\\0'; /usr/bin/env -0");
        let output =
            crate::terminal::run_shell_command(&shell, &script, Duration::from_secs(6)).ok()?;
        if !output.status.success() {
            return None;
        }
        parse_environment(&output.stdout)
    }
}

#[cfg(any(not(windows), test))]
fn parse_environment(stdout: &[u8]) -> Option<BTreeMap<String, String>> {
    let marker = format!("\0{MARKER}\0");
    let text = String::from_utf8_lossy(stdout);
    let start = text.find(&marker)? + marker.len();
    let mut environment = BTreeMap::new();
    for entry in text[start..].split('\0') {
        let Some((key, value)) = entry.split_once('=') else {
            continue;
        };
        if key.is_empty() || key.contains(char::is_whitespace) {
            continue;
        }
        environment.insert(key.to_string(), value.to_string());
    }
    environment.contains_key("PATH").then_some(environment)
}

fn augment_path(environment: &mut BTreeMap<String, String>) {
    let mut directories = environment
        .get("PATH")
        .map(|value| std::env::split_paths(value).collect::<Vec<PathBuf>>())
        .unwrap_or_default();
    for directory in crate::terminal::agent_search_directories() {
        if !directories.contains(&directory) {
            directories.push(directory);
        }
    }
    if let Ok(joined) = std::env::join_paths(directories) {
        environment.insert("PATH".into(), joined.to_string_lossy().into_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_only_receive_the_desktop_profile_from_cowiki() {
        let mut environment = BTreeMap::from([
            ("PATH".into(), "/custom/bin".into()),
            ("OPENAI_API_KEY".into(), "provider".into()),
            ("ANTHROPIC_API_KEY".into(), "provider".into()),
            ("COWIKI_HOME".into(), "/shell-profile".into()),
            ("COWIKI_AGENT_PROMPT".into(), "stale".into()),
            ("COWIKI_API_KEY".into(), "desktop".into()),
            ("CoWiki_Cloud_Token".into(), "desktop".into()),
            ("COWIKI_EMBEDDER_API_KEY".into(), "desktop".into()),
            ("COWIKI_EMBEDDING_API_KEY".into(), "desktop".into()),
        ]);
        filter_environment(&mut environment, Some("/app-profile".into()));
        assert_eq!(environment.len(), 4);
        assert_eq!(environment["PATH"], "/custom/bin");
        assert_eq!(environment["OPENAI_API_KEY"], "provider");
        assert_eq!(environment["ANTHROPIC_API_KEY"], "provider");
        assert_eq!(environment["COWIKI_HOME"], "/app-profile");
        filter_environment(&mut environment, None);
        assert!(!environment.contains_key("COWIKI_HOME"));
    }

    #[test]
    fn parses_only_the_environment_after_the_marker() {
        let mut stdout = b"rc file noise PATH=/wrong\n".to_vec();
        stdout.extend_from_slice(format!("\0{MARKER}\0").as_bytes());
        stdout.extend_from_slice(b"PATH=/usr/bin:/bin\0MULTI=line one\nline two\0bad entry\0");
        let environment = parse_environment(&stdout).unwrap();
        assert_eq!(environment["PATH"], "/usr/bin:/bin");
        assert_eq!(environment["MULTI"], "line one\nline two");
        assert!(!environment.contains_key("bad entry"));
    }

    #[test]
    fn missing_marker_falls_back() {
        assert!(parse_environment(b"PATH=/usr/bin\0").is_none());
    }
}
