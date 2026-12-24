import { useRef, useState } from 'react';
import { ArrowUpRight, CalendarDays, CircleCheck, CircleDashed, Eye, FileText, FileUp, Puzzle } from 'lucide-react';
import { fromDateKey } from '../lib/journal';
import type { Workspace } from '../api';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { useI18n } from '../lib/I18nContext';
import { tasksFromSources } from '../lib/tasks';
import { listTaskSources } from '../local-api';
import type { PluginAction, PluginSnapshot } from './host';
import { packageLimit, previewBlocks, restorePlugins, validatePlugin, type Installation, type PreviewPlugin } from './preview-plugin';

const storageKey = 'cowiki.previewPlugins.v0';
const command = (p: PreviewPlugin) => p.id + ':' + p.entry.id;

function PluginManager({ installed, scope, name, save, available }: {
  name: string;
  installed: Installation[];
  scope: string;
  save: (next: Installation[]) => void;
  available: boolean;
}) {
  const { t, tl } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [candidate, setCandidate] = useState<PreviewPlugin | null>(null);
  const [error, setError] = useState('');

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
      setCandidate(null);
      setError('');
    } catch {
      setError(t('Could not save plugins on this device.'));
    }
  }

  return (
    <section className="settings-section is-first">
      <div className="flex items-center justify-between gap-2">
        <h3 className="settings-heading mb-0">{t('Preview plugins')}</h3>
        <input hidden ref={input} type="file" accept=".json" aria-label={t('Choose plugin file')} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void inspect(file);
        }} />
        <Button size="sm" variant="outline" onClick={() => input.current?.click()}><FileUp className="size-3.5" />{t('Choose plugin file')}</Button>
      </div>
      <p className="mt-2 mb-5 text-small leading-relaxed text-text-tertiary">{t('Task access applies only to {name}. Replacing or uninstalling a plugin affects all Spaces on this device.', { name })}</p>
      {error && <p role="alert" className="text-small text-red">{error}</p>}
      {candidate && (
        <div className="my-2 rounded-lg border border-border bg-bg-secondary p-3 text-small">
          <p className="break-all font-medium">{candidate.entry.label}</p>
          <p className="mb-2 break-all text-meta text-text-tertiary">{candidate.id} · v{candidate.version} · tasks.read</p>
          <Button size="sm" onClick={() => commit([...installed.filter(i => i.plugin.id !== candidate.id), { plugin: candidate, grants: [] }])}>
            {installed.some(i => i.plugin.id === candidate.id) ? t('Replace and revoke all grants') : t('Install without enabling')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCandidate(null)}>{t('Cancel')}</Button>
        </div>
      )}
      {!available && installed.length > 0 && <p className="text-meta text-text-tertiary">{t('Turn on Tasks to run preview plugins.')}</p>}
      {installed.map(({ plugin, grants }) => {
        const on = grants.includes(scope);
        return (
          <div key={plugin.id} className="flex flex-wrap items-center gap-2 border-t border-border-soft py-4">
            <span className="mr-1 grid size-9 place-items-center rounded-lg bg-bg-secondary text-text-secondary"><Puzzle size={17} /></span>
            <div className="min-w-0 flex-1 basis-32 break-all">
              <p className="text-small font-medium">{plugin.entry.label}</p>
              <p className="text-meta text-text-tertiary">{plugin.id} · v{plugin.version}</p>
            </div>
            <Button size="sm" variant="outline" disabled={!available && !on} onClick={() => commit(installed.map(i =>
              i.plugin !== plugin ? i : { plugin, grants: on ? grants.filter(g => g !== scope) : [...grants, scope] }
            ))}>{on ? t('Disable') : t('Allow task reading and enable')}</Button>
            <Button size="sm" variant="ghost" onClick={() => commit(installed.filter(i => i.plugin !== plugin))}>{t('Uninstall')}</Button>
          </div>
        );
      })}
    </section>
  );
}

interface Preview {
  installation: Installation;
  scope: string;
  blocks: ReturnType<typeof previewBlocks>;
  current: () => boolean;
}

