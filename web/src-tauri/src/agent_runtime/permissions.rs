//! Which provider requests CoWiki can show as an approval, and the fixed
//! permission boundary every native session runs inside.
//!
//! Fail closed: a request outside this table is answered "unsupported" and
//! never approved. There are no session-wide or permanent grants; each
//! approval allows one action.

use serde_json::{json, Value};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexApproval {
    Command,
    File,
    McpTool,
}

/// Codex app-server request methods CoWiki shows as an approval card.
pub fn classify_approval(method: &str) -> Result<CodexApproval, String> {
    match method {
        "item/commandExecution/requestApproval" => Ok(CodexApproval::Command),
        "item/fileChange/requestApproval" => Ok(CodexApproval::File),
        "mcpServer/elicitation/request" => Ok(CodexApproval::McpTool),
        // Network/filesystem escalation, arbitrary user input and legacy
        // approval methods are not something one click should grant.
        other => Err(format!("CoWiki does not support {other}")),
    }
}

/// The JSON a Codex approval request expects for one allow/deny.
pub fn codex_decision(kind: CodexApproval, allow: bool) -> Value {
    match (kind, allow) {
        (CodexApproval::Command | CodexApproval::File, true) => json!({"decision": "accept"}),
        (CodexApproval::Command | CodexApproval::File, false) => json!({"decision": "decline"}),
        (CodexApproval::McpTool, true) => json!({"action": "accept", "content": {}}),
        (CodexApproval::McpTool, false) => json!({"action": "decline"}),
    }
}

/// Thread-level policy: ask before anything the sandbox does not allow.
pub const CODEX_APPROVAL_POLICY: &str = "on-request";
pub const CODEX_APPROVALS_REVIEWER: &str = "user";
pub const CODEX_SANDBOX_MODE: &str = "workspace-write";

/// The turn may write to the session and standard temporary directories.
pub fn codex_sandbox_policy(cwd: &Path) -> Value {
    json!({
        "type": "workspaceWrite",
        "writableRoots": [cwd.to_string_lossy()],
        "networkAccess": false,
        "excludeTmpdirEnvVar": false,
        "excludeSlashTmp": false,
    })
}

/// Checks what Codex reports it will actually enforce after the user's
/// `config.toml` was applied. Anything wider than workspace-write without
/// network, or an approval policy that never asks, refuses the session.
pub fn verify_codex_thread_policy(response: &Value, cwd: &Path) -> Result<(), String> {
    match response.get("approvalPolicy").and_then(Value::as_str) {
        Some(CODEX_APPROVAL_POLICY | "untrusted") => {}
        Some("never") => return Err(
            "Codex is configured to never ask for approval (approval_policy = \"never\"). CoWiki will not start it with that setting."
                .to_string(),
        ),
        _ => return Err("Codex did not confirm a supported approval policy".into()),
    }
    // Older CLIs have no reviewer field. Newer versions can route an
    // on-request prompt to an automatic reviewer instead of the user.
    if response
        .get("approvalsReviewer")
        .is_some_and(|reviewer| reviewer.as_str() != Some(CODEX_APPROVALS_REVIEWER))
    {
        return Err("CoWiki needs Codex to send approval requests to the user".into());
    }
    let sandbox = response
        .get("sandbox")
        .ok_or_else(|| "Codex did not report its sandbox".to_string())?;
    let writable = match sandbox.get("type").and_then(Value::as_str) {
        Some("readOnly") => false,
        Some("workspaceWrite") => true,
        Some(other) => return Err(format!(
            "Codex is configured with the {other} sandbox. CoWiki only runs Agents in a workspace-write sandbox."
        )),
        None => return Err("Codex reported an unknown sandbox".to_string()),
    };
    if sandbox.get("networkAccess").and_then(Value::as_bool) != Some(false) {
        return Err("Codex did not confirm that sandbox network access is disabled".into());
    }
    let cwd = cwd
        .canonicalize()
        .map_err(|_| "CoWiki could not resolve the Space directory")?;
    if let Some(reported) = response.get("cwd") {
        let reported = reported
            .as_str()
            .map(Path::new)
            .filter(|path| path.is_absolute())
            .and_then(|path| path.canonicalize().ok());
        if reported.as_ref() != Some(&cwd) {
            return Err("Codex reported a different working directory for this Space".into());
        }
    }
    if writable {
        let roots = sandbox
            .get("writableRoots")
            .and_then(Value::as_array)
            .ok_or("Codex did not report its writable roots")?;
        for root in roots {
            let root = root
                .as_str()
                .ok_or("Codex reported an invalid writable root")?;
            if !is_allowed_writable_root(Path::new(root), &cwd) {
                return Err(format!(
                    "Codex is configured to write outside this Space ({root}). Remove that writable root to use it in CoWiki."
                ));
            }
        }
    }
    Ok(())
}

