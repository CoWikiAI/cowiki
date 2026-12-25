import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Circle, CircleCheck, CircleSlash, Ellipsis, Eye, FileText, List, Plus, Search, ShieldCheck, X } from 'lucide-react';
import { addDays, dateKey, fromDateKey } from '../lib/journal';
import type { Workspace } from '../api';
import { Highlight } from '../components/SearchModal';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { useI18n } from '../lib/I18nContext';
import { extractTasks, tasksFromSources } from '../lib/tasks';
import { listTaskSources } from '../local-api';
import type { PluginAction, PluginSnapshot } from './host';
import { packageLimit, previewBlocks, previewByNote, previewSummary, restorePlugins, validatePlugin, type Installation, type PreviewPlugin, type PreviewRow } from './preview-plugin';
import './preview.css';

const storageKey = 'cowiki.previewPlugins.v0';
const command = (p: PreviewPlugin) => p.id + ':' + p.entry.id;

// Describe only what the validated query requests. Opening settings never reads notes.
function description({ entry }: PreviewPlugin) {
  const lists = entry.blocks.filter(block => block.type === 'tasks');
  if (lists.every(b => b.completed === 'this-week')) {
    return lists.every(b => b.groupBy === 'date')
      ? 'Review this week’s completed tasks by day' : 'Review tasks completed this week';
  }
  if (lists.every(b => b.completed === 'today')) return 'Review tasks completed today';
  if (lists.every(b => b.bucket)) {
    if (lists.every(b => b.bucket === 'today')) return 'See tasks for today';
    if (lists.every(b => b.bucket === 'overdue')) return 'See overdue tasks';
    return 'See overdue tasks and today’s work';
  }
  if (lists.every(b => b.status === 'todo' || b.status === 'doing')) return 'See open tasks across notes';
  if (lists.every(b => b.status === 'done')) return 'Review completed tasks across notes';
  return 'View a task report across notes';
}

function pluginIcon(plugin: PreviewPlugin) {
  const lists = plugin.entry.blocks.filter(block => block.type === 'tasks');
  if (lists.some(b => b.bucket)) return 'clock';
  return lists.some(b => b.completed) ? 'calendar' : 'checklist';
}

function PluginIcon({ icon }: { icon: ReturnType<typeof pluginIcon> }) {
  return (
    <span aria-hidden="true" className={`cw-pm-icon is-${icon}`}>
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
        {icon === 'clock' ? (
          <>
            <circle cx="16" cy="16" r="13" fill="var(--color-on-accent)" />
            <path d="M16 7v2m9 7h-2m-7 9v-2m-9-7h2" stroke="currentColor" strokeLinecap="round" />
            <path d="M16 10v6l5 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <circle cx="16" cy="16" r="1.5" fill="currentColor" />
          </>
        ) : <rect x="4" y="3" width="24" height="26" rx="4" fill="var(--color-on-accent)" />}
        {icon === 'calendar' ? (
          <>
            <path d="M4 11V7a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v4Z" fill="currentColor" />
            <path d="M10 2v4m12-4v4" stroke="var(--color-accent-ink)" strokeWidth="2" strokeLinecap="round" />
            <path d="M8 14h4v4H8zm6 0h4v4h-4zm-6 6h4v4H8zm12 0h4v4h-4z" fill="var(--color-checkbox)" />
            <path d="M20 14h4v4h-4zm-6 6h4v4h-4z" fill="currentColor" />
          </>
        ) : icon === 'checklist' && (
          <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="m8 9 1.5 1.5 3-3M8 16l1.5 1.5 3-3" />
            <path d="M16 9h8m-8 7h8m-8 7h8m-15 0h2" opacity=".6" />
          </g>
        )}
      </svg>
    </span>
  );
}

type Panel = { item: Installation; kind: 'details' | 'enable' | 'remove'; trigger: HTMLElement };

