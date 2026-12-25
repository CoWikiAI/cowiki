export type AgentKind = 'codex' | 'claude' | 'deepseek' | 'grok' | 'antigravity' | 'opencode' | 'hermes' | 'cursor' | 'kimi' | 'workbuddy';

type AgentDefinition = {
  displayName: string;
  providerName: string;
  command: string;
  /** Whether work must stay in an isolated Agent Change for manual review. */
  isolated: boolean;
};

export const SUPPORTED_AGENTS: readonly AgentKind[] = [
  'codex',
  'claude',
  'deepseek',
  'antigravity',
  'grok',
  'opencode',
  'hermes',
  'cursor',
  'kimi',
  'workbuddy',
];

const AGENT_DEFINITIONS: Record<AgentKind, AgentDefinition> = {
  codex: { displayName: 'Codex', providerName: 'OpenAI', command: 'codex', isolated: false },
  claude: { displayName: 'Claude Code', providerName: 'Anthropic', command: 'claude', isolated: false },
  deepseek: { displayName: 'DeepSeek Harness', providerName: 'DeepSeek', command: 'dsh', isolated: true },
  antigravity: { displayName: 'Antigravity CLI', providerName: 'Google', command: 'agy', isolated: false },
  grok: { displayName: 'Grok', providerName: 'xAI', command: 'grok', isolated: false },
  opencode: { displayName: 'OpenCode', providerName: 'Open source', command: 'opencode', isolated: false },
  hermes: { displayName: 'Hermes Agent', providerName: 'Nous Research', command: 'hermes', isolated: false },
  cursor: { displayName: 'Cursor', providerName: 'Cursor', command: 'cursor-agent', isolated: false },
  kimi: { displayName: 'Kimi', providerName: 'Moonshot', command: 'kimi', isolated: false },
  workbuddy: { displayName: 'WorkBuddy Code', providerName: 'Tencent', command: 'codebuddy', isolated: false },
};

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && SUPPORTED_AGENTS.some((agent) => agent === value);
}

export function agentDefinition(agent: AgentKind): AgentDefinition {
  return AGENT_DEFINITIONS[agent];
}

/** High-risk full access is currently offered only for DeepSeek Harness. */
export function supportsFullAccess(agent: AgentKind): boolean {
  return agent === 'deepseek';
}