fn is_allowed_writable_root(root: &Path, cwd: &Path) -> bool {
    let Some(root) = existing_ancestor(root) else {
        return false;
    };
    if root.starts_with(cwd) {
        return true;
    }
    temporary_roots()
        .iter()
        .any(|temporary| root.starts_with(temporary))
}

fn temporary_roots() -> Vec<PathBuf> {
    let mut roots = vec![PathBuf::from("/tmp"), PathBuf::from("/private/tmp")];
    if let Ok(temporary) = std::env::temp_dir().canonicalize() {
        roots.push(temporary);
    }
    roots
}

/// ACP permission options CoWiki can pick for a one-time decision.
pub fn acp_option(options: &[Value], allow: bool) -> Option<String> {
    let wanted = if allow { "allow_once" } else { "reject_once" };
    let id = options
        .iter()
        .find(|option| option.get("kind").and_then(Value::as_str) == Some(wanted))
        .and_then(|option| option.get("optionId").and_then(Value::as_str))?;
    // Only the ID goes back to the agent. It must identify exactly one option.
    let matches = options
        .iter()
        .filter(|option| option.get("optionId").and_then(Value::as_str) == Some(id));
    (!id.trim().is_empty() && matches.count() == 1).then(|| id.to_owned())
}

/// Claude Code runs in `acceptEdits`: file edits inside its working
/// directory apply without asking (as Codex's workspace-write sandbox does),
/// everything else that needs permission asks CoWiki.
pub const CLAUDE_PERMISSION_MODE: &str = "acceptEdits";

/// Claude Code's built-in tools that write files, and the input field that
/// names the file.
pub fn claude_file_target(tool_name: &str, input: &Value) -> Option<Option<String>> {
    let field = match tool_name {
        "Write" | "Edit" | "MultiEdit" => "file_path",
        "NotebookEdit" => "notebook_path",
        _ => return None,
    };
    Some(
        input
            .get(field)
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    )
}

/// Whether `path` (absolute, or relative to `cwd`) stays inside `cwd`
/// after symlinks: the nearest existing ancestor is resolved, so a link that
/// points out of the Space, `..`, or `/tmp` vs `/private/tmp` cannot cross
/// the boundary.
pub fn inside_workspace(path: &str, cwd: &Path) -> bool {
    if path.is_empty() {
        return false;
    }
    let Ok(root) = cwd.canonicalize() else {
        return false;
    };
    let candidate = Path::new(path);
    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        cwd.join(candidate)
    };
    existing_ancestor(&candidate).is_some_and(|resolved| resolved.starts_with(root))
}

