# CoWiki

A local-first, Git-backed knowledge workspace where humans and AI agents co-maintain a portable [Open Knowledge Format (OKF) v0.1](docs/okf-v0.1.md) wiki, with local review workflows and optional CoWiki Cloud collaboration.

## Language

**Space**:
A Git-backed folder of Markdown files using OKF v0.1 structure. A local Space works completely offline on desktop with no account or backend; it can optionally be linked to a shared **Cloud Space** for team publishing, permissions, and browser review.
_Avoid_: workspace (legacy v1 API term)

**Source**:
Raw reference material (URL, file, document, or note) stored under `.cowiki/sources/` as an OKF `type: Source` concept, before or alongside compilation into wiki pages.
_Avoid_: resource, input, data

**Page** (Concept):
A Markdown document with YAML frontmatter (at minimum a non-empty `type`) anywhere in the Space's arbitrary directory hierarchy. Identified by its stable bundle-relative path (Concept ID = path without `.md`), interlinked via Markdown links or `[[wikilinks]]`.
_Avoid_: article, entry, document (too generic)

**Current Draft**:
The user's live working tree in a local Space. Edits made by the user or a Live Agent session appear here immediately and can be inspected in **Reviews** or saved as a **Checkpoint**.
_Avoid_: user branch (`user/{id}` was the retired v1 hosted model)

**Agent Change**:
An isolated Git worktree created for a Background Agent session so an Agent can edit multiple pages safely without colliding with the user's Current Draft. Humans inspect the diff in **Reviews** and either merge or discard the change as a unit.
_Avoid_: background branch, worktree (Git internals in user-facing UI)

**Review**:
Inspecting a diff before accepting it — either locally (Current Draft changes or an isolated Agent Change) or on CoWiki Cloud (a pull request submitted to a shared Cloud Space).
_Avoid_: merge, PR (use Review in user-facing local UI; Cloud API models pull requests internally)

**Checkpoint**:
A named local Git snapshot saved in **History** (manually or via auto-checkpoint) so the user can trace or recover earlier states of a local Space.

**Cloud Space**:
A shared Space hosted by the sibling `cowiki-backend` service (accessed in the browser under `/cloud` or synced from desktop). Supports roles (`owner`, `manager`, `editor`, `viewer`), invitations, pull-request reviews, comments, and notifications.

## Relationships

- A **Space** is a local Git folder; its derived SQLite search/backlink index is always rebuildable from Markdown and Git.
- A **Source** lives in `.cowiki/sources/` and can inform one or more **Pages**.
- Agents read local Spaces via the embedded read-only MCP (`docs/mcp.md`) and edit Markdown files directly in either the **Current Draft** (Live mode) or an **Agent Change** (Background mode).
- A **Review** lets humans keep/merge or discard changes before they land on the Space's history or a shared **Cloud Space**.

## Authoritative references

- [docs/okf-v0.1.md](docs/okf-v0.1.md) — OKF v0.1 conformance and bundle structure
- [docs/syntax.md](docs/syntax.md) — Markdown, task, and flashcard syntax
- [docs/mcp.md](docs/mcp.md) — embedded local MCP server contract
- [docs/builtin-plugins.md](docs/builtin-plugins.md) — trusted built-in plugins
- [AGENTS.md](AGENTS.md) — client vs. `cowiki-backend` repository boundary
