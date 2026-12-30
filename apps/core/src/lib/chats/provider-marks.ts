// Presentation only. The profile and its permissions always come from the provider registry.
export const marks = {
  'amp-acp': { label: 'Amp', color: true },
  agy: { label: 'Antigravity', color: true, alias: 'antigravity-acp' },
  auggie: { label: 'Auggie CLI' },
  autohand: { label: 'Autohand Code' },
  bob: { label: 'Bob' },
  claude: { label: 'Claude Code', alias: 'claude-acp' },
  cline: { label: 'Cline' },
  'codebuddy-code': { label: 'Codebuddy Code', color: true },
  codex: { label: 'Codex', color: true, alias: 'codex-acp' },
  'cortex-code': { label: 'Cortex Code' },
  'corust-agent': { label: 'Corust Agent' },
  'crow-cli': { label: 'crow-cli' },
  'cursor-agent': { label: 'Cursor', alias: 'cursor' },
  deepagents: { label: 'DeepAgents' },
  devin: { label: 'Devin', color: true },
  dimcode: { label: 'DimCode' },
  dirac: { label: 'Dirac' },
  'factory-droid': { label: 'Factory Droid' },
  'fast-agent': { label: 'fast-agent' },
  gemini: { label: 'Gemini CLI', color: true },
  'github-copilot-cli': { label: 'GitHub Copilot' },
  'gitlab-duo': { label: 'GitLab Duo' },
  'glm-acp-agent': { label: 'GLM Agent', color: true },
  goose: { label: 'goose' },
  grok: { label: 'Grok Build', alias: 'grok-build' },
  harn: { label: 'Harn' },
  junie: { label: 'Junie', color: true },
  kilo: { label: 'Kilo' },
  kimchi: { label: 'Kimchi' },
  'kimi-code': { label: 'Kimi Code', color: true },
  'kiro-cli': { label: 'Kiro CLI', color: true, alias: 'kiro' },
  'minimax-code': { label: 'MiniMax Code', color: true },
  'minion-code': { label: 'Minion Code' },
  'mistral-vibe': { label: 'Mistral Vibe', color: true },
  muse: { label: 'Muse Code', alias: 'muse-code' },
  nova: { label: 'Nova', color: true },
  opencode: { label: 'OpenCode' },
  pi: { label: 'pi ACP', alias: 'pi-acp' },
  poolside: { label: 'Poolside', color: true },
  qoder: { label: 'Qoder CLI' },
  'qwen-code': { label: 'Qwen Code', color: true },
  sigit: { label: 'siGit Code' },
  stakpak: { label: 'Stakpak' },
  vtcode: { label: 'VT Code' },
  ollama: { label: 'Ollama' },
  lmstudio: { label: 'LM Studio' }
};

export type ProviderMarkId = keyof typeof marks;

export function markPath(id: ProviderMarkId) {
  return ['agy', 'grok', 'claude', 'ollama', 'lmstudio'].includes(id)
    ? '/' + id + '-mark.svg'
    : '/chat-marks/' + id + '.svg';
}

const normalized = (name: string) => name.toLowerCase().replace(/[ ._-]/g, '');
const aliases = new Map<string, ProviderMarkId>();
for (const id of Object.keys(marks) as ProviderMarkId[]) {
  const mark = marks[id];
  for (const alias of [id, mark.label, ...('alias' in mark ? [mark.alias] : [])])
    aliases.set(normalized(alias), id);
}
aliases.set('googleantigravity', 'agy');
aliases.set('claudeagent', 'claude');
aliases.set('claudeagentacp', 'claude');
aliases.set('copilot', 'github-copilot-cli');
aliases.set('vibe', 'mistral-vibe');

// Match whole known names only. Never turn a custom agent's name into an asset URL.
export function acpMark(name: string) {
  return aliases.get(normalized(name));
}
