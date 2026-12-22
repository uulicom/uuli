import { createHash, createHmac, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { chatServers, CODEX_BUILTINS_OFF, CODEX_MEMORY_OFF, toolArgs } from '../agent-tools.ts';
import { chatPreview } from '../ai/chat-driver.ts';
import { codexApp } from '../ai/codex-app.ts';
import { runCli } from '../ai/run.ts';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { addable } from '../live/write-scope.ts';
import {
  commonDir,
  checkoutFetched,
  previewHead,
  pristine,
  type Worktree
} from '../live/worktree.ts';
import * as github from '../live/github.ts';
import { githubLedger } from '../live/pull-watch.ts';
import { githubKey, withGithubLogin } from '../live/github-profile.ts';

export const picker = z.object({
  folder: z.string().regex(/^[a-z0-9-]{1,80}$/),
  project: z.string().min(1),
  kind: z.enum(['linear', 'issues', 'pulls'])
});
type Request = z.infer<typeof picker>;
export interface Pin {
  repo: string;
  number: number;
  sha: string;
  projectId: string;
}
type Ticket = { title: string; pin?: Pin };
const secret = randomBytes(32);
function digest(...data: unknown[]) {
  return createHmac('sha256', secret).update(JSON.stringify(data)).digest('hex');
}
function brief(key: string, title: string, body: unknown) {
  const words =
    key +
    ' ' +
    title.trim().slice(0, 300) +
    (typeof body === 'string' && body.trim() ? '\n' + body.trim() : '');
  return words.length > 3000 ? words.slice(0, 2999) + '…' : words.trim();
}
export function githubTickets(
  data: unknown,
  repo: string,
  pulls: boolean,
  projectId: string
): Ticket[] {
  if (!Array.isArray(data)) throw Error();
  return data.slice(0, 100).flatMap((row) => {
    const number = row?.number;
    const url = 'https://github.com/' + repo + (pulls ? '/pull/' : '/issues/') + number;
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      row.pull_request ||
      row.html_url?.toLowerCase() !== url.toLowerCase() ||
      typeof row.title !== 'string'
    )
      return [];
    const sha = row.head?.sha;
    if (pulls && (!/^[a-f0-9]{40}$/.test(sha) || !github.trustedPull(row, repo, sha))) return [];
    return [
      {
        title: brief(url, row.title, row.body),
        pin: pulls ? { repo, number, sha, projectId } : undefined
      }
    ];
  });
}
export function linearTickets(value: unknown): Ticket[] {
  const result = z
    .object({
      structuredContent: z.unknown().optional(),
      content: z.array(z.object({ text: z.string() })).optional()
    })
    .parse(value);
  const raw = result.structuredContent ?? result.content?.[0]?.text;
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const rows = z
    .array(
      z.object({
        identifier: z.string(),
        title: z.string(),
        description: z.string().nullish(),
        url: z.string()
      })
    )
    .parse(data?.issues ?? data);
  return rows
    .slice(0, 50)
    .flatMap((r) =>
      /^[A-Z][A-Z0-9]{0,14}-[1-9]\d{0,9}$/.test(r.identifier) &&
      /^https:\/\/linear\.app\/[\w-]+\/issue\//.test(r.url) &&
      r.url.split('/')[5] === r.identifier
        ? [{ title: brief(r.url.split('/').slice(0, 6).join('/'), r.title, r.description) }]
        : []
    );
}

async function linear(agent: AgentChoice, server: string, keychain: boolean) {
  const gate = await openGate('service-request');
  const row = await recorded(
    { gate, to: 'Linear', profile: null, model: null, tools: false, bytes: 0, pieces: 0 },
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'uuli-picker-'));
      try {
        const args = (profileDir?: string) => [
          'app-server',
          '--listen',
          'stdio://',
          ...CODEX_BUILTINS_OFF,
          ...CODEX_MEMORY_OFF,
          '--disable',
          'hooks',
          '--disable',
          'plugins',
          '--disable',
          'multi_agent',
          '--disable',
          'goals',
          '--enable',
          'tool_call_mcp_elicitation',
          '--enable',
          'apps',
          '-c',
          'apps._default.default_tools_approval_mode="prompt"',
          '-c',
          'web_search="disabled"',
          ...toolArgs({ ...agent, profileDir }, false, cwd)
        ];
        let result: unknown;
        const out = await runCli({
          cli: 'codex',
          agent,
          args: args(agent.profileDir),
          argsForCodexHome: args,
          cwd,
          input: '',
          ms: 30000,
          codexKeychain: keychain,
          driver: codexApp({
            cwd,
            images: [],
            schema: null,
            system: '',
            prompt: '',
            servers: {
              [server]: {
                url: 'https://mcp.linear.app/mcp',
                enabled: true,
                default_tools_approval_mode: 'prompt'
              }
            },
            linearList: { server, receive: (value) => (result = value) }
          })
        });
        if (out.code !== 0 || !result) throw Error();
        return { ok: true, tokens: null, value: linearTickets(result) };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    }
  );
  if (!('out' in row)) throw Error();
  return row.out.value;
}

