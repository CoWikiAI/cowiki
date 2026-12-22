# Local MCP contract

CoWiki's current MCP server is embedded in the CoWiki desktop app. It gives an
Agent read-only retrieval over one local Space while Markdown remains the
source of truth.

There is no account, API key, HTTP server, or separate MCP process to configure.
When Codex or Claude Code is started from the Agent panel, CoWiki launches its
own executable in stdio MCP mode and scopes it to the selected Space.

```text
Agent ──stdio──> CoWiki desktop executable ──> local SQLite index
  │                                                │
  └──────────────── edits Markdown files directly ┘
```

SQLite accelerates retrieval and can be rebuilt from the files. MCP does not
own writes, Git history, or review state.

## Which files are visible?

All seven tools read the same working directory as the Agent. Call
`get_space_context` first and check that `root` matches the directory you
intend to use. The returned `space.localPath` points to the same directory.

| `mode` | `changeId` | Visible Markdown | Derived index |
| --- | --- | --- | --- |
| `live` | `null` | Current Draft, including uncommitted edits | Shared desktop SQLite index |
| `background` | Agent Change UUID | The Draft snapshot at dispatch plus edits in this Change | Private in-memory SQLite index per MCP process |

For example, if a person revises `policy.md` after dispatch, a Background
Agent still reads the captured version. When the Agent edits its copy,
subsequent searches, backlinks, and diagnostics see the worktree edit.
Live retrieval sees the person's revision until a merge changes the Draft.

Background MCP opens the Space registry read-only. Its first indexed query
builds the private index using local embeddings, even when a remote embedding
provider is configured for the Draft. The process reuses the index between
calls and releases it on exit. Starting MCP skips desktop repository
preparation, including branch changes and OKF migrations.

The server resolves the Change under the selected Space and checks the active
Change, managed directory, repository and branch before every tool call.
An unavailable or closed Change produces a tool error. Stop using that session
and reopen the intended task before reading more evidence.

## Read-only tools

| Tool | Purpose |
| --- | --- |
| `get_space_context` | Return the selected Space root, mode, Change ID and OKF context (`0.1` / `0.2` / `0.3`). |
| `search_pages` | Search indexed titles and Markdown bodies with OKF v0.3 governance filtering and redirect resolution. |
| `hybrid_search` | Run budgeted section-level BM25 retrieval with hub-dampened 1-hop/2-hop link-graph expansion and line-range citations. |
| `get_page` | Read a full page or an exact range of file lines, with parsed OKF v0.3 metadata. |
| `list_backlinks` | Find pages that link to a document. |
| `list_broken_links` | List unresolved internal Markdown links and wikilinks in the Space. |
| `validate_okf` | Run read-only OKF v0.3 conformance, staleness, trust-reset, redirect, and link diagnostics. |

With `check_links` enabled (the default), `validate_okf` reports a
`broken_source` warning on each page that references a missing or unreadable
local Markdown Source. References in `sources` may use `.cowiki/sources/`,
the legacy `sources/` prefix, or a filename relative to the Source folder.
Prefer a YAML list with one path per item. Repeated references to the same
file produce a single warning per page. Pages without Sources are fine.
The check does not follow symlinks, fetch external URLs, or modify files.

The embedded server deliberately has no write, ingest, commit, branch, merge,
or review tools. Agents edit ordinary Markdown with their filesystem tools.
The desktop app owns Live versus Background mode, Agent Changes, checkpoints,
merge, and discard.

## Check a citation

For a `hybrid_search` citation such as `guide.md#L12-L15`, call `get_page`
with the relative path and both line numbers.

```json
{"path":"guide.md","start_line":12,"end_line":15}
```

Lines are 1-based and inclusive, counting YAML frontmatter and blank lines.
The result includes `excerpt`, `citation`, `startLine`, `endLine`, `totalLines`,
`fileSha256`, page metadata and provenance. The excerpt preserves the original
line endings. Each range can contain up to 200 lines and 32 KiB of Markdown.
Invalid, out-of-bounds or oversized requests return a tool error. Split long
passages into smaller ranges.

To check adjacent lines in the same revision, pass the previous
`fileSha256` as `expected_file_sha256` with the new range. If any byte of the
file has changed, the call returns an error. Search again before citing it.
Without a prior digest, check the returned passage against the search result.

