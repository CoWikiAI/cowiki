# DeepSeek Harness in CoWiki

DeepSeek Harness (DSH) is available in CoWiki's Agent sidebar through DSH's
built-in [Agent Client Protocol](https://agentclientprotocol.com) server,
`dsh acp`. CoWiki drives DSH over stdio with its existing ACP runtime; DSH
keeps ownership of the model route, account sign-in, tools and MCP client.

## Requirements

- DeepSeek Harness Desktop installed and signed in to a DeepSeek Account.
  This was verified against DSH Desktop `0.3.0-rc.4`.
- The `dsh` CLI available to CoWiki. On Windows, DSH installs it under
  `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin` and adds
  that folder to the user PATH; CoWiki checks PATH and the standard per-user and
  Program Files install folders. On macOS/Linux, `dsh` must be on the login
  shell's PATH (`dsh --version` should work in a terminal).
- Restart CoWiki after installing DSH so it inherits the updated PATH.

No CoWiki account, API key or separate MCP process is needed for local work.
CoWiki does not read or store DSH credentials.

## Models and defaults

DSH reports its models as ACP `configOptions` (provider groups) rather than ACP
`models`. CoWiki flattens them into the model picker, for example:

- `DeepSeek Account · DeepSeek-V4.1-Flash` (default when signed in)
- `DeepSeek Account · DeepSeek-V4-Pro`
- `DeepSeek API · deepseek-v4-flash` (only useful when the DSH environment has
  `DEEPSEEK_API_KEY`; CoWiki v1 does not manage API keys)

The picker and composer footer show these as compact labels so the selected
model is readable at a glance: `Account·V4.1-Flash`, `Account·V4-Pro`,
`API·V4-flash`. Hover the footer label or a choice to see the full name and
description. Other Agents' model names are shown unchanged.

A new DeepSeek Harness session starts on the first offered `deepseek-account`
route instead of DSH's shipped `deepseek-official` default, so it works with the
signed-in desktop account out of the box. Choosing another model in CoWiki's
model picker is remembered per Agent and applied with
`session/set_config_option`; an already-selected account model is kept when a
session is resumed. `reasoning_effort` is not exposed in CoWiki v1 and stays at
DSH's default (`high`).

If DSH reports `no API key for provider route "deepseek-official"`, pick a
`DeepSeek Account · …` model in the picker. If no account route is listed,
sign in to DeepSeek Harness Desktop again and re-check the Agent.

## Isolation, permissions and review

By default DeepSeek Harness runs in **New Agent Change** (an isolated worktree)
with DSH's `workspace-write` sandbox and `ask` approval policy. CoWiki pins
`DSH_PERMISSION_MODE=workspace-write` for Standard sessions, so an inherited
`DSH_PERMISSION_MODE` in the environment cannot silently widen them. Standard
sessions start in New Agent Change; the backend rejects a Live DSH session
unless the explicit full-access opt-in is present, so expected edits go
through CoWiki's diff review and merge.

Rationale: in the verified DSH build, a workspace write tool call executed
without asking CoWiki for a `session/request_permission` approval. DSH owns its
own permission policy; CoWiki does not rely on per-action approvals for DSH.
The Agent Change worktree keeps expected edits separate so you can review the
diff and merge it.

The Agent Change is a **workflow and review boundary, not a security sandbox**.
CoWiki does not confine DSH's own tools. In a probe with DSH 0.3.0-rc.4's
default `workspace-write` mode, DSH's `write` tool still created a file at
`../dsh-perm-outside.txt`, outside the session cwd. Use DeepSeek Harness only
on Spaces you trust, keep Git checkpoints, and do not treat the worktree as
protection from a misbehaving or prompt-injected Agent. The same probe also ran
a `pwsh` tool call, which failed under the default Windows `workspace-write`
sandbox with `sandbox-local: windows-acl workspace grant failed` (Win32 5);
DSH's error suggested running with `danger-full-access` (see Full access below).

A new Agent Change is created the same way as for other Agents; the Agent name
in its title is "DeepSeek Harness". The isolated worktree also gets its own
Space-scoped `cowiki` MCP server, so `get_space_context`, `search_pages`,
`hybrid_search`, `get_page`, `list_backlinks`, `list_broken_links` and
`validate_okf` are available during the task. Only `--mcp` retrieval is
mounted in v1.

### Full access (high risk)

DeepSeek Harness has a per-session, **default-off** full-access opt-in. The
person must click **Enable full access…** (or choose **Current Draft** in
Standard), read the blocking risk dialog and tick its acknowledgment before
**Enable full access** becomes clickable. When enabled:

- CoWiki launches DSH with `DSH_PERMISSION_MODE=danger-full-access` (DSH's
  full-access sandbox plus approval policy `never`).
- **Current Draft** can now be selected in addition to New Agent Change. (In
  Standard the location control still shows both choices, like other Agents;
  clicking Current Draft opens this risk dialog and confirming selects it.)
  Choosing Current Draft writes directly to real files with no diff review or
  merge. Staying in New Agent Change keeps the review flow, but DSH's tools are
  not confined to the worktree (see above).
- The new-session form and the active session show warning copy / a **Full
  access** badge. The dialog lists the risks: files outside the workspace,
  local commands, network access, no per-action approvals for CoWiki to
  intercept, direct Draft edits, possibly irreversible effects, and that the
  choice is for this session only.
- The choice is stored on that session for audit/resume. Creating the session
  consumes the draft confirmation immediately: every New session entry (the
  header `+`, the menu, or opening an Agent Change request) returns the new
  form to Standard + New Agent Change, even when DeepSeek Harness is already
  the default Agent. The existing session keeps its own `fullAccess` marker
  (and warning/badge); a later session must be confirmed again. Backend Live
  DSH sessions are rejected unless the explicit `fullAccess` flag is present
  (and the flag is rejected for Agents other than DeepSeek Harness).
- Closing full access returns to Standard and moves a live Draft draft back to
  New Agent Change.

Use full access only in trusted workspaces, ideally a disposable test Space and
with a commit or backup, because DSH may run commands and change files without
CoWiki being able to pause or undo them.

## Space instructions

ACP v1 has no system-prompt field, and DSH does not expose a system-prompt
`_meta` extension. On the first prompt of a new DSH session CoWiki sends
`SPACE_PROTOCOL` plus the mode prompt as a leading text block alongside the
person's message in the same `session/prompt`. CoWiki's transcript shows only
the person's text. Later turns and resumed sessions (`session/resume`) do not
repeat the instructions block, since the resumed conversation already retains
the first turn's context (consistent with all tier-3 ACP agents in issue #186).

DSH also auto-loads workspace `AGENTS.md` / `CLAUDE.md` files; CoWiki does not
write its instructions into the Space or worktree for DSH.

## What is and is not exposed

DSH's ACP server is automation-only and exposes the standard semantic surface.
CoWiki shows assistant text, reasoning, tool call cards, usage/plan updates and
errors. DSH Desktop-only surfaces (title generation, todo/terminal cards,
elicitation, ACP modes, image prompts, session load/fork) are not available
through ACP and are not shown.

DSH Desktop ships profiles `desktop`, `web`, `headless` and `acp`, but no
interactive TUI profile. DeepSeek Harness is therefore a sidebar-only Agent:
`dsh tui` is not available, and a terminal launch for DSH is rejected with
"DeepSeek Harness runs in the Agent sidebar only".

## Windows launcher

`dsh` on Windows is `dsh.cmd`, a wrapper that sets `ELECTRON_RUN_AS_NODE=1` and
runs:

```
DeepSeek Harness.exe --expose-internals <resources>\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js %*
```

CoWiki does not pass batch files to cmd.exe. For `dsh.cmd` it validates the
standard installation layout and starts `DeepSeek Harness.exe` directly with
`--expose-internals <cli.js> acp` and `ELECTRON_RUN_AS_NODE=1`, so prompts, MCP
configuration and Unicode paths remain literal argv. On macOS/Linux it starts
`dsh acp` directly from PATH.

If DSH changes its packaged layout or ships a native launcher, the Windows
resolver is the only place to update (`terminal/windows_process.rs`).

## Multi-platform verification

Windows was verified locally against DSH Desktop `0.3.0-rc.4` (ACP handshake,
DeepSeek Account prompt, tool write, session close and resume, plus CoWiki's
Rust tests). macOS and Linux use the simpler direct `dsh acp` launch path and
need volunteers to verify startup and a basic sidebar chat on this PR.

Suggested check (macOS / Linux):

1. Install DeepSeek Harness Desktop and sign in. Confirm `dsh --version` works
   in your login shell; `dsh acp` should start an ACP stdio server that waits
   for input (Ctrl+C to exit).
2. Run CoWiki from this branch (`cd web && npm ci && npm run desktop:dev`) or
   install the PR's build.
3. Open a Space. In the Agent panel choose **DeepSeek Harness**. Confirm the
   Standard permission is selected, **New Agent Change** is active, both
   location choices are visible (clicking **Current Draft** in Standard should
   open the full-access risk dialog — cancel it to stay Standard), and the
   model picker shows `DeepSeek Account · …`; the default should be
   `DeepSeek Account · DeepSeek-V4.1-Flash`.
4. Send a short message (e.g. ask it to reply `OK`). Confirm the reply appears
   and the model label matches.
5. Ask it to edit a test page in the Agent Change, confirm the file change is
   inside the worktree, review the diff, then merge or discard.
6. Ask it to search the Space with the `cowiki` MCP tools (e.g. "Use the cowiki
   MCP tools to search for …") and confirm tool calls succeed.
7. Optional: reopen the session after quitting CoWiki and send another message
   to check `session/resume`.
8. Optional, in a disposable test Space only: click **Enable full access…** and
   confirm the dialog cannot be confirmed until the risk checkbox is ticked,
   that enabling it unlocks **Current Draft** with a visible **Full access**
   badge/warning, and that **Disable full access** returns to **New Agent
   Change**. Please do not use full access on real work for this test.

Report OS version, DSH version, steps and results (including screenshots for
failures) on the pull request or issue #224.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| "DeepSeek Harness is not installed, or its `dsh` CLI is not on PATH" | Install DSH Desktop or add its runtime CLI folder to PATH, restart CoWiki, then re-check the Agent. |
| "DeepSeek Harness is not completely installed at …" | The `dsh.cmd` wrapper exists but `DeepSeek Harness.exe` or `app.asar` is missing; reinstall DSH. |
| `no API key for provider route "deepseek-official"` | Pick a `DeepSeek Account · …` model; the account route requires DSH Desktop to be signed in. |
| DSH exits immediately | Run `dsh --version` and `dsh acp` in a terminal to see DSH's own error; update DSH if ACP is missing. |
| `pwsh` fails with `sandbox-local: windows-acl workspace grant failed` | DSH's Standard Windows `workspace-write` sandbox could not set the ACL grant for the workspace. If you trust the Space, enable **Full access** for the session; CoWiki then launches DSH with `danger-full-access` and no per-action approval prompts. |
| No model picker options | Re-check the Agent; DSH reports models only from `session/new` `configOptions`. |
| Terminal does not support DSH | Expected: DSH Desktop has no TUI profile; use the Agent sidebar. |
