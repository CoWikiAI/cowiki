import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  Bot,
  ChevronRight,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Info,
  X,
} from 'lucide-react';
import { C } from '@/lib/design';
import { useI18n } from '@/lib/I18nContext';
import type { CommitProvenance, PageLineage as PageLineageModel, PageSource } from '@/lib/page-lineage';
import { sourceFilename } from '@/lib/page-lineage';
import { splitSystemFrontmatter } from '@/lib/page-frontmatter';
import { openExternalUrl } from '@/external-links';
import { useReaderLineagePanel } from './PageCommentsLayer';
import './PageLineage.css';

export interface LineageSource { title?: string; content: string }
export type LoadLineageSource = (path: string) => Promise<LineageSource>;

export const PAGE_INFO_PANEL_ID = 'page-info-panel';

/**
 * Quiet top-right toggle for the Page info drawer (document commits + declared
 * frontmatter sources). Shares the right-hand slot with Comments.
 */
export function PageInfoHeaderToggle({
  sourceCount = 0,
  open: controlledOpen,
  onToggle: controlledToggle,
  triggerRef: controlledRef,
  style,
}: {
  sourceCount?: number;
  open?: boolean;
  onToggle?: () => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  style?: CSSProperties;
}) {
  const { t } = useI18n();
  const [ctxOpen, setCtxOpen, ctxRef] = useReaderLineagePanel();
  const open = controlledOpen ?? ctxOpen;
  const toggle = controlledToggle ?? (() => setCtxOpen(!ctxOpen));
  const buttonRef = controlledRef ?? ctxRef;
  const label = sourceCount > 0
    ? t('Page info ({count} sources)', { count: sourceCount })
    : t('Page info');

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={toggle}
      title={open ? t('Hide page info') : t('Show page info')}
      aria-label={label}
      aria-controls={PAGE_INFO_PANEL_ID}
      aria-expanded={open}
      className="hover:bg-bg-hover"
      style={{
        ...style,
        fontWeight: 600,
        height: 28,
        padding: sourceCount > 0 ? '0 9px' : 0,
        width: sourceCount > 0 ? undefined : 30,
        justifyContent: 'center',
        background: open ? C.accentSoft : undefined,
        color: open ? C.accent : (style?.color ?? C.ink2),
      }}
    >
      <Info size={15} />
      {sourceCount > 0 && <span className="tabular-nums">{sourceCount}</span>}
    </button>
  );
}