function PluginManager({ installed, scope, name, save, available, onPreview }: {
  name: string;
  installed: Installation[];
  scope: string;
  save: (next: Installation[]) => void;
  available: boolean;
  onPreview?: (id: string) => void;
}) {
  const { t, tl } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const panelTitle = useRef<HTMLHeadingElement>(null);
  const [candidate, setCandidate] = useState<PreviewPlugin | null>(null);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [trial, setTrial] = useState<{ plugin: PreviewPlugin; trigger: HTMLElement; item?: Installation } | null>(null);
  const [filter, setFilter] = useState('');
  const replacing = installed.find(i => i.plugin.id === candidate?.id);
  const trialItem = trial?.item;
  const empty = !installed.length && !candidate;
  const searchable = installed.length >= 5;
  const term = searchable ? filter.trim().toLowerCase() : '';
  const visible = term ? installed.filter(({ plugin: p }) =>
    [p.entry.title, p.entry.label, p.id].some(value => value.toLowerCase().includes(term))) : installed;
  const canEnable = available && !!scope;
  const selected = panel?.item.plugin;
  const access = panel?.item.grants.includes(scope);
  const permission = t('Enable to read tasks in {name} only. Notes stay unchanged.', { name });

  async function inspect(file: File) {
    setError('');
    setCandidate(null);
    try {
      if (file.size > packageLimit) throw new Error('Plugin exceeds 64 KiB.');
      setCandidate(validatePlugin(JSON.parse(await file.text())));
    } catch (e) {
      setError(e instanceof Error && !(e instanceof SyntaxError) ? tl(e.message) : t('Invalid plugin manifest.'));
    }
  }

  function commit(next: Installation[]) {
    try {
      save(next);
      setPanel(null);
      if (candidate) setFilter('');
      setCandidate(null);
      setError('');
    } catch {
      setError(t('Could not save plugins on this device.'));
    }
  }

  function setAccess(item: Installation, enable: boolean) {
    if (enable && !canEnable) return;
    const grants = enable ? [...item.grants, scope] : item.grants.filter(g => g !== scope);
    commit(installed.map(i => i === item ? { ...item, grants } : i));
  }

  function show(item: Installation, kind: Panel['kind'], trigger: HTMLElement) {
    setError('');
    setPanel({ item, kind, trigger });
  }

  return (
    <section className="settings-section is-first">
      <input hidden ref={input} type="file" accept=".json" aria-label={t('Choose plugin file')} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void inspect(file);
      }} />
      <div className={empty ? 'cw-pm-start' : 'cw-pm-head'}>
        {empty ? (
          <>
            <div className="cw-pm-art" aria-hidden="true">
              <PluginIcon icon="checklist" />
              <PluginIcon icon="calendar" />
              <PluginIcon icon="clock" />
            </div>
            <h3>{t('Bring tasks from your notes together')}</h3>
            <p>{t('Choose a plugin JSON file to try it with sample tasks before installing.')}</p>
          </>
        ) : (
          <h3 className="cw-pm-title">
            {t('Installed on this device')}
            <span className="cw-pm-count">{installed.length}</span>
          </h3>
        )}
        <Button ref={add} size="sm" variant={empty ? 'default' : 'outline'} className={empty ? 'rounded-lg' : undefined} onClick={() => input.current?.click()}>
          <Plus aria-hidden="true" />
          {t('Add plugin')}
        </Button>
      </div>
      {searchable && (
        <label className="cw-plugin-search mb-2">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={filter} aria-label={t('Search plugins')} placeholder={t('Search plugins')}
            onChange={e => setFilter(e.target.value)} />
        </label>
      )}
      {!panel && error && <p role="alert" className="cw-pm-alert">{error}</p>}
      {candidate && (
        <div className="cw-pm-candidate">
          <div className="cw-pm-info">
            <PluginIcon icon={pluginIcon(candidate)} />
            <div className="min-w-0 flex-1">
              <p className="cw-pm-name">{candidate.entry.title}</p>
              <p className="cw-pm-sub">{t(description(candidate))}</p>
            </div>
            <Button variant="ghost" size="icon-sm" className="self-start" aria-label={t('Cancel installation')}
              onClick={() => { setCandidate(null); setError(''); add.current?.focus(); }}>
              <X aria-hidden="true" />
            </Button>
          </div>
          <p className="cw-pm-candidate-meta">
            <span className="break-all">{candidate.id}</span>
            <span>{replacing && `v${replacing.plugin.version} → `}v{candidate.version}</span>
          </p>
          <p className="cw-pm-sub">{t('Read tasks only after you grant access.')} <code>tasks.read</code></p>
          {replacing && (
            <p className="cw-pm-replace-warn">
              {t('Replacing this plugin clears its access in every Space on this device.')}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="mr-auto" onClick={e => setTrial({ plugin: candidate, trigger: e.currentTarget })}>
              <Eye aria-hidden="true" />{t('Try with sample data')}
            </Button>
            <Button size="sm" onClick={() => commit([...installed.filter(i => i.plugin.id !== candidate.id), { plugin: candidate, grants: [] }])}>
              {replacing ? t('Replace and revoke all grants') : t('Install without enabling')}
            </Button>
          </div>
        </div>
      )}
      {!available && installed.length > 0 && (
        <p className="cw-pm-notice">{t('Turn on Tasks to run preview plugins.')}</p>
      )}
      {!visible.length && searchable && <p className="cw-pm-empty">{t('No results for “{query}”', { query: filter })}</p>}
      {visible.map(item => {
        const { plugin, grants } = item;
        const on = grants.includes(scope);
        const title = plugin.entry.title;
        const label = installed.some(i => i !== item && i.plugin.entry.title === title) ? title + ' · ' + plugin.id : title;
        return (
          <div key={plugin.id} className="cw-pm-item">
            <button type="button" className="cw-pm-info" aria-haspopup="dialog" onClick={e => show(item, 'details', e.currentTarget)}>
              <PluginIcon icon={pluginIcon(plugin)} />
              <span className="min-w-0">
                <span className="cw-pm-name">{label}</span>
                <span className="cw-pm-sub">{t(description(plugin))}</span>
              </span>
            </button>
            <label className="cw-pm-toggle">
              <input type="checkbox" role="switch" className="cw-switch" checked={on}
                aria-label={label} disabled={!canEnable && !on}
                onChange={e => on ? setAccess(item, false) : show(item, 'enable', e.currentTarget)} />
            </label>
            <Button variant="ghost" size="icon-sm" aria-label={t('Manage {name}', { name: label })} aria-haspopup="dialog"
              onClick={e => show(item, 'details', e.currentTarget)}>
              <Ellipsis aria-hidden="true" />
            </Button>
          </div>
        );
      })}
      {(installed.length > 0 || candidate) && (
        <p className="cw-pm-assurance">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-green" />
          {permission}
        </p>
      )}
      {panel && selected && (
        <Dialog open onOpenChange={() => { setPanel(null); setError(''); }}>
          <DialogContent className="top-1/2 -translate-y-1/2 gap-3 sm:max-w-[420px]"
            onOpenAutoFocus={e => {
              if (panel.kind === 'details') {
                e.preventDefault();
                panelTitle.current?.focus();
              }
            }}
            onCloseAutoFocus={e => {
              e.preventDefault();
              (panel.trigger.isConnected ? panel.trigger : add.current)?.focus();
            }}>
            <div className="cw-pm-info pr-5">
              <PluginIcon icon={pluginIcon(selected)} />
              <div className="min-w-0">
                <DialogTitle ref={panelTitle} tabIndex={-1} className="text-lead leading-6 [overflow-wrap:anywhere] outline-none">
                  {selected.entry.title}
                </DialogTitle>
                <p className="mt-1 break-all font-mono text-meta text-text-nav">{selected.id} · v{selected.version}</p>
              </div>
            </div>
            <DialogDescription className="text-small leading-5 text-text-secondary [overflow-wrap:anywhere]">
              {panel.kind === 'remove' ? t('Remove {id} from every Space on this device?', { id: selected.id })
                : panel.kind === 'enable' ? permission
                : t('Sidebar command: {label}', { label: selected.entry.label })}
            </DialogDescription>
            {panel.kind === 'details' && (
              <p className="cw-pm-access">
                <ShieldCheck aria-hidden="true" className={access ? 'size-4 shrink-0 text-green' : 'size-4 shrink-0'} />
                {access ? t('Can read tasks in {name}', { name }) : t('No task access in {name}', { name })}
              </p>
            )}
            {error && <p role="alert" className="cw-pm-alert">{error}</p>}
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              {panel.kind === 'details' ? (
                <>
                  <Button variant="ghost" size="sm" className="mr-auto text-red" onClick={() => setPanel({ ...panel, kind: 'remove' })}>
                    {t('Uninstall')}
                  </Button>
                  {!access && (
                    <Button size="sm" variant="outline" onClick={() => {
                      setPanel(null);
                      setTrial({ plugin: selected, item: panel.item, trigger: panel.trigger });
                    }}>
                      <Eye aria-hidden="true" />{t('Try with sample data')}
                    </Button>
                  )}
                  <Button size="sm" variant={access ? 'outline' : 'default'} disabled={!canEnable && !access} onClick={() => access
                    ? setAccess(panel.item, false) : setPanel({ ...panel, kind: 'enable' })}>
                    {access ? t('Disable') : t('Enable')}
                  </Button>
                  {access && available && onPreview && (
                    <Button size="sm" onClick={() => onPreview(command(selected))}>{t('Open preview')}<ArrowUpRight aria-hidden="true" /></Button>
                  )}
                </>
              ) : (
                <>
                  <Button key="cancel" autoFocus variant="outline" size="sm" onClick={() => { setPanel(null); setError(''); }}>{t('Cancel')}</Button>
                  {panel.kind === 'remove' ? (
                    <Button size="sm" variant="destructive" onClick={() => commit(installed.filter(i => i !== panel.item))}>
                      {t('Confirm uninstall')}
                    </Button>
                  ) : (
                    <Button size="sm" disabled={!canEnable} onClick={() => setAccess(panel.item, true)}>
                      {t('Allow task reading and enable')}
                    </Button>
                  )}
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {trial && (
        <SamplePreview plugin={trial.plugin} close={() => {
          setTrial(null);
          requestAnimationFrame(() => trial.trigger.focus());
        }} onEnable={trialItem && canEnable ? () => {
          show(trialItem, 'enable', trial.trigger);
          setTrial(null);
        } : undefined} />
      )}
    </section>
  );
}

// A trial renders the validated package with synthetic tasks and no Space or navigation handle.
function SamplePreview({ plugin, close, onEnable }: { plugin: PreviewPlugin; close: () => void; onEnable?: () => void }) {
  const { t } = useI18n();
  const [blocks] = useState(() => {
    const now = new Date();
    const today = dateKey(now);
    const yesterday = dateKey(addDays(now, -1));
    const tasks = [
      ...extractTasks(t('Project plan') + '.md', [
        `- [x] ${t('Outline the first milestone')} ✅ ${today}`,
        `- [ ] ${t('Confirm the launch date')} 📅 ${yesterday}`,
        `- DOING ${t('Prepare the demo')} 📅 ${today}`,
      ].join('\n')),
      ...extractTasks(t('Team meeting') + '.md', [
        `- [x] ${t('Summarize feedback')} ✅ ${today}`,
        `- TODO ${t('Send the meeting notes')} 📅 ${today}`,
        `- CANCELED ${t('Prepare the demo')}`,
      ].join('\n')),
    ];
    return previewBlocks(plugin, tasks, now);
  });
  return <PreviewDialog plugin={plugin} blocks={blocks} close={close} onEnable={onEnable} />;
}

interface Preview {
  installation: Installation;
  scope: string;
  blocks: ReturnType<typeof previewBlocks>;
  current: () => boolean;
}

type PreviewBlock = Preview['blocks'][number];
type PreviewTaskBlock = Extract<PreviewBlock, { type: 'tasks' }>;

type RenderSection =
  | { kind: 'prompts'; key: number; items: { text: string; hint: string }[]; beforeTasks: boolean }
  | { kind: 'heading'; key: number; text: string; count: number | null }
  | { kind: 'tasks'; key: number; block: PreviewTaskBlock };

function groupBlocksForRender(blocks: PreviewBlock[]): RenderSection[] {
  const out: RenderSection[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'heading' && block.hint) {
      const start = i;
      const items: { text: string; hint: string }[] = [{ text: block.text, hint: block.hint }];
      while (i + 1 < blocks.length) {
        const next = blocks[i + 1];
        if (next.type === 'heading' && next.hint) {
          items.push({ text: next.text, hint: next.hint });
          i++;
        } else {
          break;
        }
      }
      const beforeTasks = i + 1 < blocks.length && blocks[i + 1].type === 'tasks';
      out.push({ kind: 'prompts', key: start, items, beforeTasks });
    } else if (block.type === 'heading') {
      const next = blocks[i + 1];
      out.push({ kind: 'heading', key: i, text: block.text, count: next?.type === 'tasks' ? next.count : null });
    } else {
      out.push({ kind: 'tasks', key: i, block });
    }
  }
  return out;
}

function PreviewDialog({ plugin, blocks, close, onSource, onEnable }: {
  plugin: PreviewPlugin;
  blocks: PreviewBlock[];
  close: () => void;
  onSource?: (path: string, line: number) => void;
  onEnable?: () => void;
}) {
  const { t, intl } = useI18n();
  const title = useRef<HTMLHeadingElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [byNote, setByNote] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const notes = useMemo(() => previewByNote(blocks, query ?? ''), [blocks, query]);
  const summary = previewSummary(blocks, notes);
  const sections = groupBlocksForRender(blocks);
  const calendar = new Intl.DateTimeFormat(intl, { year: 'numeric', month: 'short', day: 'numeric' });
  const datePart = new Intl.DateTimeFormat(intl, { month: 'short', day: 'numeric' });
  const weekdayPart = new Intl.DateTimeFormat(intl, { weekday: 'short' });

  function endSearch() {
    setQuery(null);
    requestAnimationFrame(() => searchButton.current?.focus());
  }

  const icon = pluginIcon(plugin);
  const range = summary.range;
  const sameYear = range && range[0].getFullYear() === range[1].getFullYear();

  const highlight = (text: string) => query ? <Highlight text={text} q={query} /> : text;
  const formatDateParts = (key: string) => {
    const date = fromDateKey(key);
    return date ? { date: datePart.format(date), weekday: weekdayPart.format(date) } : null;
  };

  const renderTaskRow = (
    status: PreviewTaskBlock['status'],
    row: PreviewRow,
    hidePath: boolean,
    dated: boolean,
  ) => {
    const inlineDate = row.date && !dated ? formatDateParts(row.date)?.date ?? row.date : null;
    return (
      <button
        type="button"
        key={row.path + ':' + row.line}
        data-source={onSource ? '' : undefined}
        disabled={!onSource}
        className={`cw-pv-row is-${status}`}
        onClick={() => { close(); onSource?.(row.path, row.line); }}
      >
        <span aria-hidden="true" className="cw-pv-status">
          {status === 'done' ? <CircleCheck size={15} strokeWidth={1.75} className="text-green" />
            : status === 'doing' ? <span className="cw-pv-doing-dot" />
            : status === 'cancelled' ? <CircleSlash size={14} strokeWidth={1.6} className="text-text-faint" />
            : <Circle size={14} strokeWidth={1.6} className="cw-pv-todo-icon" />}
        </span>
        <span className="sr-only">{t(status === 'todo' ? 'To do' : status === 'doing' ? 'Doing' : status === 'done' ? 'Done' : 'Cancelled')}</span>
        <span className="cw-pv-task-text">{highlight(row.text)}</span>
        <span className="cw-pv-source" title={row.path}>
          <span className="sr-only">{row.path}</span>
          {!hidePath && <span aria-hidden="true" className="cw-pv-path">{row.path.replace(/\.md$/i, '')}</span>}
          {inlineDate && <span className="cw-pv-inline-date">{inlineDate}</span>}
          {onSource && (
            <>
              <span className="cw-pv-line">{t('Line {line}', { line: row.line + 1 })}</span>
              <ArrowUpRight aria-hidden="true" size={13} strokeWidth={1.75} className="cw-pv-jump" />
            </>
          )}
        </span>
      </button>
    );
  };

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent
        className="cw-pv-dialog top-1/2 flex max-h-[84vh] -translate-y-1/2 flex-col gap-0 overflow-hidden p-0 sm:max-w-[660px]"
        onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}
        onEscapeKeyDown={event => {
          if (query !== null) {
            event.preventDefault();
            endSearch();
          }
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-source]')];
          if (!rows.length) return;
          event.preventDefault();
          const active = rows.findIndex(row => row === document.activeElement);
          const next = event.key === 'ArrowDown' ? Math.min(active + 1, rows.length - 1)
            : active < 0 ? rows.length - 1 : Math.max(0, active - 1);
          rows[next].focus();
        }}
      >
        <header className={`cw-pv-header is-${icon}`}>
          <PluginIcon icon={icon} />
          <div className="min-w-0">
            <DialogTitle ref={title} tabIndex={-1} className="cw-pv-title text-title">
              {plugin.entry.title}
            </DialogTitle>
            <DialogDescription className="cw-pv-summary">
              <span>{range ? (sameYear ? datePart : calendar).formatRange(range[0], range[1])
                : summary.notes === 1 ? t('1 note') : t('{count} notes', { count: summary.notes })}</span>
              <span aria-hidden="true">·</span>
              <span>{summary.range
                ? summary.count === 1 ? t('1 task completed') : t('{count} tasks completed', { count: summary.count })
                : summary.count === 1 ? t('1 task') : t('{count} tasks', { count: summary.count })}</span>
            </DialogDescription>
          </div>
          <span className="cw-pv-readonly"><Eye size={14} aria-hidden="true" />{onSource ? t('Read-only preview') : t('Sample data')}</span>
        </header>

        {(query !== null || summary.count > 0) && (
          <div className="cw-pv-tools">
            {query === null ? (
              <>
                <div role="group" aria-label={t('Layout')} className="cw-pv-tabs">
                  <button type="button" aria-pressed={!byNote} onClick={() => setByNote(false)}>
                    <List size={15} aria-hidden="true" />{t('Report')}
                  </button>
                  <button type="button" aria-pressed={byNote} onClick={() => setByNote(true)}>
                    <FileText size={14} aria-hidden="true" />{t('By note')}
                    <span>{notes.size}</span>
                  </button>
                </div>
                <Button ref={searchButton} variant="ghost" size="sm" className="text-text-nav" onClick={() => setQuery('')}>
                  <Search aria-hidden="true" />{t('Search')}
                </Button>
              </>
            ) : (
              <div className="cw-plugin-search">
                <Search size={15} aria-hidden="true" />
                <input autoFocus value={query} aria-label={t('Search tasks or notes')} placeholder={t('Search tasks or notes')}
                  onChange={e => setQuery(e.target.value)} />
                <span className="shrink-0 text-meta tabular-nums" role="status">{t('{count} found', { count: summary.count })}</span>
                <Button variant="ghost" size="icon-xs" aria-label={t('Close search')} onClick={endSearch}>
                  <X aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="cw-pv-body" key={query !== null ? 'search' : byNote ? 'notes' : 'report'}>
          {query !== null && !notes.size && <p role="status" className="cw-pv-empty">{t('No results for “{query}”', { query })}</p>}
          {byNote || query !== null ? [...notes].map(([path, rows]) => (
            <section key={path} className="cw-pv-note">
              <h3 className="cw-pv-section-head">
                <FileText size={15} aria-hidden="true" />
                <span className="cw-pv-section-title" title={path}>{highlight(path.replace(/\.md$/i, ''))}</span>
                <span className="cw-pv-section-count">{rows.length}</span>
              </h3>
              {rows.map(row => renderTaskRow(row.status, row, true, false))}
            </section>
          )) : sections.map((section, sectionIndex) => {
            const prev = sections[sectionIndex - 1];

            if (section.kind === 'heading') {
              return (
                <h3 key={section.key} className={sectionIndex > 0 ? 'cw-pv-section-head has-prev' : 'cw-pv-section-head'}>
                  <span className="cw-pv-section-title">{section.text}</span>
                  {section.count !== null && <span className="cw-pv-section-count">{section.count}</span>}
                </h3>
              );
            }

            if (section.kind === 'prompts') {
              if (section.items.length === 1 && section.beforeTasks) {
                const only = section.items[0];
                return (
                  <div key={section.key} className={sectionIndex > 0 ? 'cw-pv-intro-head has-prev' : 'cw-pv-intro-head'}>
                    <h3 className="cw-pv-intro-title">{only.text}</h3>
                    <p className="cw-pv-intro-hint">{only.hint}</p>
                  </div>
                );
              }
              return (
                <div key={section.key} className={sectionIndex > 0 ? 'cw-pv-prompts has-prev' : 'cw-pv-prompts'}>
                  {section.items.map((item, idx) => (
                    <div key={idx} className="cw-pv-prompt-row">
                      <h3 className="cw-pv-prompt-title">{item.text}</h3>
                      <p className="cw-pv-prompt-hint">{item.hint}</p>
                    </div>
                  ))}
                </div>
              );
            }

            const { block } = section;
            const groups = [...block.groups];
            const hasDatedGroups = block.groupBy === 'date' && groups.some(([name]) => Boolean(name));
            const bySource = block.groupBy === 'source';

            return (
              <div key={section.key} className={prev?.kind === 'tasks' ? 'cw-pv-block after-tasks' : 'cw-pv-block'}>
                {!block.count ? (
                  <p className="cw-pv-empty">
                    <Circle aria-hidden="true" size={13} strokeWidth={1.6} className="text-text-faint" />
                    <span>{t('No tasks here.')}</span>
                  </p>
                ) : hasDatedGroups ? (
                  <div>
                    {groups.map(([name, rows]) => {
                      const parts = name ? formatDateParts(name) : null;
                      return (
                        <section key={name} className="cw-pv-dated-group">
                          {name ? (
                            <h3 className="cw-pv-date-rail">
                              {parts ? (
                                <>
                                  <span>{parts.date}</span>{' '}
                                  <span className="cw-pv-weekday">{parts.weekday}</span>
                                </>
                              ) : (
                                <span>{name}</span>
                              )}
                            </h3>
                          ) : (
                            <div aria-hidden="true" className="cw-pv-date-rail" />
                          )}
                          <div className="cw-pv-rows">
                            {rows.map(row => renderTaskRow(block.status, row, false, true))}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div>
                    {groups.map(([name, rows]) => (
                      <section key={name} className={bySource ? 'cw-pv-source-group' : undefined}>
                        <div className="cw-pv-rows">
                          {rows.map((row, index) => renderTaskRow(block.status, row, bySource && index > 0, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {!onSource && (
          <footer className="cw-pv-sample">
            <span>{t('This trial uses sample tasks. Your notes are not accessed.')}</span>
            <Button variant="outline" size="sm" onClick={close}>{t('Back')}</Button>
            {onEnable && <Button size="sm" onClick={onEnable}>{t('Enable')}</Button>}
          </footer>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function usePreviewPlugins(workspace: Workspace | null, available: boolean, snapshot: () => PluginSnapshot) {
  const [installed, setInstalled] = useState<Installation[]>(() => {
    try { return restorePlugins(localStorage.getItem(storageKey)); }
    catch { return []; }
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  const revision = useRef(0);
  const scope = workspace?.localPath ? JSON.stringify([workspace.id, workspace.localPath]) : '';
  const enabled = available && scope ? installed.filter(i => i.grants.includes(scope)) : [];
  if (preview && (scope !== preview.scope || !enabled.includes(preview.installation))) setPreview(null);

  const save = (next: Installation[]) => {
    localStorage.setItem(storageKey, JSON.stringify(next));
    revision.current++;
    setPreview(null);
    setInstalled(next);
  };

  async function run(id: string) {
    const installation = enabled.find(i => command(i.plugin) === id);
    const start = snapshot();
    if (!installation || !workspace || !start.space?.local || start.space.id !== workspace.id
      || start.readiness !== 'ready' || !start.features?.modules.tasks) return;
    const ticket = ++revision.current;
    const current = () => {
      const live = snapshot();
      return ticket === revision.current && live.activation === start.activation
        && live.readiness === 'ready' && live.features === start.features && live.space?.id === workspace.id;
    };
    try {
      const sources = await listTaskSources(workspace.slug);
      if (!current()) return;
      const tasks = tasksFromSources(sources, start.features.journal);
      setPreview({ installation, scope, current, blocks: previewBlocks(installation.plugin, tasks, new Date()) });
    } catch (error) {
      if (current()) throw error;
    }
  }

  return {
    actions: enabled.map(({ plugin }): PluginAction => ({ id: command(plugin), label: plugin.entry.label, icon: pluginIcon(plugin) })),
    run,
    settings: (onPreview?: (id: string) => void) => workspace && (
      <PluginManager key={scope} name={workspace.name} scope={scope} available={available} installed={installed} save={save} onPreview={onPreview} />
    ),
    dialog: (open: (path: string, line: number, current: () => boolean) => void) => preview && (
      <PreviewDialog plugin={preview.installation.plugin} blocks={preview.blocks} close={() => setPreview(null)}
        onSource={(path, line) => open(path, line, preview.current)} />
    ),
  };
}
