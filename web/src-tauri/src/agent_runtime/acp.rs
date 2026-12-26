//! Agent Client Protocol (ACP v1) adapter over stdio. Used for Antigravity
//! CLI (`agy acp --sandbox`, checked against 1.5.14), Grok (`grok agent stdio`,
//! checked against Grok Build 1.0.67), OpenCode (`opencode acp`), Hermes
//! Agent (`hermes acp`), Cursor (`cursor-agent acp`), and Kimi Code (`kimi acp`).

use super::contract::{AgentApproval, ApprovalKind, ToolKind, ToolStatus};
use super::permissions::acp_option;
use super::provider::{
    EventSink, OpenError, Opened, Provider, ProviderConfig, ProviderEvent, TurnOutcome,
};
use super::rpc::{Framing, Incoming, RpcError, RpcProcess};
use crate::terminal::AgentKind;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

const OPENCODE_CONFIG_CONTENT_ENV: &str = "OPENCODE_CONFIG_CONTENT";

pub const ACP_PROTOCOL_VERSION: u64 = 1;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const SESSION_TIMEOUT: Duration = Duration::from_secs(120);
/// A prompt request stays open for the whole turn.
const PROMPT_TIMEOUT: Duration = Duration::from_secs(12 * 60 * 60);
const SHUTDOWN_GRACE: Duration = Duration::from_millis(1500);

/// How each ACP-capable agent is started, and the environment that keeps it
/// inside CoWiki's boundary.
/// argv after the program, and fixed environment variables.
pub type AcpLaunch = (Vec<&'static str>, Vec<(&'static str, &'static str)>);

pub fn launch_args(agent: AgentKind) -> Option<AcpLaunch> {
    match agent {
        // Grok applies GROK_SANDBOX to its whole process (Seatbelt on macOS):
        // write only the working directory, /tmp and ~/.grok. Approval prompts
        // stay on (default permission mode); nothing is auto-approved.
        AgentKind::Grok => Some((
            vec!["agent", "stdio"],
            vec![
                ("GROK_SANDBOX", "workspace"),
                ("GROK_DEFAULT_PERMISSION_MODE", "default"),
            ],
        )),
        // Antigravity CLI runs its ACP stdio server with terminal sandbox
        // restrictions enabled and defaults to the asking `default` mode.
        AgentKind::Antigravity => Some((vec!["acp", "--sandbox"], vec![])),
        AgentKind::OpenCode => Some((vec!["acp"], vec![])),
        AgentKind::Hermes => Some((vec!["acp"], vec![])),
        AgentKind::Cursor => Some((vec!["acp"], vec![])),
        AgentKind::Kimi => Some((vec!["acp"], vec![])),
        // DeepSeek Harness ships an ACP v1 server; `dsh acp` is its profile
        // entry point. The Windows launcher resolves `dsh.cmd` to bundled
        // Electron in Node mode before these arguments are appended.
        AgentKind::Deepseek => Some((vec!["acp"], vec![])),
        _ => None,
    }
}

pub fn initialize_params() -> Value {
    json!({
        "protocolVersion": ACP_PROTOCOL_VERSION,
        // CoWiki does not lend the agent its own file system or terminal:
        // the agent uses its own tools inside its sandbox.
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "cowiki", "title": "CoWiki", "version": env!("CARGO_PKG_VERSION")},
    })
}

/// Rejects agents that do not speak ACP v1.
pub fn check_initialize(result: &Value) -> Result<(), String> {
    match result.get("protocolVersion").and_then(Value::as_u64) {
        Some(ACP_PROTOCOL_VERSION) => Ok(()),
        Some(other) => Err(format!(
            "this agent speaks ACP version {other}; CoWiki supports version 1"
        )),
        None => Err("this agent did not report an ACP protocol version".into()),
    }
}

