// The Settings sections' words. Pure, so the tests run them with plain Node; for the words that
// name the computer, each component passes in the computer's words from the page's store.
import type { AgentCli, DeepChoice } from '@uuli/contract';
import type { Words } from '#lib/platform.ts';
import type { ConnectionIssue, ConnectReport, DoctorStepId } from '#lib/server/ai/acp/connect.ts';
import type { AcpSpec } from '#lib/server/ai/acp/registry.ts';

const acpIssues: Record<ConnectionIssue, string> = {
  review: 'This review expired. Review the agent again.',
  private: 'Private mode is on. Turn it off to connect an agent.',
  verify: 'Uuli couldn’t verify this program. Check the installation and review it again.',
  start: 'Uuli couldn’t start the agent. Open its CLI once, then try again.',
  initialize: 'The agent didn’t finish starting ACP. Check its version and launch arguments.',
  session: 'The agent started ACP but couldn’t open a session. Try a new session in its CLI.',
  auth: 'The agent needs you to sign in. Sign in through its CLI, then try again.',
  save: 'The agent responded, but Uuli couldn’t save the connection. Check for a duplicate name.'
};

export const ACP_DOCTOR_STEP_LABEL: Record<DoctorStepId, string> = {
  verify: 'Program verified',
  start: 'Sandbox started',
  initialize: 'ACP handshake',
  session: 'Sign-in & session',
  tools: 'Uuli tools'
};

const acpSignInHints: Partial<Record<NonNullable<AcpSpec['preset']>, string>> = {
  agy: 'agy auth login',
  opencode: 'opencode auth login',
  'cursor-agent': 'cursor-agent login',
  gemini: 'gemini',
  'kiro-cli': 'kiro-cli login',
  muse: 'muse login',
  pi: 'pi auth login'
};

export function acpSignInHint(preset?: AcpSpec['preset']): string | null {
  return preset ? (acpSignInHints[preset] ?? null) : null;
}

// Closed, privacy-safe plain-text summary suitable for bug reports.
export function formatAcpReport(report: ConnectReport): string {
  const steps = report.steps.map((s) => `${s.id}:${s.status}`).join(', ');
  return [
    'Uuli ACP compatibility report',
    `Result: ${report.ok ? 'connected' : `failed (${report.issue ?? 'unknown'})`}`,
    `Agent: ${report.agent}`,
    `OS: ${report.platform}`,
    `Version: ${report.version || 'unknown'}`,
    `Tools: ${report.transport}${report.transport === 'http' ? (report.httpVerified ? ' (verified)' : ' (advertised)') : ''}`,
    `Images: ${report.images ? 'yes' : 'no'}`,
    `Models: ${report.modelCount}`,
    `Startup noise: ${report.startupNoise ? 'yes' : 'no'}`,
    `Duration: ${report.ms} ms`,
    `Steps: ${steps}`
  ].join('\n');
}

// Each Windows connection runs in a new sandbox without the CLI’s saved login.
export function acpConnectionIssue(issue: ConnectionIssue, windows: boolean): string {
  if (windows) {
    if (issue === 'auth')
      return 'This agent needs a sign-in. It can’t use your saved login in the Windows sandbox. Choose another agent.';
    if (issue === 'session')
      return 'The agent started but couldn’t open a session in the Windows sandbox. Choose an agent that works without a saved login.';
    if (issue === 'start' || issue === 'initialize')
      return 'This agent couldn’t start in the Windows sandbox. Check that it’s a standalone .exe that works without a saved login.';
  }
  return acpIssues[issue];
}

/** Each AI app's own name, for a line about one this computer may no longer have. */
export const AI_NAME: Record<AgentCli, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  agy: 'Antigravity',
  acp: 'ACP',
  lmstudio: 'LM Studio',
  ollama: 'Ollama'
};

/**
 * "Uuli answers with" when the saved AI is not among those found: its app is gone, or its login
 * folder is. `login` is the label the server gave, so the line names the login as its choice did.
 */
