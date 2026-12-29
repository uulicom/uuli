import { WorkflowError } from './errors.ts';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { chatServers } from '../agent-tools.ts';
import { chatPreview } from '../ai/chat-driver.ts';
import { listLinearIssues } from '../ai/call.ts';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { addable } from '../live/write-scope.ts';
import {
  commonDir,
  inspectProjectGit,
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
  if (!Array.isArray(data)) throw new WorkflowError('provider_failed');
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
      const result = await listLinearIssues(agent, server, keychain);
      return { ok: true, tokens: null, value: linearTickets(result) };
    }
  );
  if (!('out' in row)) throw new WorkflowError('provider_failed');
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
    throw new WorkflowError('permission_denied');
  const root = addable(project, access);
  if (!root.ok || root.kind !== 'code') throw new WorkflowError('permission_denied');
  const common = commonDir(root.path);
  if (!common || !addable(dirname(common), access).ok) throw new WorkflowError('permission_denied');
  const agent = access.agent;
  if (kind === 'linear') {
    const preview = await chatPreview(agent);
    if (agent.cli !== 'codex' || !preview?.connectors)
      throw new WorkflowError('provider_unavailable');
    const server = Object.entries(chatServers(agent)).find(
      ([, v]) => (v as { url: string }).url === 'https://mcp.linear.app/mcp'
    )?.[0];
    if (!server) throw new WorkflowError('provider_unavailable');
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
  if ((await scope(request)).binding !== source.binding)
    throw new WorkflowError('permission_denied');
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
    throw new WorkflowError('permission_denied');
  if (kind === 'pulls') {
    if (!source.repo || !source.projectId || !selected.sha || !selected.number)
      throw new WorkflowError('permission_denied');
    return {
      repo: source.repo,
      projectId: source.projectId,
      number: selected.number,
      sha: selected.sha
    };
  }
}

// Only the ticket picker can authorize this fetch. A worker or model can
// reference its local commit later, but never choose a remote or a refspec.
export async function preparePull(folder: string, project: string, pin: Pin) {
  const request = { folder, project, kind: 'pulls' as const };
  const source = await scope(request);
  const allowed = async () => (await scope(request)).projectId === pin.projectId;
  if (
    !source.call ||
    !source.path ||
    !source.common ||
    source.repo !== pin.repo ||
    source.projectId !== pin.projectId
  )
    throw new WorkflowError('permission_denied');
  const { path, common } = source;
  await source.call(async () => {
    if (!(await allowed()) || !(await github.verifiedPull(pin.repo, pin.number, pin.sha)))
      throw new WorkflowError('permission_denied');
    const local = async () =>
      (
        await inspectProjectGit(path, common, [
          '--no-replace-objects',
          'rev-parse',
          '--verify',
          pin.sha + '^{commit}'
        ])
      )?.trim() === pin.sha;
    if (
      !(await local()) &&
      (!(await allowed()) || (await github.fetchPull(common, pin.repo, pin.number)) !== pin.sha)
    )
      throw new WorkflowError(
        'worktree_create_failed',
        'Select the pull request again. Its head changed or could not be fetched.'
      );
    if (!(await allowed()) || !(await local())) throw new WorkflowError('worktree_create_failed');
  });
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
    throw new WorkflowError('worktree_create_failed');
  if ((await git.previewHead(tree)) !== sha) {
    if (
      !(await git.pristine(tree)) ||
      !(await allowed()) ||
      (await git.fetchPull(tree.common, repo, number)) !== sha ||
      !(await git.checkoutFetched(tree, sha, allowed))
    )
      throw new WorkflowError('worktree_create_failed');
  }
  if (
    !(await allowed()) ||
    (await git.previewHead(tree)) !== sha ||
    !(await git.pristine({ ...tree, initial: sha }))
  )
    throw new WorkflowError('worktree_create_failed');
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
  if (!source.call || !(await allowed())) throw new WorkflowError('permission_denied');
  await source.call(() => materialize(pin, tree, allowed));
}

/** A verified merge from the sign-off drawer, never a ref from a model. */
export type WaveMerge = { repo: string; account: string; sha: string };

export async function waveCommits(
  request: Request,
  merges: WaveMerge[],
  current: () => Promise<boolean>
) {
  const source = await scope(request);
  if (!source.call || !source.repo || !source.common) throw new WorkflowError('permission_denied');
  const { repo, common } = source;
  const allowed = async () =>
    (await current()) && (await scope(request)).projectId === source.projectId;
  return source.call(async () => {
    const account = await github.account();
    const required: string[] = [];
    for (const m of merges) {
      if (!account || m.repo !== repo || m.account !== account || !(await allowed()))
        throw new WorkflowError('permission_denied');
      if ((await github.fetchMerge(common, repo, m.sha)) !== m.sha || !(await allowed()))
        throw new WorkflowError('worktree_create_failed');
      required.push(m.sha);
    }
    return required;
  });
}
