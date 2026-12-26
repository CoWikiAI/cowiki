# CoWiki 插件化存储与非 Git 远端架构设计

- **日期**：2026-12-21
- **基线**：`dev@b09d537`
- **状态**：Proposed（仅设计文档，尚未开始代码实施）
- **关联 ADR**：[ADR 0006：Pluggable storage and remote providers](../../adr/0006-pluggable-storage-and-remote-providers.md)

> 本文严格区分**当前已实现能力**与**规划中的目标架构**。本仓库（`cowiki`）仅负责客户端表面、本地引擎、客户端契约与同步流程；若 `CoWikiCloudProvider` 需要服务端 API 调整，须在 sibling 仓库 `cowiki-backend` 实现与测试。

---

## 1. 背景与目标

### 1.1 问题陈述

CoWiki 当前实现了良好的 **Local-First 内核**（本地目录 + Git + 可重建 SQLite 派生索引），但远端同步与协作层深度耦合在 **CoWiki Cloud 自研 API + Git CLI** 上。随着用户和团队希望以插件化方式接入 GitHub、GitLab、自建 Git，以及未来的**非 Git 存储**（对象存储 S3/R2/WebDAV、云数据库 PostgreSQL/Supabase、自定义 HTTP API、CRDT），现有架构缺乏稳定的抽象边界。

### 1.2 设计目标

1. **云端存储插件化**：通过统一的 Provider 接口支持 CoWiki Cloud、GitHub、GitLab、Generic Git，以及非 Git 远端存储（对象存储、云数据库、HTTP 文档 API）。
2. **远端去 Git 化不强制绑定 Git 语义**：公共领域模型不再暴露 `git_url`、`user/{uuid}`、`commit oid` 或强制 PR 流程。
3. **能力驱动（Capability-driven）**：不强求所有后端拥有相同的协作/审核能力；UI 和工作流根据 Provider 声明的能力动态启用或降级。
4. **保持本地优先与向后兼容**：桌面端继续在无账号、无网络、无外部数据库时完整可用；派生索引继续保持可重建（[ADR 0005](../../adr/0005-derived-indexes-are-rebuildable.md)）；兼容读取既有 `.cowiki/cloud.json`。
5. **渐进式演进**：先通过抽象与适配把现有 CoWiki Cloud 封装为首个 Provider，再接入第二个 Git 后端和第一个非 Git 后端验证抽象，避免大爆炸重写。

### 1.3 非目标（Non-goals）

- 本阶段不替换本地工作副本的目录结构与 Markdown/OKF 文件格式。
- 本阶段不强制移除本地 `git2`（Checkpoint、Diff、`agent_changes` worktree）；本地去 Git 化作为独立的可选后续阶段说明（见 §9）。
- 本阶段不设计跨多种远端后端的自动双向桥接/多主实时同步。
- 本阶段不设计插件的动态 `.so`/WASM 沙箱加载机制；首版采用编译期静态注册的 Rust trait registry（与 `EmbeddingProvider` 一致）。
- 本阶段不修改 `cowiki-backend` 服务端实现。

---

## 2. 现状诊断（已核对代码）

### 2.1 当前存储分层

