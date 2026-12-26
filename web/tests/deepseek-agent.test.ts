import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { agentDefinition, SUPPORTED_AGENTS, supportsFullAccess } from '../src/lib/agents.ts';
import { compactModelName, modelLabel } from '../src/lib/agent-session.ts';
import { translate, translateLabel } from '../src/lib/i18n.ts';

const source = (relativePath: string) => readFileSync(
  new URL(relativePath, import.meta.url),
  'utf8',
);

test('DeepSeek Harness is a sidebar Agent', () => {
  assert.ok(SUPPORTED_AGENTS.includes('deepseek'));
  const definition = agentDefinition('deepseek');
  assert.equal(definition.displayName, 'DeepSeek Harness');
  assert.equal(definition.command, 'dsh');
  assert.equal(definition.isolated, true);
  assert.equal(agentDefinition('codex').isolated, false);
});

test('DeepSeek Harness has no terminal entry point', () => {
  const terminal = source('../src-tauri/src/terminal.rs');
  const contract = source('../src/components/terminal/terminal-contract.ts');

  assert.match(terminal, /Self::Deepseek => "dsh"/);
  assert.match(terminal, /matches!\(\s*agent,\s*AgentKind::Kimi\s*\|\s*AgentKind::Deepseek[^)]*\)/);
  assert.match(terminal, /AgentKind::Deepseek => AgentLaunchCommand::new\(agent_executable, &\[\], Vec::new\(\)\)/);
  // The terminal contract still knows its display name/command for settings
  // and legacy terminal data, but DSH has no interactive CLI to start.
  assert.match(contract, /export function agentDisplayName\(agent: AgentKind\)/);
});

test('DeepSeek Harness is confined to an isolated Agent Change in the sidebar and the backend', () => {
  const panel = source('../src/components/agent/AgentPanel.tsx');
  const registry = source('../src-tauri/src/agent_runtime/registry.rs');

  assert.match(panel, /useState<AgentMode>\(\(\) => \(\s*agentIsIsolated\(defaultAgent\) \? 'background' : 'live',?\s*\)\)/);
  assert.match(panel, /agentIsIsolated\(agent\) && !useFullAccess \? 'background' : mode/);
  assert.match(panel, /if \(agentIsIsolated\(next\)\) setDraftMode\('background'\)/);
  assert.match(panel, /setDraftMode\(agentIsIsolated\(draftAgent\) \? 'background' : mode\)/);
  assert.match(panel, /<ClosedModelLabel models=\{activeModels\} model=\{active\.model\} \/>/);
  assert.match(panel, /const agentIsIsolated = \(agent: AgentKind\) => agentDefinition\(agent\)\.isolated;/);
  assert.match(
    registry,
    /request\.agent == AgentKind::Deepseek\s*&& request\.mode != AgentMode::Background\s*&& !request\.full_access/,
    'the backend must reject unacknowledged Live DeepSeek Harness sessions even if the UI is bypassed',
  );
});

