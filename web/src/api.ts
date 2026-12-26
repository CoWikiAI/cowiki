import { authHeaders } from './auth';
import { apiBase, isDesktopClient } from './runtime';
import * as localApi from './local-api';
import type { DocumentProvenance } from './lib/page-lineage';

const BASE = apiBase();

function h(extra: Record<string, string> = {}): Record<string, string> {
  return { ...authHeaders(), ...extra };
}

function requireDesktop(feature: string): void {
  if (!isDesktopClient()) {
    throw new Error(`${feature} is available only in the CoWiki desktop app. Use /cloud for CoWiki Cloud.`);
  }
}

// ── Types ──

export interface PageMeta {
  /** Stable Concept ID: the bundle-relative Markdown path without `.md`. */
  slug: string;
  /** Stable bundle-relative path, including `.md` for a page. */
  path: string;
  title: string;
  summary: string;
  branch: string;
  kind: 'page' | 'folder';
  children: PageMeta[];
}

export interface PageFull extends PageMeta {
  body: string;
  /** Last editor of the page (git history), for the byline. */
  edited_by?: string | null;
  /** Unix timestamp (seconds) of that last edit. */
  edited_at?: number | null;
  provenance?: DocumentProvenance | null;
}

export interface Submission {
  id: string;
  user_id: string;
  status: string;
  summary: string;
  paths: string[];
  source_branch: string;
  created_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  author_name: string | null;
  reviewer_name: string | null;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  old_line: number | null;
  new_line: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  old_content: string | null;
  new_content: string | null;
  is_binary?: boolean;
  old_binary_hash?: string | null;
  new_binary_hash?: string | null;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

export type AgentChangeStatus = 'open' | 'needsResolution' | 'merged' | 'discarded';

export interface AgentChange {
  id: string;
  title: string;
  status: AgentChangeStatus;
  createdAt: number;
  worktreePath: string;
  diffs: FileDiff[];
}

export interface ReviewComment {
  id: string;
  submission_id: string;
  user_id: string;
  file_path: string;
  line_number: number | null;
  body: string;
  parent_id: string | null;
  resolved: boolean;
  created_at: string;
  updated_at: string;
}

export interface KeywordHit {
  slug: string;
  /** Relative Markdown path; present for local Spaces. */
  path?: string;
  title: string;
  snippet: string;
  title_match: boolean;
}

export interface SemanticHit {
  slug: string;
  title: string;
  summary: string;
  similarity: number;
  /** "draft" (your branch) or "main" */
  source: string;
}

export interface SearchResponse {
  keyword: KeywordHit[];
  semantic: SemanticHit[];
}

export interface BrokenLink {
  source_path: string;
  source_title: string;
  target: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  role: string;
  visibility: string;
  /** Present only for local desktop Spaces. Never returned by the cloud API. */
  localPath?: string;
  /** Optional emoji avatar for local Spaces. */
  icon?: string | null;
}

export interface Checkpoint {
  id: string;
  name: string;
  /** Unix timestamp in seconds. */
  createdAt: number;
}

export interface SpaceHistory {
  currentDraft: {
    changedFiles: number;
  };
  checkpoints: Checkpoint[];
}

export interface MemberInfo {
  id: string;
  name: string;
  email: string | null;
  role: string;
  last_active_at: string | null;
  joined_via: string;
}

export interface SourceItem {
  filename: string;
  /** Human-readable OKF title. filename remains the stable storage identity. */
  title?: string;
}

export interface SourceContent {
  filename: string;
  /** Human-readable OKF title. */
  title?: string;
  content: string;
}

export interface IngestFileOutcome {
  sourcePath: string;
  source: SourceItem | null;
  error: string | null;
}

// ── Local Spaces (Desktop) ──

export async function listWorkspaces(): Promise<Workspace[]> {
  requireDesktop('Local Spaces');
  return localApi.listSpaces();
}

export async function createWorkspace(
  name: string,
  slug: string,
  _visibility = 'private',
  localPath?: string,
  createDirectory = false,
  icon?: string | null,
): Promise<Workspace> {
  void _visibility;
  requireDesktop('Creating local Spaces');
  if (!localPath) throw new Error('Choose a local folder before creating a Space.');
  return localApi.addSpace(name, slug, localPath, createDirectory, icon);
}

export async function renameWorkspace(slug: string, name: string, icon?: string | null): Promise<Workspace> {
  requireDesktop('Renaming local Spaces');
  return localApi.renameSpace(slug, name, icon);
}

export async function deleteWorkspace(workspaceSlug: string) {
  requireDesktop('Removing local Spaces');
  return localApi.removeSpace(workspaceSlug);
}

// ── Pages ──

export async function listPages(_branch = 'main', workspaceSlug: string, _dir = 'all'): Promise<PageMeta[]> {
  void _branch;
  void _dir;
  requireDesktop('Local pages');
  return localApi.listPages(workspaceSlug);
}

export async function getPage(conceptId: string, _branch = 'main', workspaceSlug: string, _dir = 'wiki'): Promise<PageFull> {
  void _branch;
  void _dir;
  requireDesktop('Local pages');
  return localApi.getPage(workspaceSlug, conceptId);
}

export async function writePage(
  conceptId: string,
  body: string,
  _branch: string,
  workspaceSlug: string,
  _dir = 'wiki',
  expectedBody?: string,
  createOnly = false,
): Promise<void> {
  void _branch;
  void _dir;
  requireDesktop('Writing local pages');
  return localApi.writePage(workspaceSlug, conceptId, body, expectedBody, createOnly);
}

export async function createFolder(name: string, _branch: string, parent: string | undefined, workspaceSlug: string) {
  void _branch;
  requireDesktop('Creating local folders');
  return localApi.createFolder(workspaceSlug, name, parent);
}

/**
 * Rename/move a file or folder using stable bundle-relative paths. On desktop
 * it resolves to the number of pages whose links were updated.
 */
export async function renamePath(workspaceSlug: string, _branch: string, from: string, to: string, title?: string): Promise<number | void> {
  void _branch;
  requireDesktop('Renaming local paths');
  return localApi.renamePath(workspaceSlug, from, to, title);
}

/** Delete a file or folder using its stable bundle-relative path. */
export async function deletePath(workspaceSlug: string, _branch: string, path: string): Promise<void> {
  void _branch;
  requireDesktop('Deleting local paths');
  return localApi.deletePath(workspaceSlug, path);
}

/** Copy a file or folder beside the original. Resolves to the new bundle-relative path. */
export async function duplicatePath(workspaceSlug: string, path: string): Promise<string> {
  requireDesktop('Copying local paths');
  return localApi.duplicatePath(workspaceSlug, path);
}

// ── Ingest & Sources ──

export async function ingest(sourceType: string, content: string, _branch: string, filename: string | undefined, workspaceSlug: string) {
  void _branch;
  requireDesktop('Local source ingestion');
  return localApi.ingest(workspaceSlug, sourceType, content, filename);
}

export async function listSources(workspaceSlug: string, _branch = 'main'): Promise<SourceItem[]> {
  void _branch;
  requireDesktop('Local sources');
  return localApi.listSources(workspaceSlug);
}

export async function getSource(workspaceSlug: string, filename: string, _branch = 'main'): Promise<SourceContent> {
  void _branch;
  requireDesktop('Local sources');
  return localApi.getSource(workspaceSlug, filename);
}

// ── Local Review, History & Agent Changes ──

export async function submit(_branch: string, paths: string[], _skipReview: boolean, workspaceSlug: string) {
  void _branch;
  void _skipReview;
  requireDesktop('Local submit');
  return localApi.submit(workspaceSlug, paths);
}

export async function listReviews(workspaceSlug: string): Promise<Submission[]> {
  requireDesktop('Local Reviews');
  const changes = await localApi.listAgentChanges(workspaceSlug);
  return changes.map((change) => ({
    id: change.id,
    user_id: 'local-agent',
    status: change.status === 'merged' ? 'merged' : change.status === 'discarded' ? 'rejected' : 'pending',
    summary: change.title,
    paths: change.diffs.map((diff) => diff.path),
    source_branch: `agent/${change.id}`,
    created_at: new Date(change.createdAt * 1000).toISOString(),
    reviewed_by: null,
    reviewed_at: null,
    author_name: change.title,
    reviewer_name: null,
  }));
}

/** Uncommitted Markdown/Git changes shown by the local Review inbox. */
export async function getLocalWorkingDiff(workspaceSlug: string): Promise<FileDiff[]> {
  if (!isDesktopClient()) return [];
  return localApi.workingDiff(workspaceSlug);
}

/** Commit exactly the local snapshot the user reviewed; fail if files moved meanwhile. */
export async function keepLocalWorkingDiff(workspaceSlug: string, expected: FileDiff[]): Promise<void> {
  requireDesktop('Local Review');
  await localApi.keepWorkingDiff(workspaceSlug, expected);
}

export async function getSpaceHistory(workspaceSlug: string): Promise<SpaceHistory> {
  requireDesktop('History');
  return localApi.history(workspaceSlug);
}

export async function createLocalCheckpoint(workspaceSlug: string, name?: string): Promise<Checkpoint> {
  requireDesktop('Checkpoints');
  return localApi.createCheckpoint(workspaceSlug, name);
}

export async function createLocalAgentChange(
  workspaceSlug: string,
  title: string,
  agentName = title,
): Promise<AgentChange> {
  requireDesktop('Local Agent Changes');
  return localApi.createAgentChange(workspaceSlug, title, agentName);
}

export async function listLocalAgentChanges(workspaceSlug: string): Promise<AgentChange[]> {
  if (!isDesktopClient()) return [];
  return localApi.listAgentChanges(workspaceSlug);
}

export async function mergeLocalAgentChange(
  workspaceSlug: string,
  changeId: string,
): Promise<AgentChange> {
  requireDesktop('Local Agent Changes');
  return localApi.mergeAgentChange(workspaceSlug, changeId);
}

export async function discardLocalAgentChange(
  workspaceSlug: string,
  changeId: string,
): Promise<AgentChange> {
  requireDesktop('Local Agent Changes');
  return localApi.discardAgentChange(workspaceSlug, changeId);
}

// ── Search & Diagnostics ──

/** Workspace-scoped search: keyword (full-text over your view) and/or semantic. */
export async function searchWorkspace(
  workspaceSlug: string,
  q: string,
  _mode: 'all' | 'keyword' | 'semantic' = 'all',
  limit = 12,
): Promise<SearchResponse> {
  void _mode;
  requireDesktop('Local search');
  return localApi.search(workspaceSlug, q, limit);
}

export async function listBrokenLinks(workspaceSlug: string): Promise<BrokenLink[]> {
  if (!isDesktopClient()) return [];
  return localApi.listBrokenLinks(workspaceSlug);
}

// ── Cloud Account API Keys ──

export interface ApiKeyInfo {
  id: string;
  name: string;
  key_prefix: string;   // masked: "cw_****xxxx"
  last_used_at: string | null;
  created_at: string;
}

export interface ApiKeyCreated {
  id: string;
  name: string;
  key_prefix: string;
  raw_key: string;       // ONLY returned on creation — store now!
  created_at: string;
}

export async function listApiKeys(): Promise<ApiKeyInfo[]> {
  const res = await fetch(`${BASE}/keys`, { headers: h() });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function createApiKey(name: string): Promise<ApiKeyCreated> {
  const res = await fetch(`${BASE}/keys`, {
    method: 'POST',
    headers: h({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function revokeApiKey(id: string): Promise<void> {
  const res = await fetch(`${BASE}/keys/${id}`, {
    method: 'DELETE',
    headers: h(),
  });
  if (!res.ok) throw new Error(await res.text());
}

// ── Document Comments Types (backed by local-api.ts or cloud/client.ts) ──

export interface PageComment {
  id: string;
  workspace_slug: string;
  page_slug: string;
  user_id: string;
  content_hash: string | null;
  start_line: number | null;
  end_line: number | null;
  body: string;
  parent_id: string | null;
  resolved: boolean;
  created_at: string;
  updated_at: string;
}

export interface CommentSnapshot {
  content_hash: string;
  source: string;
}

export interface PageCommentsResponse {
  comments: PageComment[];
  snapshots: CommentSnapshot[];
}