async function scope({ folder, project, kind }: Request) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const { defaults } = await resolvedFolder(mem.db, folder);
  if (
    !access?.agent ||
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    defaults.connectors === false ||
    defaults.project !== project ||
    !(await fullTextAllowed(access))
  )
    throw Error();
  const root = addable(project, access);
  if (!root.ok || root.kind !== 'code') throw Error();
  const common = commonDir(root.path);
  if (!common || !addable(dirname(common), access).ok) throw Error();
  const agent = access.agent;
  if (kind === 'linear') {
    const preview = await chatPreview(agent);
    if (agent.cli !== 'codex' || !preview?.connectors) throw Error();
    const server = Object.entries(chatServers(agent)).find(
      ([, v]) => (v as { url: string }).url === 'https://mcp.linear.app/mcp'
    )?.[0];
    if (!server) throw Error();
    return {
      binding: digest(root.path, common, agent.profileDir, server, preview.keychain),
      list: () => linear(agent, server, !!preview.keychain)
    };
  }
  const repo = await github.origin(root.path);
  const login = (await mem.getSetting<string>(githubKey(folder))) ?? '';
  const projectId = createHash('sha256')
    .update(JSON.stringify([folder, root.path, common, repo, login]))
    .digest('hex');
  const call = <T>(work: () => Promise<T>) =>
    githubLedger(Buffer.byteLength(repo), () => withGithubLogin(login, github.signedInUser, work));
  return {
    projectId,
    path: root.path,
    common,
    binding: digest(root.path, common, repo, login),
    repo,
    login,
    call,
    list: () =>
      call(async () =>
        githubTickets(
          await github.openTickets(repo, kind === 'pulls'),
          repo,
          kind === 'pulls',
          projectId
        )
      )
  };
}

export const selection = z.object({
  kind: picker.shape.kind,
  number: z.number().int().positive().optional(),
  sha: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  proof: z.string().length(64)
});
function signedTicket(request: Request, binding: string, { title, pin }: Ticket) {
  const { folder, project, kind } = request;
  const sha = pin?.sha;
  return {
    title,
    selection: {
      kind,
      sha,
      number: pin?.number,
      proof: digest(folder, project, kind, binding, title, sha, pin?.number)
    }
  };
}
export async function listTickets(request: Request) {
  const source = await scope(request);
  const rows = await source.list();
  if ((await scope(request)).binding !== source.binding) throw Error();
  return rows
    .filter((t) => !hasToken(t.title))
    .map((t) => signedTicket(request, source.binding, t));
}
export async function reviewedTicket(
  request: Request,
  title: string,
  selected: z.infer<typeof selection>
) {
  const source = await scope(request);
  const { folder, project, kind } = request;
  if (
    selected.proof !==
    digest(folder, project, kind, source.binding, title, selected.sha, selected.number)
  )
    throw Error();
  if (kind === 'pulls') {
    if (!source.repo || !source.projectId || !selected.sha || !selected.number) throw Error();
    return {
      repo: source.repo,
      projectId: source.projectId,
      number: selected.number,
      sha: selected.sha
    };
  }
}

export async function materialize(
  pin: Pin,
  tree: Worktree,
  allowed: () => Promise<boolean>,
  git = {
    origin: github.origin,
    verifiedPull: github.verifiedPull,
    fetchPull: github.fetchPull,
    checkoutFetched,
    previewHead,
    pristine
  }
) {
  const { repo, number, sha } = pin;
  if (
    !(await allowed()) ||
    (await git.origin(tree.folder)) !== repo ||
    !(await git.verifiedPull(repo, number, sha))
  )
    throw Error();
  if ((await git.previewHead(tree)) !== sha) {
    if (
      !(await git.pristine(tree)) ||
      !(await allowed()) ||
      (await git.fetchPull(tree.common, repo, number)) !== sha ||
      !(await git.checkoutFetched(tree, sha, allowed))
    )
      throw Error();
  }
  if (
    !(await allowed()) ||
    (await git.previewHead(tree)) !== sha ||
    !(await git.pristine({ ...tree, initial: sha }))
  )
    throw Error();
}
export async function checkoutTicket(
  request: Request,
  pin: Pin,
  tree: Worktree,
  current: () => Promise<boolean>
) {
  const allowed = async () => {
    const source = await scope(request);
    return (
      tree.source === source.path &&
      tree.common === source.common &&
      source.projectId === pin.projectId &&
      source.repo === pin.repo &&
      (await current())
    );
  };
  const source = await scope(request);
  if (!source.call || !(await allowed())) throw Error();
  await source.call(() => materialize(pin, tree, allowed));
}