export function answersWithGone(w: Words, cli: AgentCli, login: string): string {
  return `${AI_NAME[cli]} · ${login} is no longer on this ${w.computer}. Pick another, or None.`;
}

/** The line under "What Uuli changed". */
export const changedLine = (w: Words) =>
  w.system === 'Linux'
    ? 'Review files Uuli moved, drafts it wrote and changes from chat, newest first. You can undo eligible changes here. Use Tasks to undo task changes.'
    : `Files Uuli moved, drafts it wrote, and what a chat changed or installed, newest first. Undo puts a change back, moves a draft to the ${w.trash}, or uninstalls a tool. Changes to Tasks are undone there.`;

/** "What Uuli changed" while it is empty. */
export const changedEmpty = (w: Words) => ({
  title: `Uuli hasn't changed anything on this ${w.computer}.`,
  body:
    w.system === 'Linux'
      ? 'When Uuli moves or edits a file, you can review the change here.'
      : 'When you say yes to a plan, ask for a draft, or a chat makes, changes or installs something, it shows here with an Undo.'
});

/** A row's tools line in "What left" when Codex ran a command. */
export const ranACommand = (w: Words) => `Ran a command on this ${w.computer}`;

/** The two "What you ask your AI" switches a save changes. */
type AiSwitches = Pick<DeepChoice, 'aiPrompts' | 'aiTurns'>;

/**
 * What a save of "What you ask your AI" says when it also turned "Everything you type to your AI"
 * off, so the user is told rather than finding it off later. Null for any other save.
 */
export function readsOffLine(before: AiSwitches, after: AiSwitches): string | null {
  return before.aiTurns && !after.aiPrompts
    ? 'Everything you type to your AI is off too. Switch it on again if you want it.'
    : null;
}

/** The line under "Let my AI study how I write". */
export const studyLine = (w: Words) =>
  `Uuli keeps what you wrote yourself on this ${w.computer}, guarded, and your AI reads a small sample to learn your voice. Drafts then sound like you.`;

/** "1 request", "2 requests". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A size in the units people know from Finder. */
export function size(bytes: number): string {
  if (bytes < 1000) return plural(bytes, 'byte', 'bytes');
  const kb = Math.round(bytes / 1000);
  return kb < 1000 ? `${kb} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * "What left this {computer}"'s line for the last 7 days. It says how many requests, never where they
 * went: the week holds ElevenLabs, answers to an AI you connected and approved sends too, and each
 * row names its own place.
 */
export function leftLine(w: Words, week: { calls: number; bytes: number; held: number }): string {
  if (!week.calls) return `Nothing has left this ${w.computer} in the last 7 days.`;
  const sent = `In the last 7 days Uuli sent ${plural(week.calls, 'request', 'requests')}: about ${size(week.bytes)}.`;
  return week.held
    ? `${sent} It held back ${plural(week.held, 'thing', 'things')} by your rules.`
    : sent;
}

/**
 * Whether the AI app can leave its own setup out, as `/api/agent-tools` gives it: null while it
 * reads, or a failed read with the minutes until Uuli reads again.
 */
export type OwnSetupRead =
  { available: boolean | null } | { available: 'failed'; retryMinutes: number };

/**
 * The line under "Let Uuli's calls use your AI app's own setup". A failed read is not "this
 * version cannot", so it never says to update the app.
 */
export function ownSetupLine(s: OwnSetupRead & { app: string }): string {
  if (s.available === 'failed')
    return `Uuli could not check ${s.app}, so requests needing this check are paused. Uuli checks again after ${plural(s.retryMinutes, 'minute', 'minutes')}.`;
  if (s.available === null) return 'Checking what your AI app can do...';
  if (s.available)
    return "On, its own hooks and plugins load on Uuli's calls, as when you use it yourself, and they see what Uuli sends it. Off, the default, Uuli's calls without tools leave them out.";
  return `Your version of ${s.app} can't leave its setup out. Update it to use this.`;
}
