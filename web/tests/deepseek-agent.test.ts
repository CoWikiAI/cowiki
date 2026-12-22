import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { agentDefinition, SUPPORTED_AGENTS } from '../src/lib/agents.ts';
import { modelLabel } from '../src/lib/agent-session.ts';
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
  assert.match(terminal, /matches!\(agent, AgentKind::Kimi \| AgentKind::Deepseek\)/);
  assert.match(terminal, /AgentKind::Deepseek => AgentLaunchCommand::new\(agent_executable, &\[\], Vec::new\(\)\)/);
  // The terminal contract still knows its display name/command for settings
  // and legacy terminal data, but DSH has no interactive CLI to start.
  assert.match(contract, /export function agentDisplayName\(agent: AgentKind\)/);
});

test('DeepSeek Harness is confined to an isolated Agent Change in the sidebar and the backend', () => {
  const panel = source('../src/components/agent/AgentPanel.tsx');
  const registry = source('../src-tauri/src/agent_runtime/registry.rs');

  assert.match(panel, /useState<AgentMode>\(\(\) => \(\s*agentIsIsolated\(defaultAgent\) \? 'background' : 'live',?\s*\)\)/);
  assert.match(panel, /agentIsIsolated\(agent\) \? 'background' : mode/);
  assert.match(panel, /if \(agentIsIsolated\(next\)\) setDraftMode\('background'\)/);
  assert.match(panel, /agentIsIsolated\(draftAgent\) \? 'background' : mode/);
  assert.match(panel, /\{agentIsIsolated\(draftAgent\) \? \(/);
  assert.match(panel, /<ClosedModelLabel models=\{activeModels\} model=\{active\.model\} \/>/);
  assert.match(panel, /const agentIsIsolated = \(agent: AgentKind\) => agentDefinition\(agent\)\.isolated;/);
  assert.match(
    registry,
    /request\.agent == AgentKind::Deepseek && request\.mode != AgentMode::Background/,
    'the backend must reject Live DeepSeek Harness sessions even if the UI is bypassed',
  );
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
