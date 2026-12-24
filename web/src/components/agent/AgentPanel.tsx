import {
  Bot,
  GitBranch,
  GitCompare,
  History,
  LoaderCircle,
  LogIn,
  MoreHorizontal,
  PanelRight,
  Plus,
  RefreshCw,
  TriangleAlert,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { agentApi } from '@/agent-api';
import { createLocalAgentChange } from '@/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InlineFeedback } from '@/components/ui/inline-feedback';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { agentDefinition, SUPPORTED_AGENTS, supportsFullAccess, type AgentKind } from '@/lib/agents';
import type { TranslationKey } from '@/lib/i18n';
import { useI18n } from '@/lib/I18nContext';
import {
  canResume,
  canSend,
  compactModelName,
  isBusy,
  shortVersion,
  statusLabel,
  type AgentMode,
  type AgentSnapshot,
  type ModelOption,
  type NativeReadiness,
} from '@/lib/agent-session';
import { APP_HEADER_HEIGHT } from '@/lib/design';
import { cn } from '@/lib/utils';

import { AgentApprovalCard } from './AgentApprovalCard';
import { AgentComposer } from './AgentComposer';
import { AgentSessionList, AgentSessionRow } from './AgentSessionList';
import { ModelPicker } from './ModelPicker';
import { AgentTranscript } from './AgentTranscript';
import { useAgentSessions, useNativeReadiness, type ProbeState } from './useAgentSessions';

export type AgentPanelOpenRequest =
  | {
    requestId: string;
    kind: 'new-change';
    agent: AgentKind;
    title: string;
    initialTask?: string;
  }
  | {
    requestId: string;
    kind: 'existing-change';
    agent: AgentKind;
    changeId: string;
    worktreePath: string;
  };

type Feedback = { title: string; description?: string; details?: string; tone?: 'error' | 'warning' | 'neutral' };

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

// Requests are handled once per app run, whichever Space panel sees them.
const handledRequests = new Set<string>();

const agentName = (agent: AgentKind) => agentDefinition(agent).displayName;
const agentIsIsolated = (agent: AgentKind) => agentDefinition(agent).isolated;

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function titleFor(text: string, fallback: string): string {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || fallback;
}

export function readinessFeedback(agent: AgentKind, readiness: NativeReadiness, t: Translate): Feedback | null {
  const name = agentName(agent);
  switch (readiness.status) {
    case 'available':
      return null;
    case 'signedOut':
      return { title: t('{name} is not signed in', { name }), description: readiness.canSignIn ? t('Sign in, then send your message.') : readiness.message ?? undefined, tone: 'warning' };
    case 'notInstalled':
      return {
        title: t('{name} isn’t available', { name }),
        description: t('Install {name} or add it to PATH, then check again.', { name }),
        details: readiness.message ?? undefined,
      };
    case 'incompatible':
      return { title: t('{name} can’t run in the sidebar', { name }), description: readiness.message ?? undefined, details: readiness.detail ?? undefined };
    case 'unsupported':
      return { title: t('{name} isn’t supported in the sidebar yet', { name }), description: t('Choose another Agent.'), tone: 'neutral' };
    case 'broken':
      return { title: t('{name} needs attention', { name }), description: readiness.message ?? undefined, details: readiness.detail ?? undefined };
  }
}

function StatusPill({ snapshot, t }: { snapshot: AgentSnapshot; t: Translate }) {
  const busy = isBusy(snapshot.status);
  // A ready session needs no label; only states worth noticing show.
  if (snapshot.status === 'idle' && !snapshot.closed) return null;
  const tone = snapshot.closed
    ? 'text-text-tertiary'
    : snapshot.status === 'waiting'
      ? 'text-amber'
      : snapshot.status === 'failed' || snapshot.status === 'interrupted'
        ? 'text-red'
        : busy
          ? 'text-accent'
          : 'text-text-tertiary';
  return (
    <span className={cn('flex shrink-0 items-center gap-1.5 px-1 text-caption font-medium', tone)} role="status">
      {busy
        ? <LoaderCircle className="size-3 animate-spin" aria-hidden />
        : <span className="size-1.5 rounded-full bg-current" aria-hidden />}
      {statusLabel(snapshot, t)}
    </span>
  );
}

function ReadinessLine({ agent, state, onCheck, onSignIn, onCancelSignIn, t }: {
  agent: AgentKind;
  state: ProbeState;
  onCheck: () => void;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  t: Translate;
}) {
  if (state.phase !== 'settled' || !state.readiness) {
    return (
      <p className="flex items-center gap-1.5 text-meta text-text-tertiary">
        <LoaderCircle className="size-3 animate-spin" aria-hidden /> {t('Checking {name}…', { name: agentName(agent) })}
      </p>
    );
  }
  const readiness = state.readiness;
  const feedback = readinessFeedback(agent, readiness, t);
  if (!feedback) {
    const version = shortVersion(readiness.version);
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-meta text-text-tertiary" title={readiness.version ?? undefined}>
        <span className="size-1.5 shrink-0 rounded-full bg-green" aria-hidden />
        <span className="truncate">
          {[t('{name} is ready', { name: `${agentName(agent)}${version ? ` ${version}` : ''}` }), readiness.account].filter(Boolean).join(' · ')}
        </span>
      </p>
    );
  }
  return (
    <InlineFeedback
      compact
      tone={feedback.tone ?? 'error'}
      title={feedback.title}
      description={state.loginMessage ?? feedback.description}
      details={feedback.details}
      action={(
        <div className="flex gap-1">
          {readiness.status === 'signedOut' && readiness.canSignIn && (
            state.signingIn ? (
              <Button size="xs" variant="outline" onClick={onCancelSignIn}>{t('Cancel sign-in')}</Button>
            ) : (
              <Button size="xs" variant="outline" onClick={onSignIn}><LogIn /> {t('Sign in')}</Button>
            )
          )}
          <Button size="xs" variant="outline" onClick={onCheck}>{t('Check again')}</Button>
        </div>
      )}
    />
  );
}