fn auth_methods(initialized: &Value) -> impl Iterator<Item = &Value> {
    initialized
        .get("authMethods")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

/// The first auth method CoWiki can run through `authenticate`. A `terminal`
/// method (Kimi Code) only works when the client runs it in a terminal.
pub fn sign_in_method(initialized: &Value) -> Option<&str> {
    auth_methods(initialized)
        .find(|method| method.get("type").and_then(Value::as_str) != Some("terminal"))
        .and_then(|method| method.get("id").and_then(Value::as_str))
}

/// The command a `terminal` auth method asks the person to run themselves.
pub fn terminal_sign_in(agent: AgentKind, initialized: &Value) -> Option<String> {
    let method = auth_methods(initialized)
        .find(|method| method.get("type").and_then(Value::as_str) == Some("terminal"))?;
    let words = |args: Option<&Value>| {
        args.and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|word| !word.is_empty())
            .map(ToOwned::to_owned)
            .collect::<Vec<_>>()
    };
    let declared = method
        .pointer("/_meta/terminal-auth/command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|command| !command.is_empty())
        .map(|command| {
            let mut parts = vec![command.to_string()];
            parts.extend(words(method.pointer("/_meta/terminal-auth/args")));
            parts
        });
    let command = declared.unwrap_or_else(|| {
        let mut parts = vec![agent.command().to_string()];
        parts.extend(words(method.get("args")));
        parts
    });
    Some(command.join(" "))
}

pub fn is_auth_required(error: &RpcError) -> bool {
    match error {
        RpcError::Remote { code, message, .. } => {
            *code == -32000 && message.to_lowercase().contains("auth")
        }
        _ => false,
    }
}

fn write_opencode_instructions_file(instructions: &str) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("cowiki-opencode-instructions");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            return Err(format!("{} must be a plain directory", dir.display()));
        }
        Ok(_) => {}
        Err(_) => fs::create_dir_all(&dir).map_err(|error| error.to_string())?,
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    let path = dir.join(format!(
        "cowiki-protocol-{}.md",
        uuid::Uuid::new_v4().simple()
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path).map_err(|error| error.to_string())?;
    file.write_all(instructions.as_bytes())
        .map_err(|error| error.to_string())?;
    Ok(path)
}

fn merge_opencode_config_content(existing: Option<&str>, instruction_path: &Path) -> String {
    let path_str = instruction_path.to_string_lossy().into_owned();
    let mut config = existing
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    if let Some(object) = config.as_object_mut() {
        let entries = object
            .entry("instructions".to_string())
            .or_insert_with(|| json!([]));
        if let Some(array) = entries.as_array_mut() {
            if !array.iter().any(|item| item.as_str() == Some(&path_str)) {
                array.push(Value::String(path_str));
            }
        } else {
            *entries = json!([path_str]);
        }
    }
    config.to_string()
}

struct PendingPermission {
    request_id: Value,
    options: Vec<Value>,
}

#[derive(Default)]
struct AcpState {
    session_id: String,
    turn: Option<String>,
    message_item: Option<String>,
    thought_item: Option<String>,
    approvals: HashMap<String, PendingPermission>,
    replaying: bool,
    /// Config option that selects the model when the agent advertises
    /// `configOptions` (DeepSeek Harness) instead of ACP `models`.
    model_config_id: Option<String>,
    /// CoWiki instructions still to travel as the leading text block of the
    /// first prompt of a new session when an ACP agent lacks both a native ACP
    /// `_meta` system-prompt surface and a working per-agent CLI channel (#186
    /// tier-3 fallback). Never populated on resumed/loaded sessions.
    instructions: String,
    instructions_sent: bool,
}

pub struct AcpProvider {
    label: String,
    rpc: OnceLock<Arc<RpcProcess>>,
    state: Mutex<AcpState>,
    sink: EventSink,
    instruction_file: Mutex<Option<PathBuf>>,
}

