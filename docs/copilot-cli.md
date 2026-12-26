# GitHub Copilot CLI (ACP Agent)

CoWiki can run **GitHub Copilot CLI** in the Agent sidebar through its built-in
Agent Client Protocol server (`copilot --acp`, tested against Copilot CLI
1.0.129).

## Before you start

**GitHub Copilot in VS Code, JetBrains or github.com is not the same as the
Copilot CLI.** Installing or signing in to those products does not install the
CLI for CoWiki. You need the standalone CLI and a GitHub account with Copilot
access:

- npm (all platforms): `npm install -g @github/copilot`
- Windows: `winget install GitHub.Copilot`
- macOS/Linux: `brew install copilot-cli` (or the install script in the
  [official docs](https://docs.github.com/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli))
- Then sign in once: run `copilot login` in a terminal (it opens the browser;
  GitHub Enterprise users can pass `--host`), or set `GH_TOKEN` /
  `GITHUB_TOKEN` in the environment.
- Verify with `copilot --version`, then click **Check again** in CoWiki.

> VS Code ships a small `copilot` shim on PATH that tells you to install the
> standalone CLI. If `copilot --version` prints “GitHub Copilot CLI was not
> found”, CoWiki cannot use that shim; install `@github/copilot` as above.

Copilot reads credentials from its own login/keychain/environment; CoWiki never
reads or stores them.

## How CoWiki runs it

- Command: `copilot`, ACP arguments: `--acp`.
- CoWiki finds it through the login-shell PATH on macOS/Linux and PATH plus the
  npm global folder (`%APPDATA%\npm`) on Windows.
- **Sidebar only**: the legacy terminal entry point rejects Copilot.
- **ACP style matches the other Agents**: the existing ACP adapter is reused;
  the read-only `cowiki` MCP server is passed in `session/new.mcpServers`;
  approval requests become CoWiki approval cards; if Copilot starts in a mode
  that runs tools without asking, CoWiki switches it to its asking mode or
  refuses the session. There is no DSH-style full-access opt-in for Copilot.
- Copilot reports its login as `_meta.terminal-auth` rather than a clickable
  ACP `authenticate` method, so CoWiki does not show a broken Sign in button;
  readiness instead says: `Run \`copilot login\` in a terminal, then check
  again.`
- CoWiki does not inject the Space protocol as a system prompt for Copilot yet
  (#186); Copilot keeps its own custom instructions (for example repository
  `AGENTS.md` / Copilot instructions files it supports).

## If it is not ready

| Message | What to do |
| --- | --- |
| `GitHub Copilot CLI is not installed or is not on PATH ...` | Install the standalone CLI (npm / winget / brew above), open a new terminal and confirm `copilot --version`, then click **Check again**. |
| `GitHub Copilot CLI is installed but not signed in. Run \`copilot login\` in a terminal ...` | Run `copilot login` (browser OAuth) or set `GH_TOKEN` with Copilot access, then click **Check again**. |
| `... did not answer the Agent Client Protocol handshake` | Run `copilot --acp` in a terminal to see Copilot's own error; update the CLI if it is too old. Enterprise SSO may need `copilot login --host <ghe-host>`. |

`GitHub Copilot CLI` stays a brand name in both English and Chinese.

## Verification

- Rust tests cover the `copilot --acp` launch arguments, the ACP sidebar
  session through the fake ACP server, `_meta.terminal-auth` recognition, and
  the signed-out `copilot login` message (with no “Agent menu” hint).
- The real `copilot --acp` `initialize` handshake was checked locally against
  GitHub Copilot CLI 1.0.129 on Windows: it advertises ACP v1, `loadSession`,
  session `close`/`list`, and the terminal-auth method shown above.
- A full logged-in chat turn still needs verification from a tester with a
  Copilot-enabled GitHub account; please report OS, CLI version and result on
  the PR.
