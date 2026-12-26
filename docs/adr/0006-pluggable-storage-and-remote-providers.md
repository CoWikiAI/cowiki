# Pluggable storage and remote provider architecture

## Status

Proposed.

## Context

CoWiki currently treats Git as both the local canonical store ([ADR 0001](0001-git-as-storage-backend.md)) and the remote sync transport. Derived search, vector, and link-graph indexes live in SQLite and remain rebuildable from source files ([ADR 0005](0005-derived-indexes-are-rebuildable.md)).

That design works well for local-first MVP usage and CoWiki Cloud, but today the remote and collaboration layers hard-code CoWiki Cloud and Git assumptions across Rust and TypeScript:

- `CloudLink` / `PortableCloudLink` and `cloud_links` require a UUID `space_id`, a root HTTP(S) `server` origin, a `user/{uuid}` ref, and a `git_url`.
- `web/src-tauri/src/cloud_sync.rs` hard-codes remote name `cowiki`, shells out to `git` CLI (`ls-remote`, `fetch`, `rebase`, `push --force-with-lease`), and calls CoWiki Cloud `/api/spaces` and `/pull-requests` endpoints directly.
- `web/src/cloud/session.ts` and `web/src/cloud/client.ts` mix transport auth (`apiKey` + UUID `userId` + `githubId`) with content reads, review, comments, members, invitations, and notifications in a single client interface.
- `web/src/api.ts`, `web/src/local-api.ts`, and `web/src/cloud/client.ts` maintain three overlapping data contracts.

Users and teams need to connect CoWiki Spaces to different cloud storage backends—such as GitHub, GitLab, generic Git hosts, object storage (S3/R2/WebDAV), cloud databases, or custom HTTP APIs—without rewriting the local knowledge engine or leaking backend-specific semantics into UI flows.

## Decision

1. **Preserve local-first and rebuildable derived indexes.** Local Markdown/Source files remain usable offline without an account or external database, and SQLite derived indexes continue to follow [ADR 0005](0005-derived-indexes-are-rebuildable.md).
2. **Adopt a capability-based, document-level remote contract.** Separate remote integration into orthogonal interfaces modeled after the existing `EmbeddingProvider` pattern (`crates/cowiki-knowledge/src/embeddings.rs`):
   - `RemoteDocumentStore` (required): opaque `Revision` tokens, snapshot/delta listing (with optional `content_hash` so backends like S3/WebDAV do not need to download unchanged objects just to hash them), content read/write/delete with optimistic concurrency (CAS), and optional batch `apply_changeset`.
   - `ReviewProvider` (optional capability): create, list, diff, approve, and merge review requests (GitHub PR, GitLab MR, CoWiki Cloud review).
   - `CollaborationProvider` (optional capability): members, permissions, invitations, comments, and notifications.
3. **Generalize remote binding and isolate credentials.** Replace the CoWiki-only binding shape with a provider-tagged schema (`.cowiki/remote.json` and `space_remotes`) plus a backend-agnostic `sync_state` table in `local.db`. Store secrets outside repository metadata via a `CredentialStore`. Keep backward-compatible read support for legacy `.cowiki/cloud.json` and `cloud_links`.
4. **Gate UI and workflows by declared capabilities.** Expose `StoreCapabilities` so review workflows, branching, comments, and conflict handling adapt cleanly across Git and non-Git backends.
5. **Keep repository boundaries explicit.** Client traits, provider adapters, sync flows, and UI contracts belong in `cowiki`; hosted service changes for `CoWikiCloudProvider` belong in `cowiki-backend`.

## Alternatives Considered

- **Git-only plugin interface** (abstracting only Git URLs and PR/MR APIs): Simpler for GitHub/GitLab, but permanently locks remote storage to Git transports and prevents S3/WebDAV, cloud database, or HTTP document API backends without a second breaking redesign.
- **Replacing local `git2` immediately**: Too high risk and unnecessary to unlock pluggable cloud storage. Local history and Agent worktree isolation can be decoupled in an optional later phase behind `LocalContentStore` / `LocalHistoryStore` / `AgentSandbox`.
- **Lowest-common-denominator remote API** (dropping reviews/comments for all providers): Degrades existing CoWiki Cloud and GitHub/GitLab collaboration workflows. Capability-gated optional traits avoid this trade-off.

## Consequences

- **Positive:** CoWiki Cloud, GitHub, GitLab, generic Git, and non-Git backends (S3/WebDAV/DB/HTTP API) can share one sync contract and conformance test suite.
- **Positive:** Non-Git storage is supported cleanly at the remote boundary without forcing a risky rewrite of local `git2` checkpoints or Agent worktrees upfront.
- **Positive:** Local engine decoupling (`LocalContentStore`, `LocalHistoryStore`, `AgentSandbox`) becomes an optional, self-contained follow-up phase rather than a blocker.
- **Trade-off:** Introducing a generic `sync_state` table and capability flags adds a small abstraction layer and migration path for legacy `.cowiki/cloud.json` files.
- **Trade-off:** Backends without native atomic commits or PRs (such as S3/WebDAV) expose simpler workflows (direct sync with ETag CAS) instead of full review/branch semantics.

## Related

- [Pluggable storage architecture design](../superpowers/specs/2026-12-21-pluggable-storage-architecture-design.md)
- [ADR 0001: Git as the storage backend for versioned knowledge](0001-git-as-storage-backend.md)
- [ADR 0005: Derived indexes are rebuildable from Git](0005-derived-indexes-are-rebuildable.md)
