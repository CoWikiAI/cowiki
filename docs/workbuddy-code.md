# WorkBuddy Code (ACP Agent)

CoWiki can run **WorkBuddy Code** (Tencent's AI coding CLI, renamed from
CodeBuddy Code on 2026-12-15) in the Agent sidebar through its built-in Agent
Client Protocol server (`codebuddy --acp`, tested against 2.191.9).

## Before you start

Use the standalone **WorkBuddy Code CLI**:

1. Install it (Node.js 18+):
   `npm install -g @tencent-ai/codebuddy-code`
   (the package still uses the original name; it installs the `codebuddy` and
   `cbc` commands).
2. Sign in once in a terminal: run `codebuddy` and use `/login`, then finish the
   browser sign-in (WorkBuddy offers Google/GitHub, WeChat, iOA and enterprise
   domain accounts). `cbc` is the same CLI if you prefer the short command.
3. Confirm `codebuddy --version` works, then click **Check again** in CoWiki.

### Why the WorkBuddy desktop app alone is not used

The WorkBuddy AI desktop app does bundle a `codebuddy` CLI under its resources
folder, and newer installers move it under `versions/<version>/`. CoWiki does
**not** launch that bundled copy: it expects Electron's runtime plus
WorkBuddy's private credential bootstrap to read the desktop login, and both
the layout and bootstrap are not stable ACP interfaces. The standalone CLI is
the supported, same-ACP-as-other-Agents path. Its login is separate from the
desktop app, so complete `/login` in the CLI as well.

WorkBuddy Code reads credentials from its own login; CoWiki never reads or
stores them.

## How CoWiki runs it

- Command: `codebuddy`, ACP arguments: `--acp`.
- CoWiki finds it through the login-shell PATH on macOS/Linux and PATH plus the
  npm global folder (`%APPDATA%\npm`) on Windows.
- **Sidebar only**: the legacy terminal entry point rejects WorkBuddy Code.
- **ACP style matches the other Agents**: the existing ACP adapter is reused;
  the read-only `cowiki` MCP server is passed in `session/new.mcpServers`;
  approval requests become CoWiki approval cards; if WorkBuddy starts in a mode
  that runs tools without asking, CoWiki switches it to its asking mode or
  refuses the session. There is no DSH-style full-access opt-in for WorkBuddy.
- WorkBuddy advertises account providers (`iOA`, `external`, `internal`,
  `selfhosted`) on ACP `initialize`. CoWiki does not auto-pick the first one
  (iOA is Tencent-internal); instead of showing a broken ACP Sign in button it
  tells you: `Run \`codebuddy\` in a terminal and use \`/login\` to sign in, then
  check again.`
- CoWiki does not inject the Space protocol as a system prompt for WorkBuddy
  yet (#186); WorkBuddy keeps its own project instructions and rules.

## If it is not ready

| Message | What to do |
| --- | --- |
| `WorkBuddy Code CLI is not installed or is not on PATH ...` | Install `@tencent-ai/codebuddy-code`, open a new terminal and confirm `codebuddy --version`, then click **Check again**. |
| `WorkBuddy Code is installed but not signed in. Run \`codebuddy\` in a terminal and use \`/login\` ...` | Run `codebuddy`, enter `/login` in the TUI and complete the browser sign-in (or run `cbc`), then click **Check again**. |
| `... did not answer the Agent Client Protocol handshake` | Run `codebuddy --acp` in a terminal to see WorkBuddy's own error; update the CLI if the installed version is too old. |

`WorkBuddy Code` stays a brand name in both English and Chinese.

## Verification

- Rust tests cover `codebuddy --acp` launch arguments, the ACP sidebar session
  through the fake ACP server, skipping the `iOA`-first account providers, and
  the signed-out `/login` message (with no “Agent menu” hint).
- The real `codebuddy --acp` `initialize` handshake was checked locally against
  WorkBuddy Code CLI 2.191.9 on Windows: it advertises ACP v1, `loadSession`,
  MCP capabilities, prompt capabilities, and the four account providers above;
  `session/new` without login returns `Authentication required`.
- A full logged-in chat turn still needs a tester with a WorkBuddy account;
  please report OS, CLI version and result on the PR.
