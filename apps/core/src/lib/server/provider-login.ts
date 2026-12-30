import { randomUUID } from 'node:crypto';
import type { AgentCli } from '@uuli/contract';
import type { ProviderProgress } from '#lib/api.ts';
import { recorded } from './ai/ledger.ts';
import { openGate } from './gate/index.ts';

const hosts: Record<AgentCli, string[]> = {
  claude: ['claude.ai', 'console.anthropic.com', 'platform.claude.com'],
  codex: ['auth.openai.com'],
  grok: ['auth.x.ai', 'accounts.x.ai', 'accounts.x.com', 'grok.com', 'accounts.grok.com'],
  agy: ['accounts.google.com', 'antigravity.google'],
  acp: [],
  lmstudio: [],
  ollama: []
};

// The CLI normally opens the browser. Offer only its own HTTPS authorization page
// as a fallback, never a localhost callback or an arbitrary URL from diagnostics.
export function providerPage(cli: AgentCli, output: string) {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  for (const [link] of plain.matchAll(/https:\/\/[^\s"'<>\x1b\x07]+/g)) {
    const url = URL.parse(link.replace(/[.)]+$/, ''));
    if (
      url &&
      !url.username &&
      !url.password &&
      !url.port &&
      hosts[cli].includes(url.hostname) &&
      /\/(authorize|oauth|login)(\/|$)/.test(url.pathname) &&
      url.search
    )
      return url.href;
  }
}

export type LoginWatch = {
  signal: AbortSignal;
  output: (channel: 'stdout' | 'stderr', chunk: string) => void;
};

type Login = {
  id: string;
  cli: AgentCli;
  dir: string;
  abort: AbortController;
  progress: ProviderProgress;
};

const jobs = new Map<AgentCli, Login>();

export function loginProgress(id: unknown, cancel: boolean): ProviderProgress {
  const job = [...jobs.values()].find((j) => j.id === id);
  if (!job) return { ok: false, message: 'This sign-in ended. Choose the profile again.' };
  if (cancel && job.progress.pending) {
    job.abort.abort('cancelled');
    jobs.delete(job.cli);
    return { ok: false, message: 'Sign-in cancelled.' };
  }
  return job.progress;
}

export function startLogin(
  cli: AgentCli,
  dir: string,
  launch: (watch: LoginWatch) => Promise<{ ok: boolean }>
): ProviderProgress {
  const active = jobs.get(cli);
  if (active?.progress.pending)
    return active.dir === dir
      ? active.progress
      : { ok: false, message: 'Finish signing in to the other profile first.' };
  const id = randomUUID();
  const job: Login = {
    id,
    cli,
    dir,
    abort: new AbortController(),
    progress: {
      ok: false,
      pending: id,
      message: 'Sign in through your browser. Uuli will check this profile automatically.'
    }
  };
  jobs.set(cli, job);
  void signIn(job, launch);
  return job.progress;
}

async function signIn(job: Login, launch: (watch: LoginWatch) => Promise<{ ok: boolean }>) {
  const { cli, abort } = job;
  const timer = setTimeout(() => abort.abort('timeout'), 5 * 60_000);
  const stop = () => abort.abort('cancelled');
  process.once('exit', stop);
  let message = 'Sign-in didn’t finish. Choose the profile to try again.';
  let ok = false;
  try {
    const gate = await openGate('provider-login');
    const result = await recorded(
      { gate, to: 'login:' + cli, profile: null, model: null, tools: false, bytes: 0, pieces: 0 },
      async () => {
        if (abort.signal.aborted) return { ok: false, tokens: null };
        const pending = { stdout: '', stderr: '' };
        const answer = await launch({
          signal: abort.signal,
          output(channel, chunk) {
            if (abort.signal.aborted) return;
            pending[channel] = (pending[channel] + chunk).slice(-16384);
            // A URL at the end of a chunk may grow on the next read.
            const page = providerPage(cli, pending[channel]);
            if (page) job.progress.signInUrl = page;
          }
        });
        return { ok: answer.ok && !abort.signal.aborted, tokens: null };
      },
      abort.signal
    );
    if (result.ledgerId === null) message = 'Uuli couldn’t record this sign-in. Try again.';
    else ok = result.out.ok;
  } catch {
    // A provider error may contain a sign-in link or account information.
  } finally {
    clearTimeout(timer);
    process.off('exit', stop);
    if (abort.signal.aborted)
      message =
        abort.signal.reason === 'timeout'
          ? 'Sign-in timed out. Choose the profile to try again.'
          : 'Sign-in cancelled.';
    job.progress = { ok, message: ok ? '' : message };
    if (jobs.get(cli) === job)
      setTimeout(() => {
        if (jobs.get(cli) === job) jobs.delete(cli);
      }, 60_000).unref();
  }
}