/// Only skip genuinely missing names. A dangling symlink is an existing
/// entry whose target cannot be resolved, so it must stop the walk.
fn existing_ancestor(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return None;
    }
    // A trailing separator would cause even symlink_metadata to follow the link.
    let path = path.components().as_path();
    for ancestor in path.ancestors() {
        match ancestor.symlink_metadata() {
            Ok(_) => {
                let resolved = ancestor.canonicalize().ok()?;
                return (ancestor == path || resolved.is_dir()).then_some(resolved);
            }
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(_) => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_escalation_is_not_a_file_approval() {
        assert!(classify_approval("item/permissions/requestApproval").is_err());
        assert!(classify_approval("item/tool/requestUserInput").is_err());
        assert!(classify_approval("execCommandApproval").is_err());
        assert_eq!(
            classify_approval("item/commandExecution/requestApproval"),
            Ok(CodexApproval::Command)
        );
        assert_eq!(
            classify_approval("item/fileChange/requestApproval"),
            Ok(CodexApproval::File)
        );
    }

    #[test]
    fn decisions_never_grant_for_the_session() {
        for kind in [
            CodexApproval::Command,
            CodexApproval::File,
            CodexApproval::McpTool,
        ] {
            for allow in [true, false] {
                let text = codex_decision(kind, allow).to_string();
                assert!(!text.contains("ForSession"), "{text}");
                assert!(!text.contains("Amendment"), "{text}");
            }
        }
    }

    #[test]
    fn local_config_cannot_widen_the_boundary() {
        let space = tempfile::tempdir().unwrap();
        let cwd = space.path().canonicalize().unwrap();
        let ok = json!({"approvalPolicy": "on-request", "sandbox": {"type": "workspaceWrite", "writableRoots": [cwd.to_string_lossy()], "networkAccess": false}});
        assert!(verify_codex_thread_policy(&ok, &cwd).is_ok());
        let full = json!({"approvalPolicy": "on-request", "sandbox": {"type": "dangerFullAccess"}});
        assert!(verify_codex_thread_policy(&full, &cwd).is_err());
        let never = json!({"approvalPolicy": "never", "sandbox": {"type": "readOnly", "networkAccess": false}});
        assert!(verify_codex_thread_policy(&never, &cwd).is_err());
        let network = json!({"approvalPolicy": "untrusted", "sandbox": {"type": "workspaceWrite", "writableRoots": [], "networkAccess": true}});
        assert!(verify_codex_thread_policy(&network, &cwd).is_err());
        let outside = json!({"approvalPolicy": "on-request", "sandbox": {"type": "workspaceWrite", "writableRoots": ["/Users"], "networkAccess": false}});
        assert!(verify_codex_thread_policy(&outside, &cwd).is_err());
    }

    #[test]
    fn codex_asks_the_user_even_for_read_only_sessions() {
        let space = tempfile::tempdir().unwrap();
        let cwd = space.path();
        let ok = json!({
            "cwd": cwd,
            "approvalPolicy": "untrusted",
            "approvalsReviewer": "user",
            "sandbox": {"type": "readOnly", "networkAccess": false}
        });
        assert!(verify_codex_thread_policy(&ok, cwd).is_ok());
        for reviewer in ["auto_review", "guardian_subagent", "unknown"] {
            let mut auto = ok.clone();
            auto["approvalsReviewer"] = json!(reviewer);
            assert!(verify_codex_thread_policy(&auto, cwd).is_err());
        }
        let mut network = ok.clone();
        network["sandbox"]["networkAccess"] = json!(true);
        assert!(verify_codex_thread_policy(&network, cwd).is_err());
        let mut other = ok;
        other["cwd"] = json!(cwd.parent());
        assert!(verify_codex_thread_policy(&other, cwd).is_err());
    }

    #[test]
    fn codex_requires_a_verifiable_policy_and_writable_roots() {
        let space = tempfile::tempdir().unwrap();
        let cwd = space.path();
        let ok = json!({"approvalPolicy": "on-request", "sandbox": codex_sandbox_policy(cwd)});
        // Older app servers do not report a reviewer.
        assert!(verify_codex_thread_policy(&ok, cwd).is_ok());
        let mut missing = ok.clone();
        missing.as_object_mut().unwrap().remove("approvalPolicy");
        assert!(verify_codex_thread_policy(&missing, cwd).is_err());
        let mut malformed = ok.clone();
        malformed["sandbox"]["networkAccess"] = json!("false");
        assert!(verify_codex_thread_policy(&malformed, cwd).is_err());
        for roots in [
            json!(null),
            json!("."),
            json!([1]),
            json!(["relative"]),
            json!([cwd.join("../missing")]),
        ] {
            let mut invalid = ok.clone();
            invalid["sandbox"]["writableRoots"] = roots;
            assert!(verify_codex_thread_policy(&invalid, cwd).is_err());
        }
    }

    #[test]
    fn acp_choices_are_one_time_only() {
        let options = vec![
            json!({"optionId": "always", "kind": "allow_always", "name": "Always"}),
            json!({"optionId": "once", "kind": "allow_once", "name": "Allow"}),
            json!({"optionId": "no", "kind": "reject_once", "name": "Reject"}),
        ];
        assert_eq!(acp_option(&options, true).as_deref(), Some("once"));
        assert_eq!(acp_option(&options, false).as_deref(), Some("no"));
        assert_eq!(acp_option(&options[..1], true), None);
    }

    #[test]
    fn acp_never_selects_an_ambiguous_or_empty_option_id() {
        for (allow, kind) in [(true, "allow_once"), (false, "reject_once")] {
            let options = [
                json!({"optionId": "shared", "kind": kind}),
                json!({"optionId": "shared", "kind": "allow_always"}),
            ];
            assert_eq!(acp_option(&options, allow), None);
            assert_eq!(
                acp_option(&[json!({"optionId": " ", "kind": kind})], allow),
                None
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn missing_files_are_allowed_but_unresolvable_links_are_not() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let space = temp.path().canonicalize().unwrap().join("space");
        std::fs::create_dir_all(space.join("notes")).unwrap();
        symlink("notes", space.join("alias")).unwrap();
        symlink("../absent", space.join("dangling")).unwrap();
        symlink("loop", space.join("loop")).unwrap();
        assert!(inside_workspace("alias/new/entry.md", &space));
        assert!(is_allowed_writable_root(&space.join("alias/new"), &space));
        for name in [
            "dangling",
            "dangling/",
            "dangling/new.md",
            "loop",
            "loop/new.md",
        ] {
            assert!(!inside_workspace(name, &space), "{name}");
            assert!(
                !is_allowed_writable_root(&space.join(name), &space),
                "{name}"
            );
        }
    }

    #[test]
    fn claude_file_writes_stay_inside_the_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let space = root.join("space");
        let outside = root.join("outside");
        std::fs::create_dir_all(space.join("notes")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(space.join("file.md"), "").unwrap();
        let inside = |path: &str| inside_workspace(path, &space);
        assert!(inside("file.md"));
        assert!(!inside(""));
        assert!(!inside("file.md/child"));
        assert!(!inside("invalid\0name"));
        assert!(inside(space.join("a.md").to_str().unwrap()));
        assert!(inside(space.join("new/dir/b.md").to_str().unwrap()));
        assert!(inside("notes/c.md"));
        assert!(!inside(outside.join("x.md").to_str().unwrap()));
        assert!(!inside(space.join("../outside/x.md").to_str().unwrap()));
        assert!(!inside("../outside/x.md"));
        assert!(!inside("/etc/hosts"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, space.join("link")).unwrap();
            assert!(!inside(space.join("link/x.md").to_str().unwrap()));
        }
        assert_eq!(
            claude_file_target("Write", &json!({"file_path": "/a"})),
            Some(Some("/a".into()))
        );
        assert_eq!(claude_file_target("NotebookEdit", &json!({})), Some(None));
        assert_eq!(claude_file_target("Bash", &json!({"command": "ls"})), None);
    }
}