impl AcpProvider {
    fn cleanup_instruction_file(&self) {
        if let Ok(mut guard) = self.instruction_file.lock() {
            if let Some(path) = guard.take() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

impl Drop for AcpProvider {
    fn drop(&mut self) {
        self.cleanup_instruction_file();
    }
}

pub fn open(
    config: ProviderConfig,
    resume: Option<String>,
    sink: EventSink,
) -> Result<Opened, OpenError> {
    let (args, env) = launch_args(config.agent)
        .ok_or_else(|| OpenError::Incompatible("this agent has no ACP entry point".into()))?;
    let label = crate::terminal::agent_display_name(config.agent).to_string();
    let mut launch = config.launch.clone();
    launch.args.extend(args.iter().map(|arg| arg.to_string()));
    launch
        .env
        .retain(|(key, _)| !env.iter().any(|(fixed, _)| fixed == key));
    launch.env.extend(
        env.iter()
            .map(|(key, value)| (key.to_string(), value.to_string())),
    );
    let mut cli_instructions_attached = false;
    let mut instruction_file = None;
    if !config.instructions.trim().is_empty() {
        match config.agent {
            AgentKind::Hermes => {
                // Keep passing HERMES_EPHEMERAL_SYSTEM_PROMPT for Hermes v0.19.x
                // and future builds that forward `client_env` in ACP. Hermes v1.1.1's
                // gateway daemon strips this env var and `acp_adapter` does not
                // forward `client_env`, so leave `cli_instructions_attached` false
                // so new Hermes v1.1.1 sessions still receive instructions via the
                // tier-3 leading text block.
                launch
                    .env
                    .retain(|(key, _)| key != crate::terminal::HERMES_EPHEMERAL_SYSTEM_PROMPT_ENV);
                launch.env.push((
                    crate::terminal::HERMES_EPHEMERAL_SYSTEM_PROMPT_ENV.to_string(),
                    config.instructions.clone(),
                ));
            }
            AgentKind::OpenCode => {
                if let Ok(path) = write_opencode_instructions_file(&config.instructions) {
                    let existing = launch
                        .env
                        .iter()
                        .find(|(key, _)| key == OPENCODE_CONFIG_CONTENT_ENV)
                        .map(|(_, value)| value.clone());
                    let merged = merge_opencode_config_content(existing.as_deref(), &path);
                    launch
                        .env
                        .retain(|(key, _)| key != OPENCODE_CONFIG_CONTENT_ENV);
                    launch
                        .env
                        .push((OPENCODE_CONFIG_CONTENT_ENV.to_string(), merged));
                    instruction_file = Some(path);
                    cli_instructions_attached = true;
                }
            }
            _ => {}
        }
    }
    // DeepSeek Harness: name the permission mode explicitly so an inherited
    // DSH_PERMISSION_MODE never widens a Standard session. Full access is the
    // explicit high-risk opt-in; Standard stays on DSH's workspace-write mode.
    if config.agent == AgentKind::Deepseek {
        launch.env.retain(|(key, _)| key != "DSH_PERMISSION_MODE");
        launch.env.push((
            "DSH_PERMISSION_MODE".to_string(),
            if config.full_access {
                "danger-full-access"
            } else {
                "workspace-write"
            }
            .to_string(),
        ));
    }
    let provider = Arc::new(AcpProvider {
        label: label.clone(),
        rpc: OnceLock::new(),
        state: Mutex::new(AcpState::default()),
        sink: sink.clone(),
        instruction_file: Mutex::new(instruction_file),
    });
    let weak: Weak<AcpProvider> = Arc::downgrade(&provider);
    let on_incoming = Arc::new(move |incoming: Incoming| {
        if let Some(provider) = weak.upgrade() {
            provider.handle(incoming);
        }
    });
    let on_exit = {
        let sink = sink.clone();
        Box::new(move |reason: String| sink(ProviderEvent::Exited { reason }))
    };
    let rpc = match RpcProcess::spawn(&label, &launch, Framing::JsonRpc2, on_incoming, on_exit) {
        Ok(rpc) => rpc,
        Err(error) => {
            provider.cleanup_instruction_file();
            return Err(OpenError::Failed(error));
        }
    };
    let _ = provider.rpc.set(rpc.clone());
    match handshake(&provider, &rpc, &config, resume, cli_instructions_attached) {
        Ok((thread_id, model)) => Ok(Opened {
            provider,
            thread_id,
            model,
        }),
        Err(error) => {
            let _ = rpc.shutdown(SHUTDOWN_GRACE);
            provider.cleanup_instruction_file();
            Err(error)
        }
    }
}

fn mcp_servers(config: &ProviderConfig) -> Value {
    match config.mcp.as_ref() {
        Some(mcp) => json!([{
            "name": "cowiki",
            "command": mcp.command.to_string_lossy(),
            "args": mcp.args,
            "env": [],
        }]),
        None => json!([]),
    }
}

fn handshake(
    provider: &Arc<AcpProvider>,
    rpc: &RpcProcess,
    config: &ProviderConfig,
    resume: Option<String>,
    cli_instructions_attached: bool,
) -> Result<(String, Option<String>), OpenError> {
    let label = &provider.label;
    let initialized = rpc
        .request("initialize", initialize_params(), HANDSHAKE_TIMEOUT)
        .map_err(|error| {
            OpenError::Incompatible(format!(
                "{label} did not complete the ACP handshake: {error}"
            ))
        })?;
    check_initialize(&initialized).map_err(OpenError::Incompatible)?;
    let cwd = config.launch.cwd.to_string_lossy().into_owned();
    // A terminal-only method (Kimi) has no Sign in button, so name the
    // command to run, as the readiness probe does.
    let terminal_only = terminal_sign_in(config.agent, &initialized)
        .filter(|_| sign_in_method(&initialized).is_none());
    let signed_out = |error: &RpcError| {
        is_auth_required(error).then(|| match &terminal_only {
            Some(command) => OpenError::NeedsTerminalSignIn(format!(
                "{label} is not signed in. Run `{command}` in a terminal, then send the message again."
            )),
            None => OpenError::SignedOut(format!("{label} is not signed in")),
        })
    };
    let append_system_prompt = initialized
        .pointer("/agentCapabilities/_meta/antigravity/systemPrompt/append")
        .and_then(Value::as_bool)
        == Some(true)
        && !config.instructions.trim().is_empty();
    let attach_instructions = |params: &mut Value| {
        if append_system_prompt {
            if let Some(object) = params.as_object_mut() {
                object.insert(
                    "_meta".to_string(),
                    json!({"antigravity": {"systemPrompt": {"append": config.instructions}}}),
                );
            }
        }
    };
    let is_resumed = resume.is_some();
    let (session_id, session_result) = match resume {
        Some(session_id) => {
            let resumable = initialized
                .pointer("/agentCapabilities/sessionCapabilities/resume")
                .is_some();
            let loadable = initialized
                .pointer("/agentCapabilities/loadSession")
                .and_then(Value::as_bool)
                == Some(true);
            let mut params =
                json!({"sessionId": session_id, "cwd": cwd, "mcpServers": mcp_servers(config)});
            attach_instructions(&mut params);
            let method = if resumable {
                "session/resume"
            } else if loadable {
                // session/load replays the history as updates; the saved
                // transcript already has it.
                provider
                    .state
                    .lock()
                    .map_err(|_| OpenError::Failed("state unavailable".into()))?
                    .replaying = true;
                "session/load"
            } else {
                return Err(OpenError::ThreadMissing(format!(
                    "{label} cannot resume a saved conversation"
                )));
            };
            let result = rpc.request(method, params, SESSION_TIMEOUT);
            if let Ok(mut state) = provider.state.lock() {
                state.replaying = false;
            }
            let result = result.map_err(|error| {
                signed_out(&error).unwrap_or_else(|| {
                    OpenError::ThreadMissing(format!(
                        "{label} could not reopen this conversation ({error}). CoWiki did not start a new one in its place."
                    ))
                })
            })?;
            enforce_asking_mode(rpc, label, &session_id, &result)?;
            (session_id, result)
        }
        None => {
            let mut params = json!({"cwd": cwd, "mcpServers": mcp_servers(config)});
            attach_instructions(&mut params);
            let result = rpc
                .request("session/new", params, SESSION_TIMEOUT)
                .map_err(|error| {
                    signed_out(&error).unwrap_or_else(|| OpenError::Failed(error.to_string()))
                })?;
            let session_id = result
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or_else(|| OpenError::Failed(format!("{label} did not return a session id")))?
                .to_string();
            enforce_asking_mode(rpc, label, &session_id, &result)?;
            (session_id, result)
        }
    };
    // DeepSeek Harness selects its model through ACP `configOptions` rather
    // than `session/set_model`. `session/resume` may omit the options when it
    // has nothing new to report; its id is still `model` for that agent.
    let model_config_id = config_model_option(&session_result)
        .and_then(|option| option.get("id"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .or_else(|| (config.agent == AgentKind::Deepseek).then(|| "model".to_string()));
    let instructions = if !is_resumed
        && !append_system_prompt
        && !cli_instructions_attached
        && !config.instructions.trim().is_empty()
    {
        config.instructions.clone()
    } else {
        String::new()
    };
    {
        let mut state = provider
            .state
            .lock()
            .map_err(|_| OpenError::Failed("state unavailable".into()))?;
        state.session_id = session_id.clone();
        state.model_config_id = model_config_id.clone();
        state.instructions = instructions;
    }
    let mut model = current_model(&session_result)
        .or_else(|| current_model(initialized.get("_meta").unwrap_or(&Value::Null)));
    // A chosen model wins. Otherwise DeepSeek Harness starts on its account
    // route when one is offered (the shipped default needs an API key).
    let chosen = config
        .model
        .clone()
        .or_else(|| default_model_for(config.agent, &session_result));
    if let Some(chosen) = chosen.as_deref() {
        if model.as_deref() != Some(chosen) {
            set_session_model(rpc, &session_id, chosen, model_config_id.as_deref()).map_err(
                |error| OpenError::Failed(format!("{label} could not switch to {chosen}: {error}")),
            )?;
            model = Some(chosen.to_string());
        }
    }
    Ok((session_id, model))
}

/// ACP reports the session's model under `models` (Grok also under
/// `_meta.modelState` in `initialize`). Agents such as DeepSeek Harness expose
/// it as a `configOptions` select instead.
fn current_model(result: &Value) -> Option<String> {
    result
        .pointer("/models/currentModelId")
        .or_else(|| result.pointer("/modelState/currentModelId"))
        .and_then(Value::as_str)
        .or_else(|| {
            config_model_option(result)
                .and_then(|option| option.get("currentValue"))
                .and_then(Value::as_str)
        })
        .map(ToOwned::to_owned)
}

/// The `configOptions` entry that selects the model (ACP config option
/// category `model`; DeepSeek Harness uses id `model`).
fn config_model_option(response: &Value) -> Option<&Value> {
    response
        .get("configOptions")
        .and_then(Value::as_array)?
        .iter()
        .find(|option| {
            option.get("category").and_then(Value::as_str) == Some("model")
                || option.get("id").and_then(Value::as_str) == Some("model")
        })
}

fn push_config_model_choice(
    choices: &mut Vec<(String, String, Option<String>)>,
    option: &Value,
    group: Option<&str>,
) {
    let Some(value) = option.get("value").and_then(Value::as_str) else {
        return;
    };
    let name = option.get("name").and_then(Value::as_str).unwrap_or(value);
    let label = match group.filter(|group| !group.is_empty()) {
        Some(group) => format!("{group} · {name}"),
        None => name.to_string(),
    };
    let description = option
        .get("description")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    choices.push((value.to_string(), label, description));
}

/// Flatten a `configOptions` model select into `(value, label, description)`.
/// Grouped selects (provider groups in DeepSeek Harness) prefix the option
/// with the group's display name; `value` is the opaque option string.
fn config_model_choices(select: &Value) -> Vec<(String, String, Option<String>)> {
    let mut choices = Vec::new();
    for option in select
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(nested) = option.get("options").and_then(Value::as_array) {
            let group = option
                .get("name")
                .and_then(Value::as_str)
                .or_else(|| option.get("group").and_then(Value::as_str));
            for choice in nested {
                push_config_model_choice(&mut choices, choice, group);
            }
        } else {
            push_config_model_choice(&mut choices, option, None);
        }
    }
    choices
}

/// The model a fresh session should start with when the person did not pick
/// one. DeepSeek Harness ships `deepseek-official` as its default, which needs
/// a `DEEPSEEK_API_KEY`; when its signed-in account route is offered, prefer
/// that route so a new session works out of the box. An already selected
/// account model (for example after resume) is kept.
pub fn default_model_for(agent: AgentKind, response: &Value) -> Option<String> {
    if agent != AgentKind::Deepseek {
        return current_model(response);
    }
    let select = config_model_option(response)?;
    let current = select
        .get("currentValue")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let is_account = |value: &str| value.to_ascii_lowercase().contains("account");
    if current.as_deref().is_some_and(is_account) {
        return current;
    }
    config_model_choices(select)
        .into_iter()
        .find(|(value, _, _)| is_account(value))
        .map(|(value, _, _)| value)
        .or(current)
}

fn set_session_model(
    rpc: &RpcProcess,
    session_id: &str,
    model: &str,
    config_id: Option<&str>,
) -> Result<(), String> {
    if let Some(config_id) = config_id {
        return rpc
            .request(
                "session/set_config_option",
                json!({"sessionId": session_id, "configId": config_id, "value": model}),
                SESSION_TIMEOUT,
            )
            .map(|_| ())
            .map_err(|error| error.to_string());
    }
    rpc.request(
        "session/set_model",
        json!({"sessionId": session_id, "modelId": model}),
        SESSION_TIMEOUT,
    )
    .map(|_| ())
    .map_err(|error| error.to_string())
}

/// The models an ACP agent reports on `session/new` (`models`, standard ACP),
/// on `initialize` (`_meta.modelState`, Grok), or as a `configOptions` model
/// select (DeepSeek Harness), as `(id, name, description, is_current)`.
pub fn listed_models(response: &Value) -> Vec<(String, String, Option<String>, bool)> {
    let state = response
        .pointer("/models")
        .or_else(|| response.pointer("/_meta/modelState"));
    let current = state
        .and_then(|state| state.get("currentModelId"))
        .and_then(Value::as_str);
    let mut models = state
        .and_then(|state| state.get("availableModels"))
        .and_then(Value::as_array)
        .map(|models| {
            models
                .iter()
                .filter_map(|model| {
                    let id = model.get("modelId").and_then(Value::as_str)?;
                    let name = model.get("name").and_then(Value::as_str).unwrap_or(id);
                    let description = model
                        .get("description")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    Some((
                        id.to_string(),
                        name.to_string(),
                        description,
                        Some(id) == current,
                    ))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if models.is_empty() {
        if let Some(select) = config_model_option(response) {
            let current = select.get("currentValue").and_then(Value::as_str);
            models = config_model_choices(select)
                .into_iter()
                .map(|(value, name, description)| {
                    let is_current = Some(value.as_str()) == current;
                    (value, name, description, is_current)
                })
                .collect();
        }
    }
    models
}

/// `listed_models` with CoWiki's chosen default marked for the agent. For
/// DeepSeek Harness the preferred route is the signed-in account rather than
/// the shipped API-key default.
pub fn listed_models_for(
    agent: AgentKind,
    response: &Value,
) -> Vec<(String, String, Option<String>, bool)> {
    let mut models = listed_models(response);
    if let Some(default) = default_model_for(agent, response) {
        if models.iter().any(|(id, ..)| id == &default) {
            for model in &mut models {
                model.3 = model.0 == default;
            }
        }
    }
    models
}

/// Optional human-readable account/tier label from an ACP handshake or session
/// response (e.g. Antigravity's `_meta.antigravity.tier.name`).
pub fn account_label(response: &Value) -> Option<String> {
    response
        .pointer("/_meta/antigravity/tier/name")
        .or_else(|| response.pointer("/_meta/account/email"))
        .or_else(|| response.pointer("/_meta/account/name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(ToOwned::to_owned)
}

/// Session modes that run tools without asking.
pub fn is_unattended_mode(mode_id: &str) -> bool {
    let mode = mode_id.to_ascii_lowercase();
    [
        "bypass", "dontask", "dont_ask", "always", "yolo", "full", "auto", "accept",
    ]
    .iter()
    .any(|marker| mode.contains(marker))
}

/// An agent whose settings start it in a mode that never asks is switched
/// to its asking mode, or the session is refused.
fn enforce_asking_mode(
    rpc: &RpcProcess,
    label: &str,
    session_id: &str,
    result: &Value,
) -> Result<(), OpenError> {
    let Some(current) = result
        .pointer("/modes/currentModeId")
        .and_then(Value::as_str)
    else {
        return Ok(());
    };
    if !is_unattended_mode(current) {
        return Ok(());
    }
    let available = result
        .pointer("/modes/availableModes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let asking = available
        .iter()
        .filter_map(|mode| mode.get("id").and_then(Value::as_str))
        .find(|id| *id == "default")
        .or_else(|| {
            available
                .iter()
                .filter_map(|mode| mode.get("id").and_then(Value::as_str))
                .find(|id| !is_unattended_mode(id) && !id.contains("plan"))
        });
    let Some(asking) = asking else {
        return Err(OpenError::Unsafe(format!(
            "{label} starts in the {current} mode, which runs tools without asking. CoWiki will not start it that way."
        )));
    };
    rpc.request(
        "session/set_mode",
        json!({"sessionId": session_id, "modeId": asking}),
        HANDSHAKE_TIMEOUT,
    )
    .map_err(|error| {
        OpenError::Unsafe(format!(
            "{label} starts in the {current} mode and could not switch to {asking}: {error}"
        ))
    })?;
    Ok(())
}

fn tool_kind(kind: Option<&str>) -> ToolKind {
    match kind.unwrap_or("other") {
        "execute" => ToolKind::Command,
        "edit" | "delete" | "move" => ToolKind::File,
        "read" | "search" | "fetch" => ToolKind::Search,
        "think" => ToolKind::Think,
        _ => ToolKind::Other,
    }
}

fn tool_status(status: Option<&str>) -> Option<ToolStatus> {
    match status? {
        "pending" | "in_progress" => Some(ToolStatus::Running),
        "completed" => Some(ToolStatus::Completed),
        "failed" => Some(ToolStatus::Failed),
        _ => None,
    }
}

fn content_text(content: &Value) -> String {
    let Some(parts) = content.as_array() else {
        return String::new();
    };
    parts
        .iter()
        .filter_map(|part| match part.get("type").and_then(Value::as_str) {
            Some("content") => part
                .pointer("/content/text")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            Some("diff") => {
                let path = part.get("path").and_then(Value::as_str).unwrap_or_default();
                let new_text = part
                    .get("newText")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                Some(if part.get("oldText").is_none_or(Value::is_null) {
                    format!("add {path}\n{new_text}")
                } else {
                    format!("update {path}\n{new_text}")
                })
            }
            Some("terminal") => Some("(terminal output)".into()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn raw_command(raw: Option<&Value>) -> Option<String> {
    let raw = raw?;
    match raw
        .get("command")
        .or_else(|| raw.get("CommandLine"))
        .or_else(|| raw.get("cmd"))
    {
        Some(Value::String(command)) => Some(command.clone()),
        Some(Value::Array(parts)) => Some(
            parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        _ => None,
    }
}

impl AcpProvider {
    fn rpc(&self) -> Result<&Arc<RpcProcess>, String> {
        self.rpc
            .get()
            .ok_or_else(|| format!("{} is not running", self.label))
    }

    fn emit(&self, event: ProviderEvent) {
        (self.sink)(event);
    }

    fn handle(&self, incoming: Incoming) {
        match incoming {
            Incoming::Notification { method, params } if method == "session/update" => {
                self.update(&params)
            }
            Incoming::Notification { .. } => {}
            Incoming::Request { id, method, params } => self.request(id, &method, &params),
            Incoming::Diagnostic(message) => self.emit(ProviderEvent::Notice(message)),
        }
    }

    fn update(&self, params: &Value) {
        let Some(update) = params.get("update") else {
            return;
        };
        let kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let (turn, item_id) = {
            let Ok(mut state) = self.state.lock() else {
                return;
            };
            if state.replaying
                || params.get("sessionId").and_then(Value::as_str)
                    != Some(state.session_id.as_str())
            {
                return;
            }
            let Some(turn) = state.turn.clone() else {
                // Updates outside a prompt (commands list, mode, usage).
                return;
            };
            let item_id = match kind {
                "agent_message_chunk" => {
                    state.thought_item = None;
                    state
                        .message_item
                        .get_or_insert_with(|| format!("message-{}", uuid::Uuid::new_v4().simple()))
                        .clone()
                }
                "agent_thought_chunk" => {
                    state.message_item = None;
                    state
                        .thought_item
                        .get_or_insert_with(|| format!("thought-{}", uuid::Uuid::new_v4().simple()))
                        .clone()
                }
                "tool_call" | "tool_call_update" => {
                    state.message_item = None;
                    state.thought_item = None;
                    update
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string()
                }
                "plan" => "plan".to_string(),
                _ => return,
            };
            (turn, item_id)
        };
        let turn_id = Some(turn);
        let text = update
            .pointer("/content/text")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let event = match kind {
            "agent_message_chunk" => ProviderEvent::Message {
                item_id,
                turn_id,
                text: text.to_string(),
                append: true,
            },
            "agent_thought_chunk" => ProviderEvent::Tool {
                item_id,
                turn_id,
                name: Some("Thinking".into()),
                kind: ToolKind::Think,
                status: Some(ToolStatus::Running),
                output: None,
                append: Some(text.to_string()),
            },
            "tool_call" | "tool_call_update" => {
                let title = update
                    .get("title")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let command = raw_command(update.get("rawInput"));
                let name = title
                    .or(command)
                    .or_else(|| (kind == "tool_call").then(|| "Tool".to_string()));
                ProviderEvent::Tool {
                    item_id,
                    turn_id,
                    name,
                    kind: tool_kind(update.get("kind").and_then(Value::as_str)),
                    status: tool_status(update.get("status").and_then(Value::as_str))
                        .or((kind == "tool_call").then_some(ToolStatus::Running)),
                    output: update.get("content").map(content_text),
                    append: None,
                }
            }
            "plan" => {
                let entries = update
                    .get("entries")
                    .and_then(Value::as_array)
                    .map(|entries| {
                        entries
                            .iter()
                            .map(|entry| {
                                format!(
                                    "[{}] {}",
                                    entry
                                        .get("status")
                                        .and_then(Value::as_str)
                                        .unwrap_or("pending"),
                                    entry
                                        .get("content")
                                        .and_then(Value::as_str)
                                        .unwrap_or_default()
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                ProviderEvent::Tool {
                    item_id,
                    turn_id,
                    name: Some("Plan".into()),
                    kind: ToolKind::Other,
                    status: Some(ToolStatus::Completed),
                    output: Some(entries),
                    append: None,
                }
            }
            _ => return,
        };
        self.emit(event);
    }

    fn request(&self, id: Value, method: &str, params: &Value) {
        let Ok(rpc) = self.rpc() else { return };
        if method != "session/request_permission" {
            let _ = rpc.respond_error(&id, -32601, &format!("CoWiki does not provide {method}"));
            if method.starts_with("fs/") || method.starts_with("terminal/") {
                self.emit(ProviderEvent::Notice(format!(
                    "{} asked CoWiki for {method}; CoWiki does not lend its file system or terminal.",
                    self.label
                )));
            }
            return;
        }
        let cancelled = json!({"outcome": {"outcome": "cancelled"}});
        let accept = {
            let Ok(state) = self.state.lock() else { return };
            params.get("sessionId").and_then(Value::as_str) == Some(state.session_id.as_str())
                && state.turn.is_some()
        };
        if !accept {
            let _ = rpc.respond(&id, cancelled);
            return;
        }
        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
        let options = params
            .get("options")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let kind = match tool_kind(tool_call.get("kind").and_then(Value::as_str)) {
            ToolKind::Command => ApprovalKind::Command,
            ToolKind::File => ApprovalKind::File,
            _ => ApprovalKind::Tool,
        };
        let command = raw_command(tool_call.get("rawInput"));
        let paths = tool_call
            .get("locations")
            .and_then(Value::as_array)
            .map(|locations| {
                locations
                    .iter()
                    .filter_map(|location| {
                        location
                            .get("path")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned)
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let title = tool_call
            .get("title")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| match kind {
                ApprovalKind::Command => "Run a command".into(),
                ApprovalKind::File => "Change files".into(),
                ApprovalKind::Tool => "Use a tool".into(),
            });
        let description = if acp_option(&options, true).is_none() {
            format!(
                "{} only offers a permanent approval here; CoWiki can only decline it.",
                self.label
            )
        } else {
            String::new()
        };
        let approval_id = format!("approval-{}", uuid::Uuid::new_v4().simple());
        let turn_id = {
            let Ok(mut state) = self.state.lock() else {
                return;
            };
            state.approvals.insert(
                approval_id.clone(),
                PendingPermission {
                    request_id: id,
                    options,
                },
            );
            state.turn.clone()
        };
        self.emit(ProviderEvent::Approval(AgentApproval {
            id: approval_id,
            turn_id,
            kind,
            title,
            description,
            command,
            cwd: None,
            paths,
        }));
    }

    fn cancel_pending(&self) {
        let pending = self
            .state
            .lock()
            .map(|mut state| state.approvals.drain().collect::<Vec<_>>())
            .unwrap_or_default();
        let Ok(rpc) = self.rpc() else { return };
        for (approval_id, permission) in pending {
            let _ = rpc.respond(
                &permission.request_id,
                json!({"outcome": {"outcome": "cancelled"}}),
            );
            self.emit(ProviderEvent::ApprovalResolved { approval_id });
        }
    }
}

impl Provider for AcpProvider {
    fn set_model(&self, model: &str) -> Result<(), String> {
        let (session_id, model_config_id) = {
            let state = self
                .state
                .lock()
                .map_err(|_| "state unavailable".to_string())?;
            (state.session_id.clone(), state.model_config_id.clone())
        };
        set_session_model(self.rpc()?, &session_id, model, model_config_id.as_deref())
    }

    fn start_turn(&self, turn_id: &str, text: &str) -> Result<(), String> {
        let rpc = self.rpc()?.clone();
        let (session_id, prompt) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "state unavailable".to_string())?;
            if state.turn.is_some() {
                return Err(format!("{} is already working on a task", self.label));
            }
            state.turn = Some(turn_id.to_string());
            state.message_item = None;
            state.thought_item = None;
            let mut prompt = Vec::new();
            if !state.instructions.trim().is_empty() && !state.instructions_sent {
                prompt.push(json!({"type": "text", "text": state.instructions}));
            }
            prompt.push(json!({"type": "text", "text": text}));
            (state.session_id.clone(), prompt)
        };
        self.emit(ProviderEvent::TurnStarted {
            turn_id: turn_id.to_string(),
        });
        let result = rpc.request(
            "session/prompt",
            json!({"sessionId": session_id, "prompt": prompt}),
            PROMPT_TIMEOUT,
        );
        if let Ok(mut state) = self.state.lock() {
            state.turn = None;
            if result.is_ok() {
                state.instructions_sent = true;
            }
        }
        self.cancel_pending();
        let (outcome, error) = match &result {
            Ok(response) => match response.get("stopReason").and_then(Value::as_str) {
                Some("cancelled") => (TurnOutcome::Interrupted, None),
                Some("refusal") => (
                    TurnOutcome::Failed,
                    Some(format!("{} refused to continue this task.", self.label)),
                ),
                Some("max_tokens") | Some("max_turn_requests") => {
                    self.emit(ProviderEvent::Notice(format!(
                        "{} stopped at its turn limit.",
                        self.label
                    )));
                    (TurnOutcome::Completed, None)
                }
                _ => (TurnOutcome::Completed, None),
            },
            Err(error) => (TurnOutcome::Failed, Some(error.to_string())),
        };
        self.emit(ProviderEvent::TurnFinished {
            turn_id: Some(turn_id.to_string()),
            outcome,
            error,
        });
        Ok(())
    }

    fn interrupt(&self) -> Result<(), String> {
        let session_id = {
            let state = self
                .state
                .lock()
                .map_err(|_| "state unavailable".to_string())?;
            if state.turn.is_none() {
                return Ok(());
            }
            state.session_id.clone()
        };
        // ACP: answer outstanding permission requests as cancelled, then cancel.
        self.cancel_pending();
        self.rpc()?
            .notify("session/cancel", json!({"sessionId": session_id}))
            .map_err(|error| error.to_string())
    }

    fn answer(&self, approval_id: &str, allow: bool) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "state unavailable".to_string())?;
        let permission = state
            .approvals
            .get(approval_id)
            .ok_or_else(|| "This approval is no longer pending".to_string())?;
        let outcome = match acp_option(&permission.options, allow) {
            Some(option_id) => json!({"outcome": {"outcome": "selected", "optionId": option_id}}),
            None if allow => {
                return Err(format!(
                    "{} only offers a permanent approval for this. CoWiki approves one action at a time; decline it instead.",
                    self.label
                ))
            }
            None => json!({"outcome": {"outcome": "cancelled"}}),
        };
        let permission = state.approvals.remove(approval_id).expect("checked above");
        drop(state);
        self.rpc()?
            .respond(&permission.request_id, outcome)
            .map_err(|error| error.to_string())?;
        self.emit(ProviderEvent::ApprovalResolved {
            approval_id: approval_id.to_string(),
        });
        Ok(())
    }

    fn shutdown(&self) -> Result<(), String> {
        let result = match self.rpc.get() {
            Some(rpc) => rpc.shutdown(SHUTDOWN_GRACE),
            None => Ok(()),
        };
        self.cleanup_instruction_file();
        result
    }

    fn is_alive(&self) -> bool {
        self.rpc.get().is_some_and(|rpc| rpc.is_alive())
    }
}
