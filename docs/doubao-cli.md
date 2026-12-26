# Doubao CLI (ACP Agent)

CoWiki can run **Doubao CLI** (ByteDance) in the Agent sidebar through its
built-in ACP v1 server (`doubao acp serve`, tested against 2.42.1).

## Before you start

**Installing the Doubao chat/desktop app is not enough.** Doubao CLI is a
separate command-line package with its own login:

1. Make sure Node.js and npm are available.
2. Install the CLI:
   `npm install -g @bytedance/doubao-cli --foreground-scripts`
   (the postinstall downloads the native runtime into the per-user app-data
   folder, for example `%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe` on
   Windows or `~/Library/Application Support/doubao_cli/app/current/doubao` on
   macOS).
3. Sign in once: `doubao login` (QR-code sign-in with the Doubao app; in a
   non-interactive terminal `doubao login --qr=png` prints a QR image path).
   `doubao auth status --verify` checks the login.
4. Confirm `doubao --version` works, then click **Check again** in CoWiki.

Doubao CLI reads credentials from its own login store; CoWiki never reads or
stores them. Choosing a Doubao model/effort is done inside Doubao CLI or its
ACP config; CoWiki does not manage Doubao API keys.

> ByteDance's TRAE/Coze teams were merged into the Doubao organisation and the
> TRAE CLI line now lives under the Doubao brand; there is no separate TRAE
> integration in CoWiki.

## How CoWiki runs it

- Command: `doubao`, ACP arguments: `acp serve` (the CLI's documented ACP v1
  stdio entry point; `--acp` is an alias).
- CoWiki finds it through the login-shell PATH on macOS/Linux and PATH plus the
  npm global folder (`%APPDATA%\npm`) on Windows. On Windows npm `.cmd` shims
  are resolved to Node directly, so no cmd.exe re-parsing is involved.
- **Sidebar only**: the legacy terminal entry point rejects Doubao CLI.
- **ACP style matches the other Agents**: the existing ACP adapter is reused;
  the read-only `cowiki` MCP server is passed in `session/new.mcpServers`;
  approval requests become CoWiki approval cards.
- CoWiki launches `doubao acp serve` without `--yolo` / `--permission-mode
  bypass_permissions` (Doubao's default is asking). If Doubao starts in a mode
  that runs tools without asking, CoWiki switches it to its asking mode or
  refuses the session. There is no DSH-style full-access opt-in for Doubao.
- With CoWiki's client capabilities Doubao advertises no ACP auth methods; an
  unauthenticated `session/new` returns “Run doubao login in a terminal”.
  CoWiki turns that into the readiness hint `Run \`doubao login\` in a
  terminal, then check again.` instead of showing a broken Sign in button.
- CoWiki does not inject the Space protocol as a system prompt for Doubao yet
  (#186); Doubao keeps its own project instructions.

## If it is not ready

| Message | What to do |
| --- | --- |
| `Doubao CLI is not installed or is not on PATH ...` | Install `@bytedance/doubao-cli` with the `--foreground-scripts` flag, open a new terminal and confirm `doubao --version`, then click **Check again**. |
| `Doubao CLI is installed but not signed in. Run \`doubao login\` in a terminal ...` | Run `doubao login` (QR sign-in with the Doubao app; `doubao auth status --verify` to check), then click **Check again**. |
| `... did not answer the Agent Client Protocol handshake` | Run `doubao acp serve` in a terminal to see Doubao's own error; update the CLI if it is too old. |

`Doubao CLI` stays a brand name in both English and Chinese.

## Verification

- Rust tests cover the `acp serve` launch arguments, the ACP sidebar session
  through the fake ACP server, and the signed-out `doubao login` message (with
  no “Agent menu” hint).
- The real `doubao acp serve` `initialize` handshake was checked locally
  against Doubao CLI 2.42.1 on Windows: it advertises ACP v1, `loadSession`,
  session `list`, and no auth methods; `session/new` without login returns
  `Authentication required: Run doubao login in a terminal and reconnect.`
- A full logged-in chat turn still needs a tester with a Doubao account;
  please report OS, CLI version and result on the PR.
