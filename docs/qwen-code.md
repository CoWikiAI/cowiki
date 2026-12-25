# Qwen Code (ACP Agent)

CoWiki can run **Qwen Code** in the Agent sidebar through its built-in Agent
Client Protocol server (`qwen --acp`).

## Before you start

**Installing the Qwen chat app/desktop client is not enough.** Qwen Code is a
separate command-line Agent and must be installed on the same machine:

- npm: `npm install -g @qwen-code/qwen-code@latest`
- or the official standalone installer for Windows/macOS/Linux (see the
  [Qwen Code quickstart](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/)).

Then configure a model provider once:

1. Run `qwen` in a terminal.
2. Use `/auth` to sign in or configure a provider. Qwen's free OAuth tier ended
   on 2026-04-15; use Alibaba Cloud Coding Plan, an API provider, or another
   supported provider. See the [Qwen authentication guide](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/).
3. Restart CoWiki (or click **Check again** in the Agent panel).

Qwen Code reads credentials from its own configuration/environment; CoWiki
never reads or stores them.

## How CoWiki runs it

- Command: `qwen`, ACP arguments: `--acp` (tested against Qwen Code 0.31.1).
- CoWiki finds Qwen Code through the login-shell PATH on macOS/Linux and PATH
  plus npm/standard user directories on Windows.
- It is a **sidebar-only** Agent: the legacy terminal entry point rejects it.
- The read-only `cowiki` MCP server is passed to the ACP session, so Qwen can
  retrieve Space context and citations. CoWiki's Space protocol is not injected
  as a system prompt for Qwen yet (tracked in #186); Qwen keeps its own project
  instructions.
- Approval requests arrive as CoWiki approval cards. If Qwen starts in a mode
  that runs tools without asking, CoWiki switches it to its asking mode or
  refuses the session. There is no special full-access opt-in for Qwen.

## If it is not ready

| Message | What to do |
| --- | --- |
| `Qwen Code CLI is not installed or is not on PATH` | Install the CLI (see above), open a new terminal and confirm `qwen --version`, then click **Check again**. |
| `Qwen Code is installed but not signed in. Run \`qwen\` in a terminal and use \`/auth\` ...` | Run `qwen`, complete `/auth` (or set the provider environment variables), then click **Check again**. |
| `Qwen Code did not answer the Agent Client Protocol handshake` | Run `qwen --acp` in a terminal to see Qwen's own error; update Qwen Code if the CLI is too old. |

`Qwen Code` stays a brand name in both English and Chinese.

## Verification

- Rust end-to-end tests cover the ACP launch arguments, a fake-ACP sidebar
  session, and the terminal-auth shape Qwen Code reports (`_meta.type =
  "terminal"`), including the signed-out message.
- The ACP `initialize`/`session/new` handshake was checked locally against
  Qwen Code 0.31.1 (`--acp`): it advertises ACP v1 and returns the expected
  authentication-required error before a provider is configured.
- A full logged-in chat turn is still needed from a tester with a configured
  Qwen provider; please report OS, Qwen Code version and result on the PR.