function PreviewDialog({ preview, close, open }: {
  preview: Preview;
  close: () => void;
  open: (path: string, line: number, current: () => boolean) => void;
}) {
  const { t, intl } = useI18n();
  const { installation: { plugin }, blocks } = preview;
  const lists = blocks.filter(block => block.type === 'tasks');
  const summary = lists.length === 1 && lists[0].range ? lists[0] : null;
  const calendar = new Intl.DateTimeFormat(intl, { year: 'numeric', month: 'short', day: 'numeric' });
  const dayLabel = new Intl.DateTimeFormat(intl, { month: 'short', day: 'numeric', weekday: 'short' });
  const day = (key: string) => {
    const date = fromDateKey(key);
    return date ? dayLabel.format(date) : key;
  };
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="top-1/2 max-h-[85vh] -translate-y-1/2 grid-cols-1 gap-0 p-0 sm:max-w-[610px]">
        <header className="px-7 pt-6 pr-12 pb-5">
          <DialogTitle className="break-words font-serif text-title leading-tight">{plugin.entry.title}</DialogTitle>
          {summary?.range && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-small text-text-tertiary">
              <CalendarDays size={14} />
              {calendar.formatRange(summary.range[0], summary.range[1])}
              <span aria-hidden>·</span>
              {summary.count === 1 ? t('1 task completed') : t('{count} tasks completed', { count: summary.count })}
            </div>
          )}
        </header>
        <div className="mx-7 grid gap-x-5 gap-y-4 border-t border-border-soft pt-4 pb-6 sm:grid-cols-3">
          {blocks.map((block, i) => block.type === 'heading'
            ? <div key={i} className={block.hint ? "min-w-0 break-words" : "col-span-full min-w-0 break-words"}>
                <h3 className="text-body font-semibold">{block.text}</h3>
                {block.hint && <p className="mt-1 text-small leading-relaxed text-text-tertiary">{block.hint}</p>}
              </div>
            : <div key={i} className="col-span-full space-y-3 not-last:border-b not-last:border-border-soft not-last:pb-4">
              {!block.count && <p className="py-3 text-small text-text-tertiary">{t('No tasks here.')}</p>}
              {[...block.groups].map(([name, rows]) => (
                <section key={name} className="flex flex-col gap-x-4 sm:flex-row">
                  {name && <h3 className="shrink-0 truncate pt-1 text-meta font-medium text-text-secondary sm:w-28" title={name}>
                    {block.groupBy === 'date' ? day(name) : name}
                  </h3>}
                  <div className="min-w-0 flex-1 space-y-2">
                    {rows.map(row => (
                      <button type="button" key={row.path + ':' + row.line}
                        className="group -mx-2 flex w-[calc(100%+16px)] items-start gap-2.5 rounded-lg px-2 py-1 text-left hover:bg-bg-hover"
                        onClick={() => { close(); open(row.path, row.line, preview.current); }}>
                        {block.status === 'done'
                          ? <CircleCheck aria-hidden size={16} className="mt-0.5 shrink-0 text-green" />
                          : <CircleDashed aria-hidden size={16} className="mt-0.5 shrink-0 text-text-tertiary" />}
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-body font-medium leading-5">{row.text}</span>
                          <span className="mt-1 flex items-center gap-1.5 text-meta text-text-tertiary group-hover:text-accent">
                            {block.groupBy !== 'source' && <><FileText size={12} /><span className="truncate">{row.path}</span><span>·</span></>}
                            {row.date && block.groupBy !== 'date' && <>{day(row.date)}<span>·</span></>}
                            {t('Line {line}', { line: row.line + 1 })}<ArrowUpRight size={13} />
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>)}
        </div>
        <DialogDescription className="flex items-center gap-2 border-t border-border-soft bg-bg-secondary px-7 py-3 text-meta text-text-tertiary">
          <Puzzle size={14} /><span className="truncate">{plugin.id} · v{plugin.version}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5"><Eye size={14} />{t('Read-only preview')}</span>
        </DialogDescription>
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
    settings: workspace && <PluginManager key={scope} name={workspace.name} scope={scope} available={available} installed={installed} save={save} />,
    dialog: (open: Parameters<typeof PreviewDialog>[0]['open']) => preview && <PreviewDialog preview={preview} close={() => setPreview(null)} open={open} />,
  };
}
