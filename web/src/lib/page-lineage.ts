import { isMap, isScalar, isSeq, parseDocument } from 'yaml';

export interface AgentProvenance {
  name: string;
  changeId: string;
  task: string;
}

export interface CommitProvenance {
  oid: string;
  summary: string;
  author: string;
  committedAt: number;
  agents?: AgentProvenance[];
}

export interface ReviewProvenance {
  id: string;
  number: number;
  title: string;
}

export interface DocumentProvenance {
  commit?: CommitProvenance | null;
  commits?: CommitProvenance[] | null;
  agents?: AgentProvenance[] | null;
  review?: ReviewProvenance | null;
}

export type PageSource =
  | { kind: 'url'; url: string }
  | { kind: 'file'; path: string };

export interface PageLineage {
  sources: PageSource[];
  commits: CommitProvenance[];
  commit: CommitProvenance | null;
  agents: AgentProvenance[];
  review: ReviewProvenance | null;
}

export function pageLineage(document: string, provenance?: DocumentProvenance | null): PageLineage {
  const commits = provenance?.commits?.length
    ? provenance.commits
    : provenance?.commit
      ? [provenance.commit]
      : [];
  const commit = commits[0] ?? provenance?.commit ?? null;
  const agents = provenance?.agents?.length
    ? provenance.agents
    : (commit?.agents ?? []);
  return {
    sources: frontmatterSources(document),
    commits,
    commit,
    agents,
    review: provenance?.review ?? null,
  };
}

export function sourceFilename(path: string): string {
  return path.replace(/^\.cowiki\/sources\//, '');
}

export { sourceUrlFromDocument as sourceOriginalUrl } from './page-frontmatter.ts';

function frontmatterSources(document: string): PageSource[] {
  const match = document.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match || !match[1].includes('sources')) return [];
  try {
    const header = parseDocument(match[1], { logLevel: 'silent', uniqueKeys: false });
    if (header.errors.length || !isMap(header.contents)) return [];
    const sourcePairs = header.contents.items.filter(
      (pair) => isScalar(pair.key) && pair.key.value === 'sources',
    );
    if (sourcePairs.length !== 1) return [];
    const raw: unknown = sourcePairs[0].value;
    const seen = new Set<string>();
    const results: PageSource[] = [];
    for (const value of sourceValues(raw)) {
      const normalized = normalizeSource(value);
      if (!normalized) continue;
      const key = normalized.kind === 'url' ? `url:${normalized.url}` : `file:${normalized.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(normalized);
    }
    return results;
  } catch {
    // Malformed frontmatter must not prevent reading the page.
    return [];
  }
}

function sourceValues(raw: unknown): string[] {
  // A YAML list already has explicit boundaries, including commas within URLs.
  if (isSeq(raw)) {
    return raw.items.flatMap((item) => isScalar(item) && typeof item.value === 'string' ? [item.value] : []);
  }
  if (!isScalar(raw) || typeof raw.value !== 'string') return [];
  const value = raw.value.trim();
  if (!value.includes(',')) return [value];

  // Match OKF's source_references before URL parsing can absorb a local path.
  // A comma in one filename is literal unless each part names a Markdown file.
  const parts = value.split(',');
  if (normalizeSource(value)?.kind === 'file' &&
      !parts.every((part) => /\.md$/i.test(part.trim()) && normalizeSource(part)?.kind === 'file')) {
    return [value];
  }
  return parts;
}

function normalizeSource(raw: string): PageSource | null {
  const value = raw.trim();
  if (!value || value.includes('\0')) return null;

  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
        return { kind: 'url', url: parsed.toString() };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (value.includes('\\') || value.includes(':') || value.startsWith('/')) return null;
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  // Reject hidden dot-segments unless explicitly referencing `.cowiki/sources/...`.
  const isCowikiSource = parts.length >= 3 && parts[0] === '.cowiki' && parts[1] === 'sources';
  const checkParts = isCowikiSource ? parts.slice(2) : parts;
  if (checkParts.some((part) => part.startsWith('.'))) return null;

  return { kind: 'file', path: parts.join('/') };
}