const RECENT_ON_NEW = 5;

/** A remembered model only counts while the Agent still lists it. */
function listedModel(models: readonly ModelOption[] | undefined, model: string | null | undefined): string | null {
  return model && models?.some((option) => option.id === model) ? model : null;
}
/** A closed Agent Change keeps showing the model it ran with. Agent ids such
 * as DeepSeek Harness's config-option value are opaque, so prefer the label
 * the Agent listed for that id. */
function ClosedModelLabel({ models, model }: { models: readonly ModelOption[]; model: string }) {
  return (
    <span className="min-w-0 truncate">
      {compactModelName(models.find((option) => option.id === model)?.name ?? model)}
    </span>
  );
}

/** Blocking opt-in for DSH's danger-full-access mode. The confirm button stays
 * disabled until the person ticks the acknowledgment; closing resets it. */
function FullAccessDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const [acknowledged, setAcknowledged] = useState(false);
  const risks = [
    'It can read or modify files outside the workspace, run local commands (including shell), and access the network, depending on DSH policy.',
    'CoWiki will not receive or show per-action approval prompts, so it cannot stop an action before it runs.',
    'It may also write outside the Agent Change worktree; the worktree is a review boundary, not a security sandbox.',
    'Current Draft becomes available. Edits go directly to your real files with no diff review or merge step.',
    'Some effects may be irreversible. Commit or back up your Space first and use full access only in trusted workspaces.',
    'This choice applies to this session only. New sessions start in Standard and require confirmation again.',
  ] as const;
  const changeOpen = (next: boolean) => {
    if (!next) setAcknowledged(false);
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className="size-4 shrink-0 text-red" aria-hidden />
            {t('Enable full access for DeepSeek Harness?')}
          </DialogTitle>
          <DialogDescription>
            {t('For this session, DeepSeek Harness will run in the DSH danger-full-access mode. Read the risks before continuing.')}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-text-secondary">
          {risks.map((risk) => <li key={risk}>{t(risk)}</li>)}
        </ul>
        <label className="flex items-start gap-2 rounded-md border border-red/20 bg-bg-secondary p-2.5 text-xs leading-relaxed text-text">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            className="mt-0.5 size-4 shrink-0"
          />
          <span>{t('I understand the risks and want to enable full access for this session.')}</span>
        </label>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => changeOpen(false)}>{t('Cancel')}</Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!acknowledged}
            onClick={() => {
              setAcknowledged(false);
              onConfirm();
            }}
          >
            {t('Enable full access')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AgentPanel({
  spaceSlug,
  defaultAgent,
  agentModels,
  onAgentUsed,
  openRequest,
  onOpenRequestHandled,
  onClose,
  onOpenChanges,
  className,
}: {
  spaceSlug: string;
  /** The Agent new sessions start with (the one used last). */
  defaultAgent: AgentKind;
  /** The model last picked for each Agent. */
  agentModels?: Partial<Record<AgentKind, string>>;
  /** A session started or switched model: remember the choice. */
  onAgentUsed?: (agent: AgentKind, model: string | null) => void;
  openRequest?: AgentPanelOpenRequest | null;
  onOpenRequestHandled?: (requestId: string) => void;
  onClose?: () => void;
  onOpenChanges?: (changeId: string) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const { sessions, ordered, ready, error: listError, forget } = useAgentSessions(spaceSlug);
  const readiness = useNativeReadiness();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composingNew, setComposingNew] = useState(false);
  const [draftAgent, setDraftAgent] = useState<AgentKind>(defaultAgent);
  const [draftMode, setDraftMode] = useState<AgentMode>(() => (
    agentIsIsolated(defaultAgent) ? 'background' : 'live'
  ));
  const [fullAccess, setFullAccess] = useState(false);
  const [fullAccessDialogOpen, setFullAccessDialogOpen] = useState(false);
  const [pendingLiveAfterFullAccess, setPendingLiveAfterFullAccess] = useState(false);
  const [draftModel, setDraftModel] = useState<string | null>(() => agentModels?.[defaultAgent] ?? null);
  const lastDefaultAgent = useRef<AgentKind>(defaultAgent);
  useEffect(() => {
    if (lastDefaultAgent.current === defaultAgent) return;
    lastDefaultAgent.current = defaultAgent;
    setDraftAgent(defaultAgent);
    setDraftMode(agentIsIsolated(defaultAgent) ? 'background' : 'live');
    setFullAccess(false);
    setFullAccessDialogOpen(false);
    setPendingLiveAfterFullAccess(false);
    setDraftModel(agentModels?.[defaultAgent] ?? null);
  }, [agentModels, defaultAgent]);
  const [showHistory, setShowHistory] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const busyRef = useRef(false);

  const shownId = selectedId && sessions.has(selectedId)
    ? selectedId
    : composingNew
      ? null
      : ordered[0]?.sessionId ?? null;
  const active = shownId ? sessions.get(shownId) ?? null : null;
  const draftState = readiness.stateFor(draftAgent);
  const draftModels = draftState.readiness?.models ?? [];
  const chosenDraftModel = listedModel(draftModels, draftModel);
  const activeState = active ? readiness.stateFor(active.provider) : null;
  const activeModels = activeState?.readiness?.models ?? [];

  useEffect(() => {
    if (!active && draftState.phase === 'idle') void readiness.check(draftAgent);
  }, [active, draftAgent, draftState.phase, readiness]);

  // The model list of the open session's Agent comes from its own check.
  useEffect(() => {
    if (active && activeState?.phase === 'idle') void readiness.check(active.provider);
  }, [active, activeState?.phase, readiness]);

  const guard = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusyAction(true);
    setFeedback(null);
    try {
      return await work();
    } catch (cause) {
      setFeedback({ title: t('The Agent could not continue'), description: errorText(cause) });
      return undefined;
    } finally {
      busyRef.current = false;
      setBusyAction(false);
    }
  }, [t]);

  /** Creates a session (and its Agent Change for background work). */
  const createSession = useCallback(async (
    agent: AgentKind,
    mode: AgentMode,
    title: string,
    changeId?: string,
    pick?: string | null,
    requestedFullAccess = false,
  ): Promise<AgentSnapshot | null> => {
    const state = await readiness.check(agent);
    const problem = readinessFeedback(agent, state, t);
    if (problem) {
      setFeedback(problem);
      return null;
    }
    const model = listedModel(state.models, pick === undefined ? agentModels?.[agent] : pick);
    // Isolation-required Agents only leave the Agent Change for the Current
    // Draft when the person explicitly confirmed high-risk full access.
    const useFullAccess = supportsFullAccess(agent) && requestedFullAccess;
    const effectiveMode: AgentMode = agentIsIsolated(agent) && !useFullAccess ? 'background' : mode;
    let boundChange = changeId ?? null;
    if (effectiveMode === 'background' && !boundChange) {
      const change = await createLocalAgentChange(spaceSlug, title, agentName(agent));
      boundChange = change.id;
    }
    const snapshot = await agentApi.create({
      spaceSlug,
      mode: effectiveMode,
      changeId: boundChange,
      agent,
      title,
      model,
      fullAccess: useFullAccess,
    });
    // The acknowledgment belongs to the session just created. Consume it as
    // soon as creation succeeds so every new-session entry starts from
    // Standard + New Agent Change; existing sessions keep their own
    // snapshot.fullAccess marker. A later new session must confirm again.
    setFullAccess(false);
    setPendingLiveAfterFullAccess(false);
    setFullAccessDialogOpen(false);
    if (agentIsIsolated(agent)) setDraftMode('background');
    setSelectedId(snapshot.sessionId);
    setComposingNew(false);
    setShowHistory(false);
    return snapshot;
  }, [agentModels, readiness, spaceSlug, t]);

  const startTask = useCallback(async (text: string) => {
    const done = await guard(async () => {
      const snapshot = await createSession(draftAgent, draftMode, titleFor(text, t('New session')), undefined, chosenDraftModel, fullAccess);
      if (!snapshot) return false;
      onAgentUsed?.(draftAgent, chosenDraftModel);
      await agentApi.send(snapshot.sessionId, text);
      return true;
    });
    return done === true;
  }, [chosenDraftModel, createSession, draftAgent, draftMode, fullAccess, guard, onAgentUsed, t]);

  const sendToActive = useCallback(async (text: string) => {
    if (!active) return false;
    const sessionId = active.sessionId;
    const done = await guard(async () => {
      await agentApi.send(sessionId, text);
      return true;
    });
    return done === true;
  }, [active, guard]);

  // Ingest and Review open the panel with a request; each is handled once.
  useEffect(() => {
    if (!openRequest || !ready) return;
    if (handledRequests.has(openRequest.requestId)) {
      onOpenRequestHandled?.(openRequest.requestId);
      return;
    }
    const request = openRequest;
    const task = window.setTimeout(() => {
      if (handledRequests.has(request.requestId)) return;
      handledRequests.add(request.requestId);
      void (async () => {
        try {
          if (request.kind === 'existing-change') {
            const existing = ordered.find((session) => session.changeId === request.changeId && !session.closed);
            if (existing) {
              setSelectedId(existing.sessionId);
              setComposingNew(false);
              setShowHistory(false);
              return;
            }
            await guard(async () => {
              await createSession(request.agent, 'background', t('Continue Agent Change'), request.changeId);
            });
            return;
          }
          await guard(async () => {
            const snapshot = await createSession(request.agent, 'background', request.title);
            if (snapshot && request.initialTask) await agentApi.send(snapshot.sessionId, request.initialTask);
          });
        } finally {
          onOpenRequestHandled?.(request.requestId);
        }
      })();
    }, 0);
    return () => window.clearTimeout(task);
  }, [createSession, guard, onOpenRequestHandled, openRequest, ordered, ready, t]);

  const answer = async (approvalId: string, decision: 'allow' | 'deny') => {
    if (!active) return;
    try {
      await agentApi.answer(active.sessionId, approvalId, decision);
    } catch (cause) {
      setFeedback({ title: t('The approval was not applied'), description: errorText(cause) });
    }
  };

  const stop = () => {
    if (!active) return;
    void agentApi.stop(active.sessionId).catch((cause) => setFeedback({ title: t('Stop failed'), description: errorText(cause) }));
  };

  const changeModel = (model: string) => {
    if (!active) return;
    const { sessionId, provider } = active;
    void agentApi.setModel(sessionId, model)
      .then(() => onAgentUsed?.(provider, model))
      .catch((cause) => setFeedback({ title: t('The model was not changed'), description: errorText(cause) }));
  };

  const openSession = (sessionId: string) => {
    setSelectedId(sessionId);
    setComposingNew(false);
    setShowHistory(false);
    setFeedback(null);
  };

  const resume = () => {
    if (!active) return;
    void agentApi.resume(active.sessionId).catch((cause) => setFeedback({ title: t('Could not continue'), description: errorText(cause) }));
  };

  const removeActive = () => {
    if (!active) return;
    const sessionId = active.sessionId;
    void agentApi.remove(sessionId)
      .then(() => {
        forget(sessionId);
        setSelectedId(null);
      })
      .catch((cause) => setFeedback({ title: t('Could not remove the session'), description: errorText(cause) }));
  };

  const newSession = (mode: AgentMode) => {
    // Every new-session entry starts in Standard + New Agent Change for
    // isolation-required Agents; high-risk full access is never carried over
    // from a previous session or an unused draft confirmation.
    setFullAccess(false);
    setPendingLiveAfterFullAccess(false);
    setFullAccessDialogOpen(false);
    setDraftMode(agentIsIsolated(draftAgent) ? 'background' : mode);
    setSelectedId(null);
    setComposingNew(true);
    setShowHistory(false);
    setFeedback(null);
  };

  const disableFullAccess = () => {
    setFullAccess(false);
    setPendingLiveAfterFullAccess(false);
    // Current Draft for DSH is only reachable with full access.
    if (agentIsIsolated(draftAgent) && draftMode === 'live') setDraftMode('background');
  };

  /** Selecting Current Draft for Standard DSH starts the full-access opt-in
   * instead of silently doing nothing; confirming selects Current Draft. */
  const chooseDraftMode = (mode: AgentMode) => {
    if (mode === 'live' && agentIsIsolated(draftAgent) && !fullAccess) {
      setPendingLiveAfterFullAccess(true);
      setFullAccessDialogOpen(true);
      return;
    }
    setDraftMode(mode);
  };

  const enableFullAccess = () => {
    setFullAccess(true);
    if (pendingLiveAfterFullAccess) setDraftMode('live');
    setPendingLiveAfterFullAccess(false);
    setFullAccessDialogOpen(false);
  };

  const activeBusy = active ? isBusy(active.status) : false;
  const recent = ordered.slice(0, RECENT_ON_NEW);


  return (
    <aside className={cn('flex h-full min-w-0 flex-col border-l border-border bg-bg', className)} aria-label={t('Agent')}>
      <header
        className="flex shrink-0 items-center gap-1 border-b border-border bg-bg-secondary pl-2 pr-1"
        style={{ height: APP_HEADER_HEIGHT, minHeight: APP_HEADER_HEIGHT }}
      >
        <h2 className="min-w-0 flex-1 truncate px-1.5 text-small font-semibold text-text" title={showHistory ? undefined : active?.title}>
          {showHistory ? t('Sessions') : active ? active.title : t('New session')}
        </h2>
        {active && !showHistory && <StatusPill snapshot={active} t={t} />}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={cn('text-text-tertiary', showHistory && 'bg-bg-hover text-text')}
          aria-label={t('Session history')}
          aria-pressed={showHistory}
          title={t('Session history')}
          onClick={() => setShowHistory((open) => !open)}
        >
          <History />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" className="text-text-tertiary" aria-label={t('New session')} title={t('New session')} onClick={() => newSession(agentIsIsolated(draftAgent) ? 'background' : 'live')}>
          <Plus />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" className="text-text-tertiary" aria-label={t('Agent options')}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {!agentIsIsolated(draftAgent) && (
              <DropdownMenuItem onSelect={() => newSession('live')}><Bot /> {t('New session in Current Draft')}</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => newSession('background')}><GitBranch /> {t('New Agent Change')}</DropdownMenuItem>
            {active?.changeId && onOpenChanges && (
              <DropdownMenuItem onSelect={() => onOpenChanges(active.changeId!)}><GitCompare /> {t('View changes')}</DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void readiness.check(active?.provider ?? draftAgent, true)}>
              <RefreshCw /> {t('Check {name} again', { name: agentName(active?.provider ?? draftAgent) })}
            </DropdownMenuItem>
            {active && (
              <DropdownMenuItem disabled={activeBusy} onSelect={removeActive}><Trash2 /> {t('Remove from history')}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {onClose && (
          <Button type="button" variant="ghost" size="icon-xs" className="text-text-tertiary" aria-label={t('Close agent panel')} title={t('Close the Agent sidebar')} onClick={onClose}>
            <PanelRight />
          </Button>
        )}
      </header>

      {listError && (
        <InlineFeedback compact className="m-2" title={t('Agent sessions could not be loaded')} description={listError} />
      )}

      {showHistory ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
          <AgentSessionList sessions={ordered} activeId={active?.sessionId ?? null} onOpen={openSession} />
        </div>
      ) : active ? (
        <>
          <AgentTranscript snapshot={active} />
          <div className="shrink-0 space-y-2 px-3 empty:hidden">
            {active.fullAccess && (
              <InlineFeedback
                compact
                tone="warning"
                title={t('Full access is on')}
                description={t('DeepSeek Harness can run local commands and access files outside the workspace without asking for approval.')}
                className="mt-2"
              />
            )}
            {active.error && (
              <InlineFeedback compact title={t('The Agent stopped with an error')} details={active.error} className="mt-2" />
            )}
            {active.notice && !active.error && (
              <InlineFeedback compact tone="neutral" title={active.notice} className="mt-2" />
            )}
            {feedback && (
              <InlineFeedback compact tone={feedback.tone ?? 'error'} title={feedback.title} description={feedback.description} details={feedback.details} className="mt-2" />
            )}
            {active.approvals.map((approval) => (
              <AgentApprovalCard key={approval.id} approval={approval} onAnswer={(decision) => answer(approval.id, decision)} />
            ))}
          </div>
          <AgentComposer
            key={active.sessionId}
            placeholder={t('Ask {agent}…', { agent: agentName(active.provider) })}
            disabledReason={active.closed ? t('This Agent Change is closed. Start a new session to keep working.') : null}
            busy={activeBusy || busyAction}
            stopping={active.status === 'stopping'}
            resumable={canResume(active)}
            meta={(
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-text-secondary">{agentName(active.provider)}</span>
                {active.closed ? (
                  active.model && <ClosedModelLabel models={activeModels} model={active.model} />
                ) : (
                  <ModelPicker models={activeModels} value={active.requestedModel ?? null} reported={active.model} onChange={changeModel} />
                )}
                {active.fullAccess && (
                  <span className="shrink-0 rounded-sm bg-red-soft px-1.5 py-0.5 text-caption font-medium text-red ring-1 ring-inset ring-red/20">
                    {t('Full access')}
                  </span>
                )}
                <span aria-hidden>·</span>
                <span className="shrink-0">{active.mode === 'background' ? t('Agent Change') : t('Current Draft')}</span>
                {active.changeId && onOpenChanges && (
                  <button type="button" className="shrink-0 text-accent hover:underline" onClick={() => onOpenChanges(active.changeId!)}>
                    {t('View changes')}
                  </button>
                )}
              </span>
            )}
            onSend={(text) => (canSend(active) ? sendToActive(text) : Promise.resolve(false))}
            onStop={activeBusy ? stop : undefined}
            onResume={resume}
          />
        </>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-5">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-meta font-medium text-text-secondary" id="agent-for-new-sessions">{t('Agent')}</span>
                <Select
                  value={draftAgent}
                  onValueChange={(value) => {
                    const next = value as AgentKind;
                    setDraftAgent(next);
                    setDraftModel(agentModels?.[next] ?? null);
                    setFullAccess(false);
                    setFullAccessDialogOpen(false);
                    setPendingLiveAfterFullAccess(false);
                    if (agentIsIsolated(next)) setDraftMode('background');
                    setFeedback(null);
                  }}
                >
                  <SelectTrigger className="w-full" aria-label={t('Agent for new sessions')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_AGENTS.map((agent) => <SelectItem key={agent} value={agent}>{agentName(agent)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {supportsFullAccess(draftAgent) && (
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1.5 text-meta font-medium text-text-secondary">{t('Permission')}</legend>
                  {fullAccess ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex h-7 min-w-0 items-center rounded-md bg-red-soft px-2 text-meta font-medium text-red ring-1 ring-inset ring-red/20">
                        {t('Full access (high risk)')}
                      </span>
                      <Button type="button" variant="outline" size="xs" onClick={disableFullAccess}>
                        {t('Disable full access')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="flex h-7 min-w-0 flex-1 items-center rounded-md bg-bg-secondary px-2 text-meta font-medium text-text ring-1 ring-inset ring-border-soft">
                          {t('Standard (recommended)')}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setPendingLiveAfterFullAccess(false);
                            setFullAccessDialogOpen(true);
                          }}
                        >
                          {t('Enable full access…')}
                        </Button>
                      </div>
                      <p className="text-meta leading-[1.5] text-text-tertiary">
                        {t('Uses the default DSH sandbox and asks before sensitive actions. Choosing Current Draft requires Full access.')}
                      </p>
                    </>
                  )}
                </fieldset>
              )}
              {fullAccess && supportsFullAccess(draftAgent) && (
                <InlineFeedback
                  compact
                  tone="warning"
                  title={t('Full access is on')}
                  description={t('DeepSeek Harness can run local commands and access files outside the workspace without asking for approval.')}
                />
              )}
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-meta font-medium text-text-secondary">{t('Where it works')}</legend>
                <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-bg-secondary p-0.5 ring-1 ring-inset ring-border-soft" role="radiogroup" aria-label={t('Where it works')}>
                  {(['live', 'background'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={draftMode === mode}
                      className={cn(
                        'h-7 rounded-md px-2 text-meta transition-colors',
                        draftMode === mode
                          ? 'bg-panel font-medium text-text shadow-[var(--shadow-chip)] ring-1 ring-border'
                          : 'text-text-tertiary hover:text-text-secondary',
                      )}
                      onClick={() => chooseDraftMode(mode)}
                    >
                      {mode === 'live' ? t('Current Draft') : t('New Agent Change')}
                    </button>
                  ))}
                </div>
                <p className="text-meta leading-[1.5] text-text-tertiary">
                  {draftMode === 'live'
                    ? t(agentIsIsolated(draftAgent)
                      ? 'Edits your Draft directly; changes are not isolated or reviewed.'
                      : 'Edits your Draft directly.')
                    : t('Works on a separate copy. You review the result before it reaches your Draft.')}
                </p>
              </fieldset>
              <div className="border-t border-border-soft pt-3">
                <ReadinessLine
                  agent={draftAgent}
                  state={draftState}
                  onCheck={() => void readiness.check(draftAgent, true)}
                  onSignIn={() => void readiness.signIn(draftAgent)}
                  onCancelSignIn={() => void readiness.cancelSignIn(draftAgent)}
                  t={t}
                />
              </div>
              {feedback && (
                <InlineFeedback compact tone={feedback.tone ?? 'error'} title={feedback.title} description={feedback.description} details={feedback.details} />
              )}
              {recent.length > 0 && (
                <section aria-label={t('Recent sessions')} className="-mx-2 mt-2">
                  <div className="mb-0.5 flex items-baseline justify-between px-2">
                    <h3 className="text-meta font-medium text-text-tertiary">{t('Recent')}</h3>
                    {ordered.length > recent.length && (
                      <button type="button" className="text-meta text-text-tertiary hover:text-text" onClick={() => setShowHistory(true)}>
                        {t('All {count}', { count: ordered.length })}
                      </button>
                    )}
                  </div>
                  {recent.map((session) => (
                    <AgentSessionRow key={session.sessionId} session={session} onOpen={() => openSession(session.sessionId)} />
                  ))}
                </section>
              )}
            </div>
          </div>
          <AgentComposer
            key="new"
            placeholder={t('Ask {agent} to work in this Space…', { agent: agentName(draftAgent) })}
            disabledReason={draftState.readiness && draftState.readiness.status !== 'available'
              ? t('{name} is not ready', { name: agentName(draftAgent) })
              : null}
            busy={busyAction}
            stopping={false}
            meta={(
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-text-secondary">{agentName(draftAgent)}</span>
                <ModelPicker models={draftModels} value={chosenDraftModel} onChange={setDraftModel} />
                <span aria-hidden>·</span>
                <span className="shrink-0">{draftMode === 'background' ? t('New Agent Change') : t('Current Draft')}</span>
              </span>
            )}
            onSend={startTask}
          />
        </>
      )}
      <FullAccessDialog
        open={fullAccessDialogOpen}
        onOpenChange={(open) => {
          setFullAccessDialogOpen(open);
          if (!open) setPendingLiveAfterFullAccess(false);
        }}
        onConfirm={enableFullAccess}
      />
    </aside>
  );
}