test('full access is a DeepSeek Harness-only, acknowledged opt-in', () => {
  assert.equal(supportsFullAccess('deepseek'), true);
  assert.equal(supportsFullAccess('codex'), false);

  const panel = source('../src/components/agent/AgentPanel.tsx');
  const acp = source('../src-tauri/src/agent_runtime/acp.rs');
  const registry = source('../src-tauri/src/agent_runtime/registry.rs');
  const api = source('../src/agent-api.ts');

  // The dialog starts unchecked and cannot confirm without the acknowledgment.
  assert.match(panel, /function FullAccessDialog\(/);
  assert.match(panel, /const \[acknowledged, setAcknowledged\] = useState\(false\)/);
  assert.match(panel, /disabled=\{!acknowledged\}/);
  assert.match(panel, /const \[fullAccess, setFullAccess\] = useState\(false\)/);
  assert.match(panel, /supportsFullAccess\(agent\) && requestedFullAccess/);
  assert.match(panel, /fullAccess: useFullAccess/);
  assert.match(api, /fullAccess: request\.fullAccess \?\? false/);

  // Current Draft is only reachable with full access; the header New session
  // action still prefers the Agent Change.
  assert.match(panel, /const newSession = \(mode: AgentMode\) => \{[\s\S]*?setFullAccess\(false\);[\s\S]*?setDraftMode\(agentIsIsolated\(draftAgent\) \? 'background' : mode\);/);
  assert.match(panel, /newSession\(agentIsIsolated\(draftAgent\) \? 'background' : 'live'\)/);
  assert.doesNotMatch(panel, /!agentIsIsolated\(draftAgent\) \|\| fullAccess/);
  assert.match(panel, /\{!agentIsIsolated\(draftAgent\) && \(/);
  assert.match(panel, /active\.fullAccess && \(/);
  assert.match(panel, /Full access is on/);
  assert.match(panel, /Full access \(high risk\)/);
  // Creating a session consumes the draft confirmation; every new-session
  // entry resets the draft to Standard + New Agent Change, while the existing
  // session keeps its own snapshot.fullAccess marker.
  assert.match(panel, /setFullAccess\(false\);\s*setPendingLiveAfterFullAccess\(false\);\s*setFullAccessDialogOpen\(false\);\s*if \(agentIsIsolated\(agent\)\) setDraftMode\('background'\);/);
  // The location control always shows Current Draft + New Agent Change, for
  // every Agent. For Standard DSH, clicking Current Draft starts the full-access
  // opt-in dialog and confirming selects Current Draft.
  assert.doesNotMatch(panel, /\{agentIsIsolated\(draftAgent\) && !fullAccess \? \(/);
  assert.match(panel, /const chooseDraftMode = \(mode: AgentMode\) =>/);
  assert.match(panel, /mode === 'live' && agentIsIsolated\(draftAgent\) && !fullAccess/);
  assert.match(panel, /setPendingLiveAfterFullAccess\(true\)/);
  assert.match(panel, /if \(pendingLiveAfterFullAccess\) setDraftMode\('live'\)/);
  assert.match(panel, /onClick=\{\(\) => chooseDraftMode\(mode\)\}/);

  // Backend: only DSH may request it, and DSH's permission mode is always
  // pinned explicitly so an inherited env var cannot widen a standard session.
  assert.match(registry, /Full access is only available for DeepSeek Harness/);
  assert.match(acp, /config\.agent == AgentKind::Deepseek[\s\S]*DSH_PERMISSION_MODE/);
  assert.match(acp, /danger-full-access/);
  assert.match(acp, /workspace-write/);
});

test('full-access risk copy is translated in both English and Chinese', () => {
  const keys = [
    'Permission',
    'Full access',
    'Standard (recommended)',
    'Full access (high risk)',
    'Uses the default DSH sandbox and asks before sensitive actions. Choosing Current Draft requires Full access.',
    'Enable full access…',
    'Disable full access',
    'Enable full access for DeepSeek Harness?',
    'For this session, DeepSeek Harness will run in the DSH danger-full-access mode. Read the risks before continuing.',
    'It can read or modify files outside the workspace, run local commands (including shell), and access the network, depending on DSH policy.',
    'CoWiki will not receive or show per-action approval prompts, so it cannot stop an action before it runs.',
    'It may also write outside the Agent Change worktree; the worktree is a review boundary, not a security sandbox.',
    'Current Draft becomes available. Edits go directly to your real files with no diff review or merge step.',
    'Some effects may be irreversible. Commit or back up your Space first and use full access only in trusted workspaces.',
    'This choice applies to this session only. New sessions start in Standard and require confirmation again.',
    'I understand the risks and want to enable full access for this session.',
    'Enable full access',
    'Full access is on',
    'DeepSeek Harness can run local commands and access files outside the workspace without asking for approval.',
    'Edits your Draft directly; changes are not isolated or reviewed.',
  ] as const;
  for (const key of keys) {
    assert.equal(translate('en', key), key, `missing English key ${key}`);
    assert.notEqual(translate('zh-CN', key), key, `missing Chinese translation for "${key}"`);
  }
});

test('DeepSeek Harness reuses the existing English and Chinese Agent copy', () => {
  // The brand name stays DeepSeek Harness in both locales, like Codex/Cursor.
  assert.equal(translateLabel('en', 'DeepSeek Harness'), 'DeepSeek Harness');
  assert.equal(translateLabel('zh-CN', 'DeepSeek Harness'), 'DeepSeek Harness');
  // The new Agent reuses the existing localized Agent Change wording rather
  // than adding untranslated English labels.
  assert.equal(translate('en', 'New Agent Change'), 'New Agent Change');
  assert.equal(translate('zh-CN', 'New Agent Change'), '新建智能体改动');
  assert.equal(
    translate('zh-CN', 'Works on a separate copy. You review the result before it reaches your Draft.'),
    '在独立副本上工作，结果经你审核后才进入草稿。',
  );
  assert.equal(translate('en', 'Works on a separate copy. You review the result before it reaches your Draft.'),
    'Works on a separate copy. You review the result before it reaches your Draft.');
});

test('a grouped DeepSeek configOptions model reads as a friendly label', () => {
  const models = [
    { id: '["deepseek-official","deepseek-v4-flash"]', name: 'DeepSeek API · deepseek-v4-flash', isDefault: false },
    { id: '["deepseek-account","deepseek-flash"]', name: 'DeepSeek Account · DeepSeek-V4.1-Flash', isDefault: true },
    { id: '["deepseek-account","deepseek-v4-pro"]', name: 'DeepSeek Account · DeepSeek-V4-Pro', isDefault: false },
  ];
  assert.equal(
    modelLabel(models, null, null),
    'DeepSeek Account · DeepSeek-V4.1-Flash',
    'with no explicit choice the preferred account model is shown',
  );
  assert.equal(
    modelLabel(models, '["deepseek-account","deepseek-v4-pro"]', null),
    'DeepSeek Account · DeepSeek-V4-Pro',
  );
  assert.equal(
    modelLabel(models, null, '["deepseek-account","deepseek-v4-pro"]'),
    'DeepSeek Account · DeepSeek-V4-Pro',
  );
});

test('DSH model labels are compact enough to read at a glance in the footer', () => {
  assert.equal(compactModelName('DeepSeek Account · DeepSeek-V4.1-Flash'), 'Account·V4.1-Flash');
  assert.equal(compactModelName('DeepSeek Account · DeepSeek-V4-Pro'), 'Account·V4-Pro');
  assert.equal(compactModelName('DeepSeek API · deepseek-v4-flash'), 'API·V4-flash');
  assert.equal(compactModelName('Gemini 4 Neon (High)'), 'Gemini 4 Neon (High)');
  assert.equal(compactModelName('GPT-5.6 Sol'), 'GPT-5.6 Sol');

  const picker = source('../src/components/agent/ModelPicker.tsx');
  assert.match(picker, /const displayLabel = label \? compactModelName\(label\) : null/);
  assert.match(picker, /const itemLabel = compactModelName\(model\.name\)/);
  assert.match(picker, /title=\{label \?\? undefined\}/);
  assert.match(picker, /<span className="block truncate">\{itemLabel\}<\/span>/);
});