export function PageInfoPanel({
  lineage,
  panelId = PAGE_INFO_PANEL_ID,
  onClose,
  onOpenFile,
  onOpenSource,
  onOpenReview,
  loadSource,
}: {
  lineage: PageLineageModel;
  panelId?: string;
  onClose: () => void;
  onOpenFile?: (path: string) => void;
  onOpenSource?: (path: string) => void;
  onOpenReview?: (id: string) => void;
  loadSource?: LoadLineageSource;
}) {
  const { t, intl } = useI18n();
  const [tab, setTab] = useState<'history' | 'sources'>(() => (
    lineage.sources.length > 0 ? 'sources' : 'history'
  ));
  const [limit, setLimit] = useState(20);
  const closeRef = useRef<HTMLButtonElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
  const sourcesRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const commits = lineage.commits;
  const hasHistory = commits.length > 0 || !!lineage.review || lineage.agents.length > 0;
  const openFileHandler = onOpenFile ?? onOpenSource;

  return (
    <aside
      id={panelId}
      aria-label={t('Page info')}
      className="page-info-panel not-prose"
    >
      <header>
        <h2>{t('Page info')}</h2>
        <button ref={closeRef} type="button" aria-label={t('Close page info')} onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div
        role="tablist"
        aria-label={t('Page info sections')}
        className="page-info-tabs"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home'
            ? 'history'
            : event.key === 'End'
              ? 'sources'
              : tab === 'history' ? 'sources' : 'history';
          setTab(next);
          (next === 'history' ? historyRef : sourcesRef).current?.focus();
        }}
      >
        <button
          ref={historyRef}
          type="button"
          role="tab"
          id={id + '-history-tab'}
          aria-controls={id + '-history'}
          aria-selected={tab === 'history'}
          tabIndex={tab === 'history' ? 0 : -1}
          onClick={() => setTab('history')}
        >
          {t('History')}
          {commits.length > 0 && <small className="tabular-nums">{commits.length}</small>}
        </button>
        <button
          ref={sourcesRef}
          type="button"
          role="tab"
          id={id + '-sources-tab'}
          aria-controls={id + '-sources'}
          aria-selected={tab === 'sources'}
          tabIndex={tab === 'sources' ? 0 : -1}
          onClick={() => setTab('sources')}
        >
          {t('Sources')}
          {lineage.sources.length > 0 && <small className="tabular-nums">{lineage.sources.length}</small>}
        </button>
      </div>

      <section
        role="tabpanel"
        id={id + '-history'}
        aria-labelledby={id + '-history-tab'}
        hidden={tab !== 'history'}
        className="page-info-body"
      >
        {!hasHistory ? (
          <p className="page-info-empty">{t('No commits recorded for this page yet.')}</p>
        ) : (
          <ol className="page-info-list">
            {lineage.review && (
              <li className="page-info-commit">
                <GitPullRequest size={16} aria-hidden />
                <div>
                  <h3>{t('Reviewed change')}</h3>
                  <div className="page-info-actions">
                    {onOpenReview ? (
                      <button
                        type="button"
                        className="page-info-action"
                        onClick={() => onOpenReview(lineage.review!.id)}
                      >
                        {lineage.review.title || `#${lineage.review.number}`}
                        <ChevronRight size={13} aria-hidden />
                      </button>
                    ) : (
                      <span className="page-info-meta">{lineage.review.title || `#${lineage.review.number}`}</span>
                    )}
                  </div>
                </div>
              </li>
            )}
            {commits.length === 0 && lineage.agents.length > 0 && (
              <li className="page-info-commit">
                <Bot size={16} aria-hidden />
                <div>
                  {lineage.agents.map((agent, index) => (
                    <div key={agent.changeId + ':' + index} className="page-info-agent">
                      <div>
                        <strong>{agent.name}</strong>
                        {agent.task ? ` · ${agent.task}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </li>
            )}
            {commits.map((commit, index) => (
              <CommitRow
                key={commit.oid}
                commit={commit}
                fallbackAgents={index === 0 ? lineage.agents : undefined}
                intl={intl}
              />
            ))}
          </ol>
        )}
      </section>

      <section
        role="tabpanel"
        id={id + '-sources'}
        aria-labelledby={id + '-sources-tab'}
        hidden={tab !== 'sources'}
        className="page-info-body"
      >
        {lineage.sources.length === 0 ? (
          <p className="page-info-empty">{t('No sources declared in frontmatter.')}</p>
        ) : (
          <>
            <ul className="page-info-list">
              {lineage.sources.slice(0, limit).map((source) => (
                <SourceRow
                  key={source.kind === 'url' ? `url:${source.url}` : `file:${source.path}`}
                  source={source}
                  loadSource={loadSource}
                  onOpenFile={openFileHandler}
                />
              ))}
            </ul>
            {lineage.sources.length > limit && (
              <button type="button" className="page-info-action" onClick={() => setLimit(limit + 20)}>
                {t('Show more sources')}
              </button>
            )}
          </>
        )}
      </section>
    </aside>
  );
}

/** Backward-compatible alias for tests/callers importing PageLineagePanel. */
export { PageInfoPanel as PageLineagePanel };

function CommitRow({
  commit,
  fallbackAgents,
  intl,
}: {
  commit: CommitProvenance;
  fallbackAgents?: CommitProvenance['agents'];
  intl: string;
}) {
  const { t } = useI18n();
  const agents = commit.agents?.length ? commit.agents : (fallbackAgents ?? []);
  const formattedTime = formatTime(commit.committedAt, intl);
  return (
    <li className="page-info-commit">
      <GitCommitHorizontal size={16} aria-hidden />
      <div>
        <h3>{commit.summary}</h3>
        <div className="page-info-commit-meta">
          <span>{commit.author || t('Recorded contribution')}</span>
          {formattedTime && <><span>·</span><time>{formattedTime}</time></>}
          <span>·</span>
          <span className="page-info-oid" title={commit.oid}>{commit.oid.slice(0, 7)}</span>
        </div>
        {agents.map((agent, index) => (
          <div key={agent.changeId + ':' + index} className="page-info-agent">
            <Bot size={13} aria-hidden />
            <div>
              <strong>{agent.name}</strong>
              {agent.task ? ` · ${agent.task}` : ''}
            </div>
          </div>
        ))}
      </div>
    </li>
  );
}

function formatTime(seconds: number, intl: string) {
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString(intl, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function displayUrl(raw: string): { host: string; label: string } {
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
    return {
      host: parsed.hostname,
      label: path ? `${parsed.hostname}${path}` : parsed.hostname,
    };
  } catch {
    return { host: raw, label: raw };
  }
}

function SourceRow({
  source,
  loadSource,
  onOpenFile,
}: {
  source: PageSource;
  loadSource?: LoadLineageSource;
  onOpenFile?: (path: string) => void;
}) {
  if (source.kind === 'url') {
    const { host, label } = displayUrl(source.url);
    return (
      <li className="page-info-source">
        <Globe size={16} aria-hidden />
        <div>
          <a
            href={source.url}
            target="_blank"
            rel="noreferrer"
            className="page-info-source-title"
            onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(source.url);
            }}
          >
            <span>{label}</span>
            <ExternalLink size={12} aria-hidden />
          </a>
          <p className="page-info-meta">{host}</p>
        </div>
      </li>
    );
  }

  return <FileSourceRow path={source.path} loadSource={loadSource} onOpenFile={onOpenFile} />;
}

function FileSourceRow({
  path,
  loadSource,
  onOpenFile,
}: {
  path: string;
  loadSource?: LoadLineageSource;
  onOpenFile?: (path: string) => void;
}) {
  const { t } = useI18n();
  const isMarkdown = /\.md$/i.test(path);
  const canLoad = isMarkdown && !!loadSource;
  const [opened, setOpened] = useState(false);
  const [result, setResult] = useState<LineageSource | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(loadSource);
  useEffect(() => {
    loader.current = loadSource;
  }, [loadSource]);

  useEffect(() => {
    if (!opened || !canLoad || !loader.current) return;
    let active = true;
    void loader.current(path)
      .then((value) => { if (active) { setResult(value); setError(''); } })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : t('Could not load source.')); });
    return () => { active = false; };
  }, [opened, canLoad, path, attempt, t]);

  const body = result ? splitSystemFrontmatter(result.content).body : '';
  const fallbackTitle = sourceFilename(path).replace(/\.md$/i, '').replace(/[_-]+/g, ' ');
  const title = result?.title || body.match(/^#\s+(.+)$/m)?.[1] || fallbackTitle;

  return (
    <li className="page-info-source">
      <FileText size={16} aria-hidden />
      <div>
        {canLoad ? (
          <details onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
            <summary>
              <span>{title}</span>
              <ChevronRight size={14} aria-hidden />
            </summary>
            <div className="page-info-excerpt">
              {result
                ? (body.slice(0, 500) || t('This file has no text content.'))
                : error
                  ? t('Could not load source.')
                  : t('Loading…')}
            </div>
          </details>
        ) : (
          <div className="page-info-source-title">{title}</div>
        )}
        <p className="page-info-meta">{path}</p>
        {error && (
          <div role="status" className="page-info-error">
            {error}
            <button type="button" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>
              {t('Retry')}
            </button>
          </div>
        )}
        {onOpenFile && isMarkdown && (
          <div className="page-info-actions">
            <button type="button" className="page-info-action" onClick={() => onOpenFile(path)}>
              {t('Open file')}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
