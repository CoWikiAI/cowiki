#!/usr/bin/env node
// Deterministic Agent Client Protocol (v1) agent over stdio, shaped like
// `grok agent stdio` (Grok Build 1.0.67). No network,
// no credentials. Usage: node fake-acp-agent.mjs <scenario> [agent args]
// Every message received is appended to $FAKE_LOG as one JSON line.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const scenario = process.argv[2] ?? 'normal';
const log = process.env.FAKE_LOG;
let nextRequest = 500;
const waiting = new Map();
const sessions = new Set(['acp-saved']);
let cancelled = false;

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const record = (message) => { if (log) appendFileSync(log, `${JSON.stringify(message)}\n`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const update = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: value } });
const ask = (method, params) => new Promise((resolve) => {
  const id = nextRequest++;
  waiting.set(id, resolve);
  send({ id, method, params });
});
const modes = (current) => ({
  currentModeId: current,
  availableModes: [{ id: 'default', name: 'Default' }, { id: 'bypassPermissions', name: 'Bypass' }],
});
// Shaped like DeepSeek Harness `dsh acp` (0.3.0-rc.4): models are a grouped
// `configOptions` select and switching goes through `session/set_config_option`.
const deepseekConfigOptions = (currentModel) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      {
        group: 'deepseek-official',
        name: 'DeepSeek API',
        options: [{ value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' }],
      },
      {
        group: 'deepseek-account',
        name: 'DeepSeek Account',
        options: [
          { value: '["deepseek-account","deepseek-flash"]', name: 'DeepSeek-V4.1-Flash' },
          {
            value: '["deepseek-account","deepseek-v4-pro"]',
            name: 'DeepSeek-V4-Pro',
            description: 'Stronger agentic coding, knowledge, and difficult reasoning.',
          },
        ],
      },
    ],
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [{ value: 'off', name: 'Off' }, { value: 'high', name: 'High' }],
  },
];