For editing, first read the full page with only `{"path":"guide.md"}`.
This preserves the existing `body` response. Ranged reads omit `body` so an
excerpt cannot be mistaken for a complete document. The desktop still
reads the file locally to compute the digest and parse the metadata.

## Agent workflow

The authoritative workflow is distributed as the
[`cowiki-space` skill](../skills/cowiki-space/SKILL.md):

- search and read before making knowledge claims;
- preserve the Space's arbitrary OKF hierarchy and unknown frontmatter;
- edit Markdown directly and never edit the derived SQLite database;
- treat `.cowiki/sources/` as immutable raw evidence;
- re-read before writes in Live mode;
- leave Git and review operations to CoWiki in Background mode.

Codex and Claude Code receive the embedded MCP configuration automatically.
Agents without MCP access can still work directly in the selected folder and
use normal file search, following the same skill contract.

## Searching Chinese text

For a phrase of 2–64 consecutive Han characters, try `search_pages` first.
For example, `营业执照` matches `新商家必须提交营业执照` inside a section.
The local index also covers page titles and aliases. Exact phrases respect
punctuation and section boundaries. Mixed-script queries retain the existing
tokenizer.

For a Chinese question, `hybrid_search` can use adjacent character pairs
when no exact phrase matches. With the default local embedding model, a
vector-only candidate also needs two distinct characters from the query
when lexical search is enabled. This check does not apply to remote models
or to `use_lexical: false`. Check the cited lines before answering. A shared
word can identify the right topic even when the page lacks the requested fact.

## Manual development launch

The app normally supplies these arguments. For protocol testing, run the built
desktop executable over stdio:

```bash
web/src-tauri/target/debug/cowiki-desktop --mcp --space <local-space-slug>
```

The command above uses the Current Draft. To inspect an active Background
task, append `--change <agent-change-uuid>`. The desktop supplies this ID
automatically. The server resolves the worktree from local metadata.

For an installed app, the binary is
`CoWiki.app/Contents/MacOS/cowiki-desktop`. The executable resolves the Space
through CoWiki's local metadata directory. This interface is an implementation
detail for local Agent integration, not a general-purpose CLI.

## Check which terms appear in the evidence

When a question has a specific subject and fact to check, pass them separately
in `evidence_terms`. For example, to check whether a meeting room offers drinks,
send these arguments to `hybrid_search`.

```json
{"query":"会议室", "evidence_terms":["会议室","饮料"]}
```

Search still uses only `query`. The optional `evidenceCoverage` field examines
`evidence[].text` after filtering, ranking and token budgeting. It does not
search extra pages, count metadata or change which passages are returned.
For pages without a Markdown body, the index can return a description or title
as fallback text. `metadataOnlyEvidenceIndices` lists those zero-based indices.
Coverage skips them and preserves the original numbering for all other hits.
If a returned unit disappears or its indexed text changes before coverage
is checked, the tool returns an error. Run the query again for fresh evidence.
Omitting the argument keeps the original response shape.

| `evidenceCoverage.status` | What to do |
| --- | --- |
| `no_evidence` | No passage with a Markdown body was returned. Check the query, filters or budget. |
| `missing_terms` | Check `missingTerms`. Try synonyms or read the source before answering. |
| `split_across_passages` | All terms appear, but in separate passages. Verify the relationship between them. |
| `same_passage` | Read the passages in `jointEvidenceIndices` and check the claim in context. |

Each entry in `terms` lists the original trimmed term and its zero-based
`evidenceIndices`. Use the corresponding `evidence[i].citation` when citing
the text. A booking page and an unrelated café menu could give a split match.
Even “会议室不提供饮料” contains both terms while explicitly denying availability.
If the passages leave the fact unresolved, say what information is missing.

Supply 1–8 distinct, non-blank strings of up to 80 Unicode characters each.
Matching trims the terms, ignores ASCII case, respects ASCII identifier
boundaries and avoids matching part of a decimal number. Han phrases can
match inside unsegmented text. Internal whitespace is literal.

## Cloud MCP

A future remote MCP may expose authenticated shared-Space capabilities, but it
will be a different contract. It must not replace local file editing or make a
local Space depend on a backend.
