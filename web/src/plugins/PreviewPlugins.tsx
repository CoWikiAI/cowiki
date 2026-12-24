import { useRef, useState } from 'react';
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
        <h3 className="settings-heading mb-0">{t('Local preview plugins')}</h3>
        <input hidden ref={input} type="file" accept=".json" aria-label={t('Choose plugin file')} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void inspect(file);
        }} />
        <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{t('Choose plugin file')}</Button>
      </div>
      <p className="my-2 text-meta text-text-tertiary">{t('Task access applies only to {name}. Replacing or uninstalling a plugin affects all Spaces on this device.', { name })}</p>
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
          <div key={plugin.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-0 flex-1 basis-36 break-all">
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
  const { t } = useI18n();
  const { plugin } = preview.installation;
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="grid-cols-1 sm:max-w-xl">
        <div className="pr-6">
          <DialogDescription className="mb-1 break-all text-meta">{plugin.id} · v{plugin.version} · {t('Read-only preview')}</DialogDescription>
          <DialogTitle className="break-words">{plugin.entry.title}</DialogTitle>
        </div>
        {preview.blocks.map((block, i) => block.type === 'heading'
          ? <h3 key={i} className="break-words border-t border-border-soft pt-3 font-medium">{block.text}</h3>
          : !block.groups.size ? <p key={i} className="text-small text-text-tertiary">{t('No tasks here.')}</p>
          : <div key={i} className="grid grid-cols-1 gap-3">
            {[...block.groups].map(([name, rows]) => (
              <section key={name}>
                {name && <h3 className="break-all text-meta font-medium text-text-tertiary">{name}</h3>}
                {rows.map(row => (
                  <button type="button" key={row.path + ':' + row.line} className="block w-full rounded-md py-1 text-left hover:bg-bg-hover"
                    onClick={() => { close(); open(row.path, row.line, preview.current); }}>
                    <span className="block break-words text-body">{row.text}</span>
                    <span className="break-all text-meta text-accent">
                      {row.date && block.groupBy !== 'date' && row.date + ' · '}{row.path} · {t('Line {line}', { line: row.line + 1 })}
                    </span>
                  </button>
                ))}
              </section>
            ))}
          </div>)}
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