| 层级 | 主要文件 | 存储介质 | 当前职责 |
| :--- | :--- | :--- | :--- |
| 本地内容与版本 | [`web/src-tauri/src/local_engine.rs`](../../../web/src-tauri/src/local_engine.rs)、[`web/src-tauri/src/local_engine/agent_changes.rs`](../../../web/src-tauri/src/local_engine/agent_changes.rs) | 本地目录 + `git2` | Page/Source 读写、Checkpoint、Diff、Agent worktree 隔离 |
| 本地元数据与派生索引 | [`web/src-tauri/src/local_engine.rs`](../../../web/src-tauri/src/local_engine.rs#L388-L413)、[`web/src-tauri/src/local_engine/comments.rs`](../../../web/src-tauri/src/local_engine/comments.rs#L44-L80)、[`crates/cowiki-knowledge/src/lib.rs`](../../../crates/cowiki-knowledge/src/lib.rs) | SQLite (`local.db`) | `spaces`、`cloud_links`、本地评论及快照、FTS5/向量/链接图索引 |
| 便携式远端绑定 | [`web/src-tauri/src/local_engine.rs`](../../../web/src-tauri/src/local_engine.rs#L60-L160) | `.cowiki/cloud.json`（加入 `.git/info/exclude`） | 仅保存 `server`、`spaceId`、`gitUrl`、`userRef` |
| 桌面端云同步 | [`web/src-tauri/src/cloud_sync.rs`](../../../web/src-tauri/src/cloud_sync.rs) | `git` CLI + `reqwest` | `ls-remote`/`fetch`/`rebase`/`push --force-with-lease` + 调 `/api/spaces` 与 `/pull-requests` |
| 前端数据访问 | [`web/src/api.ts`](../../../web/src/api.ts)、[`web/src/local-api.ts`](../../../web/src/local-api.ts)、[`web/src/cloud/client.ts`](../../../web/src/cloud/client.ts) | Tauri IPC + HTTP `fetch` | 三套并行契约，按 `isDesktopClient()` 或路由分流 |

### 2.2 既有可复用先例

- **可重建派生索引**（[ADR 0005](../../adr/0005-derived-indexes-are-rebuildable.md)）：FTS5、向量与图关系均从主存储派生，主存储替换无需维护跨库快照。
- **Trait 插件化范式**：[`crates/cowiki-knowledge/src/embeddings.rs`](../../../crates/cowiki-knowledge/src/embeddings.rs#L29-L40) 已使用 `pub trait EmbeddingProvider: Send + Sync` 实现“本地默认 + 可插拔远程 Provider”。

### 2.3 六大核心耦合点

| 编号 | 耦合点 | 代码证据 | 对插件化 / 非 Git 的影响 |
| :--- | :--- | :--- | :--- |
| C1 | 同步协议写死 Git CLI 与分支 | `cloud_sync.rs`：`REMOTE_NAME = "cowiki"`、硬编码 `user/{user_id}`、`rebase`、`--force-with-lease` | 无法接入非 Git 后端，也无法定制 GitHub/GitLab 策略 |
| C2 | 协作/Review 直连 CoWiki REST API | `cloud_sync.rs` 直接 POST `/api/spaces` 与 `/api/spaces/{id}/pull-requests` | 无法映射 GitHub PR、GitLab MR 或无 PR 的纯存储 |
| C3 | 绑定模型不可扩展且单远端 | `local_engine.rs`：`CloudLink` / `PortableCloudLink` 强制 UUID `space_id`、根 URL、`user/` 前缀、`git_url`；`cloud_links` 以 `local_space_id` 为主键 | 无 `provider` 与扩展配置字段，且一个 Space 无法绑定多个远端 |
| C4 | 认证与用户模型耦合 | `web/src/cloud/session.ts` 强制 `apiKey` + UUID `userId` + 无路径 `baseUrl`；`web/src/cloud/client.ts` 的 `CloudUser` 含 `githubId` | 无法适配自托管 GitLab 子路径、PAT、OAuth、自定义 Header 或数据库连接 |
| C5 | 前端契约分裂 | `api.ts`（`/api/workspaces/*` + `isDesktopClient()` 分支）、`local-api.ts`（Tauri IPC）、`cloud/client.ts`（`/api/spaces/*` 大而全接口） | 每新增一个驱动都需要改多处前端代码 |
| C6 | `LocalEngine` 职责过重 | `local_engine.rs`（7000+ 行）同时负责文件 I/O、`git2`、`local.db`、评论、Agent worktree、`cloud_link` | 难以单独替换存储或历史层 |

---

## 3. 目标分层架构

```mermaid
flowchart TB
    UI["Web / Tauri UI (能力驱动)"]
    IPC["统一应用端口 / Tauri IPC (remote_*)"]
    Local["LocalEngine (本地工作副本 + local.db)"]
    Idx["cowiki-knowledge (可重建 FTS5/向量/图索引)"]
    Sync["SyncCoordinator (通用三方同步状态机 + sync_state)"]
    Reg["RemoteProviderRegistry (按 provider id 路由)"]
    Cred["CredentialStore (OS Keychain / Secret Store)"]

    P_Cloud["CoWikiCloudProvider"]
    P_GH["GitHubProvider (Git + PR API)"]
    P_GL["GitLabProvider (Git + MR API)"]
    P_Git["GenericGitProvider (纯 Git)"]
    P_Obj["ObjectStoreProvider (S3 / R2 / WebDAV)"]
    P_Api["HttpApi / CloudDbProvider"]

    UI --> IPC
    IPC --> Local
    IPC --> Sync
    Local --> Idx
    Sync --> Local
    Sync --> Reg
    Reg --> Cred
    Reg --> P_Cloud
    Reg --> P_GH
    Reg --> P_GL
    Reg --> P_Git
    Reg --> P_Obj
    Reg --> P_Api
```

**核心设计原则：**

1. **契约下沉到文档/条目级（Entry / ChangeSet）**，而非仓库级（Repository）。Git 驱动可以在内部把一批 `Change` 打包为单个 commit；非 Git 驱动可以直接逐条写入或走数据库事务。
2. **能力正交拆分**：核心存储必填，审核（Review）与协作（Collaboration）为可选能力，通过 `StoreCapabilities` 显式声明。
3. **凭据与元数据分离**：任何 Token、API Key、连接串均不得写入 `.cowiki/remote.json` 或 SQLite 的普通配置列。

---

## 4. 核心抽象契约（Rust 侧草案）

建议新增模块 `web/src-tauri/src/remote/`（后续可视复用需要下沉至独立 crate）：

### 4.1 公共领域类型

```rust
/// 不透明版本标识：Git SHA、S3 ETag/VersionId、DB row version、API cursor 等。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Revision(pub String);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Page,
    Source,
    Asset,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocEntry {
    pub path: String,
    /// 内容 SHA-256 hex；当远端列表 API 不返回 SHA-256（如 S3 ETag、Git SHA-1、WebDAV）时为 `None`，
    /// 同步引擎通过 `revision` 变化触发按需下载并在本地计算哈希，避免全量拉取。
    pub content_hash: Option<String>,
    pub kind: EntryKind,
    pub revision: Revision,
    pub size_bytes: u64,
    pub updated_at: Option<i64>,
    pub updated_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntrySnapshot {
    pub cursor: Option<Revision>,
    pub is_delta: bool,
    pub entries: Vec<DocEntry>,
    /// 当 `is_delta == true` 时列出已删除路径。
    pub deleted_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteMeta {
    pub message: Option<String>,
    pub author_name: Option<String>,
    pub author_id: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeOp {
    Put {
        path: String,
        bytes: Vec<u8>,
        expected_rev: Option<Revision>,
        content_type: Option<String>,
    },
    Delete {
        path: String,
        expected_rev: Option<Revision>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreCapabilities {
    pub atomic_changeset: bool,
    pub delta_listing: bool,
    pub supports_branches: bool,
    pub supports_reviews: bool,
    pub supports_comments: bool,
    pub supports_members: bool,
    pub supports_public_sharing: bool,
    pub realtime_crdt: bool,
}
```

### 4.2 统一错误模型

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum StoreError {
    AuthRequired { message: String },
    PermissionDenied { message: String },
    NotFound { path: String },
    /// 乐观锁/CAS 冲突或远端 lease 被拒
    Conflict { paths: Vec<String>, message: String },
    RateLimited { retry_after_secs: Option<u64> },
    Network { message: String },
    InvalidConfig { message: String },
    Unsupported { capability: String },
    Internal { message: String },
}
```

### 4.3 三组正交 Trait

```rust
/// 核心必填：所有远端存储驱动都必须实现。
pub trait RemoteDocumentStore: Send + Sync {
    fn provider_id(&self) -> &'static str;
    fn capabilities(&self) -> StoreCapabilities;

    /// 校验连通性与认证有效性。
    fn probe(&self) -> Result<(), StoreError>;

    /// 获取全量清单或增量变更（`since` 不支持时回退到全量并设 `is_delta = false`）。
    fn list_entries(&self, since: Option<&Revision>) -> Result<EntrySnapshot, StoreError>;

    /// 读取指定条目字节；`rev` 为 None 时读取远端当前版本。
    fn get_content(&self, path: &str, rev: Option<&Revision>) -> Result<Vec<u8>, StoreError>;

    /// 条件写入（expected_rev 为 None 表示仅允许新建，冲突时返回 Conflict）。
    fn put_content(
        &self,
        path: &str,
        bytes: &[u8],
        expected_rev: Option<&Revision>,
        meta: &WriteMeta,
    ) -> Result<Revision, StoreError>;

    /// 条件删除。
    fn delete_entry(&self, path: &str, expected_rev: Option<&Revision>) -> Result<(), StoreError>;

    /// 批量原子提交（Git、DB 事务可覆盖为原生原子操作；对象存储等可逐条回退并报告部分失败）。
    fn apply_changeset(
        &self,
        changes: &[ChangeOp],
        meta: &WriteMeta,
    ) -> Result<Revision, StoreError> {
        let _ = (changes, meta);
        Err(StoreError::Unsupported {
            capability: "atomic_changeset".to_string(),
        })
    }

    /// 可选：暴露 Review 能力。
    fn as_review_provider(&self) -> Option<&dyn ReviewProvider> { None }

    /// 可选：暴露协作能力（成员/评论/邀请/通知）。
    fn as_collaboration_provider(&self) -> Option<&dyn CollaborationProvider> { None }
}

/// 可选能力：审核工作流（GitHub PR、GitLab MR、CoWiki Cloud Review）。
pub trait ReviewProvider: Send + Sync {
    fn list_reviews(&self) -> Result<Vec<ReviewSummary>, StoreError>;
    fn create_or_update_review(&self, input: CreateReviewInput) -> Result<ReviewSummary, StoreError>;
    fn get_review_diff(&self, review_id: &str) -> Result<ReviewDiff, StoreError>;
    fn approve_review(&self, review_id: &str) -> Result<ReviewSummary, StoreError>;
    fn merge_review(&self, review_id: &str, expected_head: &Revision) -> Result<ReviewSummary, StoreError>;
}

/// 可选能力：成员与评论协作。
pub trait CollaborationProvider: Send + Sync {
    fn list_members(&self) -> Result<Vec<RemoteMember>, StoreError>;
    fn list_comments(&self, path: &str) -> Result<Vec<RemoteComment>, StoreError>;
    fn create_comment(&self, input: CreateCommentInput) -> Result<RemoteComment, StoreError>;
}

/// 远端绑定配置（对应 `.cowiki/remote.json` 与 `space_remotes`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBinding {
    pub provider: String,
    pub remote_id: String,
    pub endpoint: Option<String>,
    pub display_name: Option<String>,
    pub config: serde_json::Value,
}

/// 驱动工厂与注册表：将绑定配置与凭据实例化为具体的 `RemoteDocumentStore`。
pub trait RemoteProviderFactory: Send + Sync {
    fn provider_id(&self) -> &'static str;
    fn capabilities(&self) -> StoreCapabilities;
    fn validate_config(&self, binding: &RemoteBinding) -> Result<(), StoreError>;
    fn create(
        &self,
        binding: &RemoteBinding,
        credential: Option<RemoteCredential>,
    ) -> Result<Box<dyn RemoteDocumentStore>, StoreError>;
}
```

> 关键点：Git 驱动还可以额外实现内部快路径（如 `GitTransport`），在本地与远端都是 Git 时继续复用 `git fetch` / `rebase` 的性能与三方合并优势，但对外仍通过统一的 `SyncCoordinator` 暴露状态与结果。

---

## 5. 绑定元数据、凭据与同步状态 Schema

### 5.1 便携式绑定文件 `.cowiki/remote.json`

替代现有仅支持 CoWiki Cloud 的 `.cowiki/cloud.json`（保留 `.git/info/exclude` 忽略规则，避免密钥或个人远端信息误提交）：

```json
{
  "schemaVersion": 1,
  "provider": "github",
  "remoteId": "acme/team-wiki",
  "endpoint": "https://api.github.com",
  "displayName": "Acme Team Wiki",
  "config": {
    "defaultBranch": "main",
    "basePath": "",
    "draftBranchPrefix": "cowiki/"
  }
}
```

**向后兼容规则**：
- 读取顺序：优先 `.cowiki/remote.json`；若不存在且存在旧 `.cowiki/cloud.json`，则在内存中将其透明映射为 `provider: "cowiki-cloud"` 的绑定对象（**不静默重写用户旧文件**，直到用户主动重新绑定或迁移）。
- 校验规则按 `provider` 各自执行：不再在通用层强制校验 `UUID space_id`、无路径 `origin`、`user/` 前缀或 `git_url`。

### 5.2 SQLite `local.db` 新增表

```sql
-- 允许一个 Space 未来绑定多个远端（default 标记当前主同步远端）
CREATE TABLE IF NOT EXISTS space_remotes (
    id TEXT PRIMARY KEY,
    local_space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    endpoint TEXT,
    display_name TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    is_default INTEGER NOT NULL DEFAULT 0,
    last_cursor TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (local_space_id, provider, remote_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS space_remotes_default_idx
    ON space_remotes(local_space_id)
    WHERE is_default = 1;

-- 与 Git 无关的通用三方同步状态表
CREATE TABLE IF NOT EXISTS sync_state (
    remote_row_id TEXT NOT NULL REFERENCES space_remotes(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    base_hash TEXT,
    base_remote_rev TEXT,
    local_hash TEXT,
    remote_hash TEXT,
    remote_rev TEXT,
    status TEXT NOT NULL, -- synced | localModified | remoteModified | conflicted | deletedLocal | deletedRemote
    last_synced_at TEXT,
    PRIMARY KEY (remote_row_id, path)
);
```

迁移策略：启动时若存在旧 `cloud_links` 记录且 `space_remotes` 无对应条目，自动生成 `provider = 'cowiki-cloud'` 的只读映射记录（保留原表直至迁移阶段完成）。

### 5.3 凭据隔离 `CredentialStore`

```rust
pub trait CredentialStore: Send + Sync {
    fn get(&self, remote_row_id: &str) -> Result<Option<RemoteCredential>, StoreError>;
    fn set(&self, remote_row_id: &str, cred: &RemoteCredential) -> Result<(), StoreError>;
    fn delete(&self, remote_row_id: &str) -> Result<(), StoreError>;
}

pub enum RemoteCredential {
    BearerToken { token: String },
    Basic { username: String, password: String },
    CustomHeaders { headers: Vec<(String, String)> },
    /// 例如 Git SSH / 外部 credential helper
    ExternalHelper { kind: String },
}
```

- 桌面端默认实现对接操作系统 Keychain（macOS Keychain / Windows Credential Manager / Linux Secret Service）；注意当前 `web/src-tauri/Cargo.toml` 尚未引入 Keychain 依赖，Phase 2 需引入经审计的平台凭据库，并为 CI / 单元测试提供内存 `InMemoryCredentialStore`。
- 日志与错误消息必须脱敏，禁止输出任何 Token 或 Authorization Header。

---

## 6. 通用同步状态机（支持非 Git）

### 6.1 同步路径边界

同步器使用与 `LocalEngine` 一致的路径过滤器：
- **纳入同步**：Space 内的知识内容（Markdown Pages、Sources、附件资源以及可共享的 Space 配置）。
- **强制排除**：`.git/`、`.cowiki/cloud.json`、`.cowiki/remote.json`、`.cowiki/trash/`、`.cowiki/conflicts/`、临时文件及所有未通过 `safe_repo_path` 校验的路径。

### 6.2 三方状态判定矩阵

对于非 Git 后端（以及不走 Git 快路径的适配器），`SyncCoordinator` 基于 `sync_state` 执行标准三方比对。**远端是否变化优先通过 `remote_rev != base_remote_rev` 判定**（仅当远端版本变化时才按需下载并计算 `remote_hash`）：

| 本地状态（对比 `base_hash`） | 远端状态（对比 `base_remote_rev`） | 动作 |
| :--- | :--- | :--- |
| 未变 | 未变 | 跳过（`synced`） |
| 新增（无 `base`） | 不存在 | 上传新建：`put_content(expected_rev = None)` |
| 不存在（无 `base`） | 新增 | 下载新建：原子写入本地并记录 `base_*` |
| 新增（无 `base`） | 新增 | 下载对比：`local_hash == remote_hash` 则收敛为 `synced`；否则标记 `conflicted` |
| 已变 | 未变 | 上传更新：`put_content(expected_rev = base_remote_rev)`，成功后更新 `base_*` |
| 未变 | 已变 | 下载覆盖：原子写入本地临时文件并 `rename`，更新 `base_*` |
| 已变 | 已变 | 下载对比：`local_hash == remote_hash` 则收敛；否则标记 `conflicted`，将远端副本暂存到 `.cowiki/conflicts/` 供 UI 展示 Diff（复用 `similar`） |
| 本地删除 | 未变 | `delete_entry(expected_rev = base_remote_rev)`，成功后清理 `sync_state` 行 |
| 未变 | 远端删除 | 删除本地前先备份到 `.cowiki/trash/` 或提示确认，避免静默丢数据 |
| 本地删除 | 已变（或本地已变 + 远端删除） | 删改冲突：标记 `conflicted`，交由用户选择“保留本地”或“接受删除/远端版本” |
| 本地删除 | 远端删除 | 双方已收敛，清理 `sync_state` 行 |

**安全与一致性约束**：
- **路径校验**：所有远端返回的 `path` 必须通过现有的 `safe_repo_path` 等价校验，拒绝 `..`、绝对路径与符号链接逃逸。
- **原子写入**：下载覆盖本地文件时先写同目录临时文件再原子替换，防止半写损坏。
- **派生索引联动**：同步写入或删除本地工作副本文件后，必须触发 `cowiki-knowledge` SQLite 索引的增量更新或 stale 标记，保证搜索与链接图与最新文件内容一致（[ADR 0005](../../adr/0005-derived-indexes-are-rebuildable.md)）。
- **部分失败处理**：非原子后端（如 S3）批量写入中途失败时，已成功的条目更新 `sync_state`，失败条目保留原状态并返回可重试摘要，避免全量状态错乱。
- **并发互斥**：同步写本地工作副本时复用 `LocalEngine::mutation_lock`，避免与用户保存或 Agent 合并产生竞态。

---

## 7. 不同后端的能力矩阵

| 后端驱动 | `Revision` 语义 | 原子批量提交 | Review / PR | 协作（评论/成员） | 冲突策略 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `cowiki-cloud` | Commit SHA | 原生（Git） | 原生 CoWiki Review | 原生支持 | Git rebase + lease |
| `github` | Commit SHA | 原生（Git / Git Trees API） | 原生 GitHub PR | 可选映射 Issue/PR 评论 | Git merge/rebase |
| `gitlab` | Commit SHA | 原生（Git / Commits API） | 原生 GitLab MR | 可选映射 MR 讨论 | Git merge/rebase |
| `generic-git` | Commit SHA | 原生（Git） | 不支持 | 不支持 | Git rebase |
| `s3` / `r2` / `webdav` | Object `ETag` / `VersionId` | 不原生（逐条 + optional manifest） | 不支持 | 不支持 | `If-Match` CAS |
| `http-api` / 云 DB | 行 `version` / `seq` | 取决于 API / SQL 事务 | 取决于服务端 | 取决于服务端 | 409 Conflict / CAS |
| 未来 `crdt` | State Vector / Clock | 增量 op | 可选 | 可选 | 自动无冲突合并 |

---

## 8. 前端与 Tauri IPC 契约收敛

### 8.1 Tauri IPC 命令演进

将现有的 CoWiki Cloud 专用命令（`cloud_link_space`、`cloud_get_status`、`cloud_sync_if_clean`、`cloud_submit`、`cloud_rebase_continue`、`cloud_rebase_abort`）逐步抽象为通用命令：

- `remote_list_providers()` → 返回已注册驱动及其 `StoreCapabilities` 与配置 Schema。
- `remote_link(space_slug, provider, remote_id, endpoint, config, credential)`
- `remote_status(space_slug, remote_row_id?)`
- `remote_sync(space_slug, remote_row_id?)`
- `remote_submit(space_slug, remote_row_id?, message, review_input?)`
- `remote_resolve_conflict(space_slug, path, resolution)`

旧 `cloud_*` 命令在过渡期内作为薄封装转发到 `cowiki-cloud` Provider，避免一次性破坏前端与测试。

### 8.2 前端数据层收敛

逐步合并 [`web/src/api.ts`](../../../web/src/api.ts)（旧 `/api/workspaces/*` + `isDesktopClient()` 分支）与 [`web/src/cloud/client.ts`](../../../web/src/cloud/client.ts)（`/api/spaces/*`）：

- 定义 UI 侧能力感知类型 `RemoteCapabilities` 与通用 `RemoteSpaceBinding`。
- 页面组件只查询能力标记（如 `capabilities.supportsReviews`、`capabilities.supportsComments`），不再直接假设存在 `CloudRole`、`githubId` 或 `pullRequest`。

---

## 9. 可选后续阶段：本地引擎去 Git 化

若未来还需要让**本地存储**也不依赖 Git，可在远端抽象稳定后，从 [`local_engine.rs`](../../../web/src-tauri/src/local_engine.rs) 拆出三个内部 trait：

1. **`LocalContentStore`**：Page/Source/Asset 的读写、枚举与原子替换（纯文件系统即可实现）。
2. **`LocalHistoryStore`**：Checkpoint、Diff、Provenance（默认 `GitHistoryStore`，可替换为空实现或 SQLite 快照表）。
3. **`AgentSandbox`**：隔离 Agent 改动（默认 `GitWorktreeSandbox`，无 Git 环境可回退为临时目录复制/CoW）。

派生索引（`cowiki-knowledge`）只消费 `(path, content, content_hash)`，无需改动。

---

## 10. 分阶段实施路线与验收标准

| 阶段 | 目标 | 主要改动 | 验收标准（Exit Criteria） |
| :--- | :--- | :--- | :--- |
| **Phase 1：抽象边界** | 行为不变，将现有 CoWiki Cloud 封装为首个 Provider | 新增 `web/src-tauri/src/remote/`（traits + registry + `CoWikiCloudProvider`）；保留 `cloud_*` 兼容层 | 既有全部 `cloud_sync` 与前端 cloud 测试通过；无用户可见行为回退 |
| **Phase 2：泛化绑定与凭据** | 摆脱 UUID / `user/` / 根 URL / `git_url` 限制 | 新增 `space_remotes`、`sync_state` 表与 `.cowiki/remote.json` 解析；接入 `CredentialStore`；保留 `.cowiki/cloud.json` 只读兼容 | 可无损读取旧 `.cowiki/cloud.json`；配置与日志中不出现明文凭据 |
| **Phase 3：第二个 Git 后端** | 验证抽象是否真正通用 | 实现 `GenericGitProvider` 与 `GitHubProvider`（Git + PR API），并编写 Provider 通用契约测试套件（Conformance Suite） | `CoWikiCloud`、`GenericGit`、`GitHub` 全部通过同一套契约测试；UI 按能力隐藏/展示 PR 入口 |
| **Phase 4：首个非 Git 后端** | 验证去 Git 化同步状态机 | 接入 `ObjectStoreProvider`（如 S3/WebDAV）或 `HttpApiProvider`；打通通用三方冲突检测与 UI 解决流程 | 在无远端 Git 仓库的条件下完成新建/修改/删除/冲突检测/离线恢复；部分失败可安全重试 |

### 测试策略

1. **Provider 契约测试（Conformance Tests）**：使用内存 Mock / 临时目录实现一套参数化测试，覆盖 `probe`、`list_entries`（全量与增量）、`get/put/delete`、`CAS Conflict`、`apply_changeset`、`path traversal` 拒绝。
2. **故障注入测试**：模拟网络超时、401/403、409 冲突、429 限流、批量提交中途失败、远端路径含 `../`。
3. **兼容回归测试**：使用现有 `.cowiki/cloud.json` 与 `cloud_links` 夹具验证自动识别与零数据丢失。

---

## 11. 开放问题与权衡

1. **GitHub/GitLab 同步走本地 `git` CLI 还是纯 REST API？**
   - 桌面端倾向走 `git` CLI（批量传输、增量与大文件性能最好），Review/评论走 REST API；浏览器端或无 Git 环境可补充纯 API 模式。
2. **非 Git 远端是否需要内置的本地快照回收策略？**
   - 当远端删除文件时，本地暂存 `.cowiki/trash/` 需要明确保留期限或上限，避免磁盘无限增长。
3. **多远端同时同步的优先级与冲突语义**
   - `space_remotes` Schema 预留了多远端能力，但首版 UI 建议一次只允许激活一个 `is_default = 1` 的主远端，降低用户心智负担。
4. **`cowiki-backend` 契约演进**
   - 若未来希望 `CoWikiCloudProvider` 也提供轻量增量 `list_entries(since)`（不拉全仓库），需先在 `cowiki-backend` 设计并实现对应 API 契约。
