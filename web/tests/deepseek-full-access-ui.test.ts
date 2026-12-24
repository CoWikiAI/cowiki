import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createServer, type ViteDevServer } from 'vite';

import type { AgentSnapshot, NativeReadiness } from '../src/lib/agent-session.ts';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
let vite: ViteDevServer;

test.before(async () => {
  vite = await createServer({ root: webRoot, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
});

test.after(async () => {
  await vite.close();
});

type IpcCall = { command: string; args: Record<string, unknown> };

type CreateRequest = {
  spaceSlug: string;
  mode: 'live' | 'background';
  changeId: string | null;
  agent: 'deepseek' | 'codex';
  title?: string | null;
  model?: string | null;
  fullAccess?: boolean;
};

const DSH_MODELS = [
  {
    id: '["deepseek-account","deepseek-v4-flash"]',
    name: 'DeepSeek Account · DeepSeek-V4.1-Flash',
    description: null,
    isDefault: true,
    resolved: null,
  },
  {
    id: '["deepseek-account","deepseek-v4-pro"]',
    name: 'DeepSeek Account · DeepSeek-V4-Pro',
    description: 'Stronger agentic coding',
    isDefault: false,
    resolved: null,
  },
];

/** A Tauri IPC mock: only the commands the Agent panel really uses, with
 * snapshots emitted back through the registered `agent:event` listener. */
function createIpcMock() {
  const calls: IpcCall[] = [];
  const sessions: AgentSnapshot[] = [];
  const callbacks = new Map<number, (event: { event: string; id: number; payload: unknown }) => void>();
  const eventListeners = new Map<string, Set<number>>();
  let nextCallbackId = 1;
  let nextEventId = 1;
  let clock = 1_700_000_000_000;

  const emit = (event: string, payload: unknown) => {
    for (const callbackId of eventListeners.get(event) ?? []) {
      callbacks.get(callbackId)?.({ event, id: nextEventId++, payload });
    }
  };

  const readiness = (agent: string): NativeReadiness => ({
    agent: agent as NativeReadiness['agent'],
    status: 'available',
    protocol: 'acp',
    version: '0.3.0-rc.4',
    account: 'DeepSeek Account',
    message: null,
    detail: null,
    canSignIn: false,
    models: DSH_MODELS,
  });

  const invoke = async (command: string, rawArgs: Record<string, unknown> = {}): Promise<unknown> => {
    const args = rawArgs ?? {};
    calls.push({ command, args: JSON.parse(JSON.stringify(args)) as Record<string, unknown> });
    switch (command) {
      case 'plugin:event|listen': {
        const event = args.event as string;
        const handler = args.handler as number;
        const listeners = eventListeners.get(event) ?? new Set<number>();
        listeners.add(handler);
        eventListeners.set(event, listeners);
        return nextEventId++;
      }
      case 'plugin:event|unlisten':
        return null;
      case 'agent_probe_native':
        return readiness(args.agent as string);
      case 'agent_login_start':
        return { agent: args.agent, url: null, alreadyOpen: false };
      case 'agent_login_cancel':
        return null;
      case 'agent_list_sessions':
        return structuredClone(sessions);
      case 'local_create_agent_change':
        return { id: `change-${calls.filter((call) => call.command === 'local_create_agent_change').length}`, title: args.title };
      case 'agent_create_session': {
        const request = args.request as CreateRequest;
        const now = ++clock;
        const snapshot: AgentSnapshot = {
          sessionId: `agent-${sessions.length + 1}`,
          provider: request.agent,
          title: request.title ?? 'New session',
          spaceSlug: request.spaceSlug,
          mode: request.mode,
          fullAccess: request.fullAccess === true,
          changeId: request.changeId ?? null,
          threadId: null,
          model: request.model ?? DSH_MODELS[0]!.id,
          requestedModel: request.model ?? null,
          seq: 1,
          status: 'idle',
          items: [],
          approvals: [],
          error: null,
          notice: null,
          closed: false,
          createdAt: now,
          updatedAt: now,
        };
        sessions.push(snapshot);
        emit('agent:event', { sessionId: snapshot.sessionId, seq: snapshot.seq, snapshot: structuredClone(snapshot) });
        return structuredClone(snapshot);
      }
      case 'agent_send': {
        const snapshot = sessions.find((candidate) => candidate.sessionId === args.sessionId);
        if (!snapshot) throw new Error(`unknown session: ${String(args.sessionId)}`);
        snapshot.seq += 1;
        snapshot.status = 'idle';
        snapshot.updatedAt = ++clock;
        snapshot.items = [
          { type: 'message', id: `${snapshot.sessionId}-user-${snapshot.seq}`, role: 'user', text: String(args.text), turnId: 'turn-1' },
          { type: 'message', id: `${snapshot.sessionId}-assistant-${snapshot.seq}`, role: 'assistant', text: 'OK', turnId: 'turn-1' },
        ];
        emit('agent:event', { sessionId: snapshot.sessionId, seq: snapshot.seq, snapshot: structuredClone(snapshot) });
        return structuredClone(snapshot);
      }
      default:
        throw new Error(`unexpected IPC command: ${command}`);
    }
  };

  const internals = {
    invoke,
    transformCallback: (callback: (event: { event: string; id: number; payload: unknown }) => void) => {
      const id = nextCallbackId++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc: (path: string) => path,
  };

  return { calls, sessions, internals };
}

const flush = async (rounds = 4) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | null {
  return [...root.querySelectorAll('button')].find((button) => button.textContent?.trim() === text) as HTMLButtonElement | undefined ?? null;
}

function setTextarea(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('creating a session consumes full access so the next session starts in Standard', async () => {
  const ipc = createIpcMock();
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  window.localStorage.clear();
  Object.assign(window, {
    __TAURI_INTERNALS__: ipc.internals,
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
    matchMedia: () => ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  window.HTMLElement.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = () => undefined;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
  window.PointerEvent = window.MouseEvent;

  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    TreeWalker: window.TreeWalker,
    DocumentFragment: window.DocumentFragment,
    ShadowRoot: window.ShadowRoot,
    HTMLSpanElement: window.HTMLSpanElement,
    HTMLDivElement: window.HTMLDivElement,
    SVGElement: window.SVGElement,
    CustomEvent: window.CustomEvent,
    MutationObserver: window.MutationObserver,
    Range: window.Range,
    DOMRect: window.DOMRect,
    Event: window.Event,
    KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    ResizeObserver: window.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const { createRoot } = await import('react-dom/client');
  const { AgentPanel } = await vite.ssrLoadModule('/src/components/agent/AgentPanel.tsx');
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(React.createElement(AgentPanel, { spaceSlug: 'space-1', defaultAgent: 'deepseek' }));
    });
    await flush(8);

    // Standard first: both locations are visible, DSH is in an Agent Change.
    assert.ok(buttonByText(container, 'Enable full access…'), 'the new-session form offers full access');
    assert.match(container.textContent ?? '', /Standard \(recommended\)/);
    const newChange = [...container.querySelectorAll('[role="radio"]')].find((radio) => radio.textContent?.trim() === 'New Agent Change');
    assert.equal(newChange?.getAttribute('aria-checked'), 'true');

    // Opt in through the real risk dialog: confirm stays disabled until ticked.
    const enableTrigger = buttonByText(container, 'Enable full access…')!;
    await act(async () => { enableTrigger.click(); });
    await flush(3);
    const checkbox = window.document.body.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    assert.ok(checkbox, 'the risk dialog renders its acknowledgment checkbox');
    const confirmBefore = buttonByText(window.document.body, 'Enable full access');
    assert.equal(confirmBefore?.disabled, true, 'confirm is disabled before acknowledgment');
    await act(async () => { checkbox!.click(); });
    await flush(2);
    const confirmAfter = buttonByText(window.document.body, 'Enable full access');
    assert.equal(confirmAfter?.disabled, false, 'ticking the checkbox enables confirm');
    await act(async () => { confirmAfter!.click(); });
    await flush(4);

    assert.match(container.textContent ?? '', /Full access \(high risk\)/);
    assert.match(container.textContent ?? '', /Full access is on/);

    // Choose Current Draft under the confirmed full access.
    const live = [...container.querySelectorAll('[role="radio"]')].find((radio) => radio.textContent?.trim() === 'Current Draft') as HTMLButtonElement | undefined;
    assert.ok(live, 'Current Draft is shown as a location choice');
    await act(async () => { live!.click(); });
    await flush(2);
    assert.equal(live!.getAttribute('aria-checked'), 'true');

    // First session: live + fullAccess true.
    const firstPrompt = container.querySelector('textarea') as HTMLTextAreaElement | null;
    assert.ok(firstPrompt, 'the new-session composer is rendered');
    await act(async () => { setTextarea(firstPrompt!, 'first session'); });
    await flush(2);
    const firstSend = container.querySelector('button[aria-label="Send message"]') as HTMLButtonElement | null;
    assert.equal(firstSend?.disabled, false, 'the first prompt can be sent');
    await act(async () => { firstSend!.click(); });
    await flush(10);

    const createsAfterFirst = ipc.calls.filter((call) => call.command === 'agent_create_session');
    assert.equal(createsAfterFirst.length, 1, 'the first prompt creates one session');
    const firstRequest = createsAfterFirst[0]!.args.request as CreateRequest;
    assert.equal(firstRequest.fullAccess, true, 'the first session carries the acknowledged full access');
    assert.equal(firstRequest.mode, 'live', 'Current Draft was selected for the first session');
    assert.equal(ipc.sessions[0]?.fullAccess, true);
    assert.match(container.textContent ?? '', /Full access is on/);
    assert.match(container.textContent ?? '', /Full access/);

    // Start another new session through the header "+" entry point.
    const newSessionButton = container.querySelector('button[aria-label="New session"]') as HTMLButtonElement | null;
    assert.ok(newSessionButton, 'the header offers New session');
    await act(async () => { newSessionButton!.click(); });
    await flush(4);

    // The form must be back in Standard + New Agent Change, with no warning.
    assert.match(container.textContent ?? '', /Standard \(recommended\)/);
    assert.doesNotMatch(container.textContent ?? '', /Full access \(high risk\)/);
    assert.doesNotMatch(container.textContent ?? '', /Full access is on/);
    const secondNewChange = [...container.querySelectorAll('[role="radio"]')].find((radio) => radio.textContent?.trim() === 'New Agent Change');
    const secondDraft = [...container.querySelectorAll('[role="radio"]')].find((radio) => radio.textContent?.trim() === 'Current Draft');
    assert.equal(secondNewChange?.getAttribute('aria-checked'), 'true', 'a new session starts in New Agent Change');
    assert.equal(secondDraft?.getAttribute('aria-checked'), 'false', 'a new session does not inherit Current Draft');

    // Second prompt without re-confirming must create a Standard session.
    const secondPrompt = container.querySelector('textarea') as HTMLTextAreaElement | null;
    assert.ok(secondPrompt, 'the fresh new-session composer is rendered');
    await act(async () => { setTextarea(secondPrompt!, 'second session'); });
    await flush(2);
    const secondSend = container.querySelector('button[aria-label="Send message"]') as HTMLButtonElement | null;
    await act(async () => { secondSend!.click(); });
    await flush(10);

    const createsAfterSecond = ipc.calls.filter((call) => call.command === 'agent_create_session');
    assert.equal(createsAfterSecond.length, 2, 'the second prompt creates a second session');
    const secondRequest = createsAfterSecond[1]!.args.request as CreateRequest;
    assert.equal(secondRequest.fullAccess, false, 'the second session must not inherit full access without a new confirmation');
    assert.equal(secondRequest.mode, 'background', 'the second session starts in the isolated Agent Change');
    assert.ok(secondRequest.changeId, 'the second session is bound to a fresh Agent Change');
    assert.equal(ipc.sessions[1]?.fullAccess, false);
    // The existing session keeps its own marker for audit/resume.
    assert.equal(ipc.sessions[0]?.fullAccess, true, 'the first session still records its full access');
    assert.doesNotMatch(container.textContent ?? '', /Full access is on/, 'the second, Standard session shows no full-access warning');
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
  }
});
