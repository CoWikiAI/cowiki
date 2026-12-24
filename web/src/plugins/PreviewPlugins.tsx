import { useRef, useState } from 'react';
import { ArrowUpRight, Circle, CircleCheck, CircleSlash, Ellipsis, Plus, Puzzle, ShieldCheck } from 'lucide-react';
import { fromDateKey } from '../lib/journal';
import type { Workspace } from '../api';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { useI18n } from '../lib/I18nContext';
import { tasksFromSources } from '../lib/tasks';
import { listTaskSources } from '../local-api';
import type { PluginAction, PluginSnapshot } from './host';
import { packageLimit, previewBlocks, previewSummary, restorePlugins, validatePlugin, type Installation, type PreviewPlugin } from './preview-plugin';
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
  if (lists.every(b => b.status === 'todo' || b.status === 'doing')) return 'See open tasks across notes';
  if (lists.every(b => b.status === 'done')) return 'Review completed tasks across notes';
  return 'View a task report across notes';
}

function PluginIcon({ plugin }: { plugin: PreviewPlugin }) {
  const calendar = plugin.entry.blocks.some(b => b.type === 'tasks' && b.completed);
  return (
    <span aria-hidden="true" className={calendar ? 'cw-pm-icon is-calendar' : 'cw-pm-icon'}>
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
        <rect x="4" y="3" width="24" height="26" rx="4" fill="var(--color-on-accent)" />
        {calendar ? (
          <>
            <path d="M4 11V7a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v4Z" fill="currentColor" />
            <path d="M10 2v4m12-4v4" stroke="var(--color-accent-ink)" strokeWidth="2" strokeLinecap="round" />
            <path d="M8 14h4v4H8zm6 0h4v4h-4zm-6 6h4v4H8zm12 0h4v4h-4z" fill="var(--color-checkbox)" />
            <path d="M20 14h4v4h-4zm-6 6h4v4h-4z" fill="currentColor" />
          </>
        ) : (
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
  const replacing = installed.some(i => i.plugin.id === candidate?.id);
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
      <div className="cw-pm-head">
        <h3 className="cw-pm-title">
          {t('Installed on this device')}
          <span className="cw-pm-count">{installed.length}</span>
        </h3>
        <input hidden ref={input} type="file" accept=".json" aria-label={t('Choose plugin file')} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void inspect(file);
        }} />
        <Button ref={add} size="sm" variant="outline" onClick={() => input.current?.click()}>
          <Plus aria-hidden="true" />
          {t('Add plugin')}
        </Button>
      </div>
      {!panel && error && <p role="alert" className="cw-pm-alert">{error}</p>}
      {candidate && (
        <div className="cw-pm-candidate">
          <p className="cw-pm-name">{candidate.entry.title}</p>
          <p className="cw-pm-sub">{t(description(candidate))}</p>
          <p className="cw-pm-candidate-meta">
            <span className="break-all">{candidate.id}</span>
            <span>v{candidate.version}</span>
            <span className="cw-pm-perm-chip">tasks.read</span>
          </p>
          {replacing && (
            <p className="cw-pm-replace-warn">
              {t('Replacing this plugin clears its access in every Space on this device.')}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => commit([...installed.filter(i => i.plugin.id !== candidate.id), { plugin: candidate, grants: [] }])}>
              {replacing ? t('Replace and revoke all grants') : t('Install without enabling')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCandidate(null)}>{t('Cancel')}</Button>
          </div>
        </div>
      )}
      {!available && installed.length > 0 && (
        <p className="cw-pm-notice">{t('Turn on Tasks to run preview plugins.')}</p>
      )}
      {!installed.length && !candidate && (
        <div className="cw-pm-empty">
          <div aria-hidden="true" className="cw-pm-empty-mark">
            <Puzzle size={18} strokeWidth={1.6} />
          </div>
          <p className="m-0">{t('Choose a local JSON file to install your first plugin.')}</p>
        </div>
      )}
      {installed.map(item => {
        const { plugin, grants } = item;
        const on = grants.includes(scope);
        const title = plugin.entry.title;
        const label = installed.some(i => i !== item && i.plugin.entry.title === title) ? title + ' · ' + plugin.id : title;
        return (
          <div key={plugin.id} className="cw-pm-item">
            <button type="button" className="cw-pm-info" aria-haspopup="dialog" onClick={e => show(item, 'details', e.currentTarget)}>
              <PluginIcon plugin={plugin} />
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
            <DialogTitle ref={panelTitle} tabIndex={-1} className="flex min-w-0 items-center gap-3 pr-5 text-lead leading-6 outline-none">
              <PluginIcon plugin={selected} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{selected.entry.title}</span>
            </DialogTitle>
            <DialogDescription className="text-small leading-5 text-text-secondary [overflow-wrap:anywhere]">
              {panel.kind === 'remove' ? t('Remove {id} from every Space on this device?', { id: selected.id })
                : panel.kind === 'enable' ? permission
                : t('Sidebar command: {label}', { label: selected.entry.label })}
            </DialogDescription>
            {panel.kind !== 'remove' && (
              <p className="break-all font-mono text-meta text-text-nav">{selected.id} · v{selected.version}</p>
            )}
            {panel.kind === 'details' && (
              <p className="cw-pm-access">
                <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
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
                  {access && available && onPreview && (
                    <Button variant="outline" size="sm" onClick={() => onPreview(command(selected))}>{t('Open preview')}</Button>
                  )}
                  <Button size="sm" disabled={!canEnable && !access} onClick={() => access
                    ? setAccess(panel.item, false) : setPanel({ ...panel, kind: 'enable' })}>
                    {access ? t('Disable') : t('Enable')}
                  </Button>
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
    </section>
  );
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

function PreviewDialog({ preview, close, open }: {
  preview: Preview;
  close: () => void;
  open: (path: string, line: number, current: () => boolean) => void;
}) {
  const { t, intl } = useI18n();
  const { installation: { plugin }, blocks } = preview;
  const title = useRef<HTMLHeadingElement>(null);
  const summary = previewSummary(blocks);
  const sections = groupBlocksForRender(blocks);
  const calendar = new Intl.DateTimeFormat(intl, { year: 'numeric', month: 'short', day: 'numeric' });
  const datePart = new Intl.DateTimeFormat(intl, { month: 'short', day: 'numeric' });
  const weekdayPart = new Intl.DateTimeFormat(intl, { weekday: 'short' });

  const formatDateParts = (key: string) => {
    const date = fromDateKey(key);
    return date ? { date: datePart.format(date), weekday: weekdayPart.format(date) } : null;
  };

  const renderTaskRow = (
    block: PreviewTaskBlock,
    row: { text: string; path: string; line: number; date: string | null },
    index: number,
    dated: boolean,
  ) => {
    const inlineDate = row.date && !dated ? formatDateParts(row.date)?.date ?? row.date : null;
    return (
      <button
        type="button"
        key={row.path + ':' + row.line}
        data-source
        className={block.status === 'cancelled' ? 'cw-pv-row is-cancelled' : 'cw-pv-row'}
        onClick={() => { close(); open(row.path, row.line, preview.current); }}
      >
        <span aria-hidden="true" className="cw-pv-status">
          {block.status === 'done' ? <CircleCheck size={15} strokeWidth={1.75} className="text-green" />
            : block.status === 'doing' ? <span className="cw-pv-doing-dot" />
            : block.status === 'cancelled' ? <CircleSlash size={14} strokeWidth={1.6} className="text-text-faint" />
            : <Circle size={14} strokeWidth={1.6} className="cw-pv-todo-icon" />}
        </span>
        <span className="cw-pv-task-text">{row.text}</span>
        <span className="cw-pv-source">
          <span className={block.groupBy === 'source' && index > 0 ? 'sr-only' : 'cw-pv-path'} title={row.path}>
            {row.path}
          </span>
          <span className="cw-pv-line">{t('Line {line}', { line: row.line + 1 })}</span>
          {inlineDate && <span className="cw-pv-inline-date">{inlineDate}</span>}
          <ArrowUpRight aria-hidden="true" size={12} strokeWidth={1.75} className="cw-pv-jump" />
        </span>
      </button>
    );
  };

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent
        className="cw-pv-dialog top-1/2 flex max-h-[84vh] -translate-y-1/2 flex-col gap-0 overflow-hidden p-0 sm:max-w-[660px]"
        onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}
        onKeyDown={event => {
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
        <header className="cw-pv-header">
          <PluginIcon plugin={plugin} />
          <div className="min-w-0">
            <DialogTitle ref={title} tabIndex={-1} className="cw-pv-title text-title">
              {plugin.entry.title}
            </DialogTitle>
            <DialogDescription className="cw-pv-summary">
              <span>{summary.range ? calendar.formatRange(summary.range[0], summary.range[1])
                : summary.notes === 1 ? t('1 note') : t('{count} notes', { count: summary.notes })}</span>
              <span aria-hidden="true">·</span>
              <span>{summary.range
                ? summary.count === 1 ? t('1 task completed') : t('{count} tasks completed', { count: summary.count })
                : summary.count === 1 ? t('1 task') : t('{count} tasks', { count: summary.count })}</span>
            </DialogDescription>
          </div>
          <span className="cw-pv-readonly">{t('Read-only preview')}</span>
        </header>

        <div className="cw-pv-body">
          {sections.map((section, sectionIndex) => {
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
                            {rows.map((row, index) => renderTaskRow(block, row, index, true))}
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
                          {rows.map((row, index) => renderTaskRow(block, row, index, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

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
    actions: enabled.map(({ plugin }): PluginAction => ({ id: command(plugin), label: plugin.entry.label, icon: 'file' })),
    run,
    settings: (onPreview?: (id: string) => void) => workspace && (
      <PluginManager key={scope} name={workspace.name} scope={scope} available={available} installed={installed} save={save} onPreview={onPreview} />
    ),
    dialog: (open: Parameters<typeof PreviewDialog>[0]['open']) => preview && <PreviewDialog preview={preview} close={() => setPreview(null)} open={open} />,
  };
}