async function prompt(id, params) {
  const { sessionId } = params;
  cancelled = false;
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Considering' } });
  if (scenario === 'cancel') {
    while (!cancelled) {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } });
      await sleep(30);
    }
    return send({ id, result: { stopReason: 'cancelled' } });
  }
  if (scenario === 'fs-request') {
    await ask('fs/read_text_file', { sessionId, path: '/etc/hosts' });
  }
  if (scenario === 'permission' || scenario === 'antigravity') {
    const rawInput = scenario === 'antigravity'
      ? { CommandLine: 'touch notes.md' }
      : { command: 'touch notes.md' };
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'touch notes.md', kind: 'execute', status: 'pending', rawInput });
    const answer = await ask('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'call-1', title: 'touch notes.md', kind: 'execute', rawInput, locations: [{ path: 'notes.md' }] },
      options: [
        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'once', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    });
    const allowed = answer.result?.outcome?.optionId === 'once';
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: allowed ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: allowed ? 'created' : 'denied' } }] });
  }
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } });
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'from ACP' } });
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-read', title: 'Read README.md', kind: 'read', status: 'in_progress' });
  update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-read', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '# Readme' } }] });
  update(sessionId, { sessionUpdate: 'plan', entries: [{ content: 'Read the note', status: 'completed', priority: 'high' }] });
  send({ id, result: { stopReason: 'end_turn' } });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  record(message);
  if (message.method === undefined && message.id !== undefined) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
    return;
  }
  const { id, method, params = {} } = message;
  switch (method) {
    case 'initialize':
      if (scenario === 'deepseek') {
        return send({ id, result: {
          protocolVersion: 1,
          agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' },
          agentCapabilities: {
            mcpCapabilities: { http: true },
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
            sessionCapabilities: { close: {}, list: {}, resume: {} },
          },
          authMethods: [],
        } });
      }
      if (scenario === 'antigravity' || scenario === 'antigravity-signed-out') {
        return send({ id, result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, close: {} },
            _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
          },
          authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
        } });
      }
      if (scenario === 'terminal-auth-signed-out') {
        // Shaped like `kimi acp` (Kimi Code CLI 2.8.1).
        return send({ id, result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } },
          authMethods: [{
            id: 'login',
            type: 'terminal',
            name: 'Login with Kimi account',
            args: ['--login'],
            env: {},
            _meta: { 'terminal-auth': { type: 'terminal', command: 'kimi', args: ['login'], env: {} } },
          }],
        } });
      }
      if (scenario === 'workbuddy-auth') {
        // Shaped like `codebuddy --acp` (WorkBuddy Code CLI 2.191.9). Its
        // authMethods are account providers; the first one is Tencent iOA.
        return send({ id, result: {
          protocolVersion: 1,
          agentCapabilities: {
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true, sse: true },
            loadSession: true,
            delegateToolsSupport: true,
            mainAgentSupport: false,
            multitaskSupport: true,
            toolModeSupport: false,
            codeModeSupport: false,
            metaPromptSupport: true,
            _meta: { 'codebuddy.ai': { requestChangesDiff: true, imageLocalPath: true } },
          },
          authMethods: [
            { id: 'iOA', name: 'Login with iOA', description: null },
            { id: 'external', name: 'Login with Google/Github', description: null },
            { id: 'internal', name: 'Login with WeChat', description: null },
            { id: 'selfhosted', name: 'Login with Enterprise Domain', description: null },
          ],
        } });
      }
      return send({ id, result: {
        protocolVersion: scenario === 'old-protocol' ? 0 : 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        authMethods: [{ id: 'fake-login', name: 'Fake' }],
        _meta: { modelState: { currentModelId: 'fake-model' } },
      } });
    case 'session/new':
      if (scenario === 'auth' || scenario === 'antigravity-signed-out' || scenario === 'terminal-auth-signed-out' || scenario === 'workbuddy-auth') {
        return send({ id, error: { code: -32000, message: 'Authentication required', data: 'no auth method id provided' } });
      }
      if (process.env.HERMES_EPHEMERAL_SYSTEM_PROMPT) {
        record({ method: '_test/hermes_env', prompt: process.env.HERMES_EPHEMERAL_SYSTEM_PROMPT });
      }
      sessions.add('acp-1');
      if (scenario === 'deepseek') {
        record({ method: '_test/dsh_env', mode: process.env.DSH_PERMISSION_MODE ?? null });
        return send({ id, result: {
          sessionId: 'acp-1',
          configOptions: deepseekConfigOptions('["deepseek-official","deepseek-v4-flash"]'),
        } });
      }
      if (scenario === 'antigravity') {
        return send({ id, result: {
          sessionId: 'acp-1',
          modes: modes('default'),
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [
              { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { modelId: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
            ],
          },
          _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } },
        } });
      }
      return send({ id, result: { sessionId: 'acp-1', modes: modes(scenario === 'bypass' ? 'bypassPermissions' : 'default') } });
    case 'session/resume':
      if (!sessions.has(params.sessionId)) return send({ id, error: { code: -32002, message: 'Resource not found' } });
      if (scenario === 'deepseek') {
        record({ method: '_test/dsh_env', mode: process.env.DSH_PERMISSION_MODE ?? null });
        return send({ id, result: { configOptions: deepseekConfigOptions('["deepseek-account","deepseek-v4-pro"]') } });
      }
      return send({ id, result: { modes: modes('default') } });
    case 'session/set_config_option':
      if (scenario === 'deepseek') {
        return send({ id, result: { configOptions: deepseekConfigOptions(params.value) } });
      }
      return send({ id, error: { code: -32601, message: 'fake does not implement session/set_config_option' } });
    case 'session/set_mode':
    case 'session/set_model':
    case 'session/close':
      return send({ id, result: {} });
    case 'session/prompt':
      return prompt(id, params);
    case 'session/cancel':
      cancelled = true;
      return undefined;
    case 'authenticate':
      return send({ id, result: {} });
    default:
      if (id !== undefined) return send({ id, error: { code: -32601, message: `fake does not implement ${method}` } });
      return undefined;
  }
});
lines.on('close', () => process.exit(0));
