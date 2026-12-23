import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentCli } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { findTool, isSandboxed, os, pathDirs, run } from '@uuli/platform';
import type { ProviderProgress, WelcomeAgent } from '#lib/api.ts';
import { ownProfileDir } from '../agent-env.ts';
import { openGate } from '../gate/index.ts';
import { readHome } from '../homes.ts';
import { recorded } from './ledger.ts';

// Verify the entire bootstrap before giving it to a shell. Review changed scripts
// before updating these hashes. The client never supplies a URL, path or command.
const vendors = {
  claude: {
    label: 'Claude Code',
    url: 'https://claude.ai/install.sh',
    digest: '2c5506d110560bf618bbe88f678f2c2a0047c86a9c6585fc84976120b1de0b44'
  },
  codex: {
    label: 'Codex',
    url: 'https://chatgpt.com/codex/install.sh',
    digest: 'a1b306ce2341477eb7d1394055936020e2e1e2889ef02381b2265b57b37b991d'
  },
  grok: {
    label: 'Grok Build',
    url: 'https://x.ai/cli/install.sh',
    digest: '1ae5b99d9e0dd6e32d8ace4fc44508346974c281ad1a53e946b36bccee268619'
  }
} as const;

type Job = { id: string; progress: ProviderProgress };
type InstallableCli = keyof typeof vendors;
const jobs = new Map<AgentCli, Job>();
const realMac = () => os === 'darwin' && !isSandboxed() && readHome() === homedir();

// Include the default folder only as the destination of an explicit install.
// Discovery never downloads anything or runs a tool.
export function installationChoices(clients: WelcomeAgent[]): WelcomeAgent[] {
  if (!realMac()) return clients;
  const choices = clients.filter((a) => a.path && !jobs.get(a.cli)?.progress.pending);
  for (const cli of Object.keys(vendors) as InstallableCli[]) {
    if (choices.some((a) => a.cli === cli)) continue;
    choices.push({
      cli,
      label: vendors[cli].label,
      path: null,
      version: null,
      install: true,
      installing: jobs.get(cli)?.progress.pending,
      profiles: [
        {
          dir: defaultProfileDir(homedir(), cli),
          label: 'Default',
          account: null,
          connected: false,
          primary: false,
          transcriptBytes: 0
        }
      ]
    });
  }
  return choices;
}

export function installationProgress(id: unknown) {
  return [...jobs.values()].find((j) => j.id === id)?.progress;
}

export function installProvider(cli: AgentCli): ProviderProgress {
  if (!realMac() || !Object.hasOwn(vendors, cli))
    return { ok: false, message: 'Install from Uuli on your Mac.' };
  const target = cli as InstallableCli;
  const active = jobs.get(target)?.progress;
  if (active?.pending) return active;
  const id = randomUUID();
  const job: Job = {
    id,
    progress: { ok: false, pending: id, message: 'Downloading the installer…' }
  };
  jobs.set(target, job);
  // Leaving the picker must not interrupt an install or start a login in the background.
  void install(target, job).catch(() => {
    job.progress = { ok: false, message: 'Couldn’t finish the install. Try again.' };
  });
  return job.progress;
}

async function install(cli: InstallableCli, job: Job) {
  const dirs = await pathDirs();
  const home = homedir();
  const vendor = vendors[cli];
  if (findTool(cli, dirs)) {
    job.progress = { ok: true, message: 'Already installed.' };
    return;
  }
  for (const dir of [
    join(home, '.' + cli),
    ...(cli === 'grok'
      ? [join(home, '.grok', 'bin')]
      : [join(home, '.local'), join(home, '.local', 'bin')])
  ]) {
    const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (info && (!info.isDirectory() || !ownProfileDir(dir, home))) {
      job.progress = {
        ok: false,
        message:
          'The installation folder is linked or shared. Use the provider’s installer, then check again.'
      };
      return;
    }
  }

  const gate = await openGate('install');
  const result = await recorded(
    {
      gate,
      to: 'installer:' + cli,
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(vendor.url),
      pieces: 1
    },
    async () => {
      const env = installerEnv(home);
      const options = { cwd: home, env };
      const download = await run(
        '/usr/bin/curl',
        [
          '-q',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--fail',
          '--silent',
          '--show-error',
          '--location',
          '--retry',
          '2',
          '--max-time',
          '40',
          '--max-filesize',
          '524288',
          vendor.url
        ],
        { ...options, timeoutMs: 135000, maxBuffer: 524288 }
      );
      const answer = await verifiedInstall(
        download.ok ? download.stdout : null,
        vendor.digest,
        async (input) => {
          job.progress.message = 'Installing ' + vendor.label + ' on this Mac…';
          // Only the verified vendor script goes to stdin. Neither shell takes a command argument.
          return new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
            const child = execFile(
              cli === 'codex' ? '/bin/sh' : '/bin/bash',
              ['-s'],
              {
                ...options,
                shell: false,
                encoding: 'utf8',
                maxBuffer: 64 * 1024 * 1024,
                killSignal: 'SIGKILL'
              },
              (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })
            );
            child.stdin?.on('error', () => resolve({ ok: false, stdout: '', stderr: '' }));
            child.stdin?.end(input);
          });
        },
        () => !!findTool(cli, dirs)
      );
      return { ...answer, tokens: null };
    }
  );
  job.progress =
    result.ledgerId === null
      ? { ok: false, message: 'Uuli couldn’t record this install. Try again.' }
      : { ok: result.out.ok, message: result.out.message };
}

export function installerEnv(home: string): NodeJS.ProcessEnv {
  // The providers already install in folders Uuli searches, even from Finder.
  return {
    HOME: home,
    PATH:
      '/usr/bin:/bin:/usr/sbin:/sbin:' + join(home, '.local/bin') + ':' + join(home, '.grok/bin'),
    SHELL: '/bin/zsh',
    CODEX_NON_INTERACTIVE: '1',
    LANG: 'en_US.UTF-8'
  };
}

export async function verifiedInstall(
  script: string | null,
  digest: string,
  start: (script: string) => Promise<{ ok: boolean; stderr: string; stdout: string }>,
  found: () => boolean
) {
  if (!script)
    return {
      ok: false,
      message: 'Couldn’t download the installer. Check your connection and try again.'
    };
  if (createHash('sha256').update(script).digest('hex') !== digest)
    return {
      ok: false,
      message:
        'The installer changed. Uuli didn’t run it. Update Uuli or use the provider’s instructions.'
    };
  const result = await start(script);
  if (!result.ok) {
    const diagnostic = result.stderr + '\n' + result.stdout;
    if (/permission denied|not permitted|EACCES/i.test(diagnostic))
      return {
        ok: false,
        message:
          'The installer can’t write to your home folder. Check folder permissions and try again.'
      };
    if (/no space left|disk full|ENOSPC/i.test(diagnostic))
      return { ok: false, message: 'Free some space on this Mac and try again.' };
    return {
      ok: false,
      message: 'The provider couldn’t finish the install. Try again or follow its instructions.'
    };
  }
  if (!found())
    return {
      ok: false,
      message:
        'The installer finished but Uuli can’t find the tool. Check again or use the provider’s instructions.'
    };
  return { ok: true, message: 'Installed.' };
}
