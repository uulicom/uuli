import { z } from 'zod';
import type { AgentDefinition } from '@uuli/contract';

export const slug = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const rule = z.enum(['none', 'read_only', 'follow_folder']);
export const policy = z
  .strictObject({ defaultAccess: rule, byKind: z.record(slug, rule).optional() })
  .optional();
export function defaultRule(role?: string) {
  return ['plan', 'review', 'research', 'verify'].includes(role ?? '')
    ? 'read_only'
    : 'follow_folder';
}
export function effective(
  folder: string | undefined,
  kind: string,
  agent?: Pick<AgentDefinition, 'connections' | 'role'>,
  mode?: string
) {
  const p = agent?.connections;
  const cap =
    p?.byKind && Object.hasOwn(p.byKind, kind)
      ? p.byKind[kind]
      : (p?.defaultAccess ?? defaultRule(agent?.role));
  if (!['read', 'write'].includes(folder ?? '') || cap === 'none') return;
  return folder === 'write' && mode !== 'plan' && cap === 'follow_folder' ? 'write' : 'read';
}
export const directory = [
  ['Linear', 'Issues, projects and cycles', 'mcp.linear.app/mcp', 'linear.app/docs/mcp'],
  [
    'GitHub',
    'Repositories, issues and pull requests',
    'api.githubcopilot.com/mcp/',
    'github.com/github/github-mcp-server'
  ],
  ['Notion', 'Pages and databases', 'mcp.notion.com/mcp', 'developers.notion.com/docs/mcp'],
  [
    'Cloudflare',
    'Cloud resources and deployments',
    'mcp.cloudflare.com/mcp',
    'developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/'
  ],
  [
    'Neon',
    'Postgres branches and queries',
    'mcp.neon.tech/mcp',
    'neon.com/docs/ai/neon-mcp-server'
  ],
  ['Sentry', 'Errors and performance', 'mcp.sentry.dev/mcp', 'docs.sentry.io/product/sentry-mcp/'],
  [
    'Figma',
    'Designs and components',
    'mcp.figma.com/mcp',
    'developers.figma.com/docs/figma-mcp-server/'
  ],
  ['Stripe', 'Payments and customers', 'mcp.stripe.com', 'docs.stripe.com/mcp'],
  [
    'PostHog',
    'Product analytics',
    'mcp.posthog.com/mcp',
    'posthog.com/docs/model-context-protocol'
  ],
  [
    'Slack',
    'Channels and messages',
    'mcp.slack.com/mcp',
    'docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/'
  ],
  [
    'Gmail',
    'Google Workspace mail',
    'gmailmcp.googleapis.com/mcp/v1',
    'developers.google.com/workspace/gmail/api/guides/configure-mcp-server'
  ]
].map(([name, description, url, docs]) => ({
  kind: name.toLowerCase(),
  label: name + ' · Personal',
  description,
  config: {
    url: 'https://' + url,
    docsUrl: 'https://' + docs,
    auth: name === 'GitHub' ? ('bearer' as const) : ('oauth' as const)
  }
}));
export function serviceName(kind: string) {
  return (
    directory.find((d) => d.kind === kind)?.label.split(' ·')[0] ??
    kind
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  );
}
export const slugFor = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
const line = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\x00-\x1f]+$/);
export const https = z.url().refine((s) => {
  const u = new URL(s);
  return u.protocol === 'https:' && !u.password && !u.username && !u.search && !u.hash;
});
const docsUrl = https.optional();
const key = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,80}$/);
const header = z
  .string()
  .regex(/^[A-Za-z][\w-]{0,79}$/)
  .refine((s) => !/^(host|connection|content-length|transfer-encoding|proxy-.*|mcp-.*)$/i.test(s));
const tokenPrefix =
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|sk[-_]|rk_(?:live|test)_|lin_api_|sntry[su]_|sbp_|sup_secret_|ph[xc]_|npm_|AIza|ya29\.|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.)/;
const credentialName =
  /token|password|secret|api[-_]?key|bearer|(?:^|[-_])(?:pat|auth(?:orization)?|credentials?|cookies?|headers?|key|passwd|pwd|dsn|private[-_]?key|access[-_]?key|connection[-_]?string)$/i;
function safeArguments({ command, args }: { command: string; args: string[] }) {
  const executable = command.split('/').at(-1);
  const python = /^python(?:\d+(?:\.\d+)?)?$/.test(executable ?? '');
  let launcher = python || executable === 'npx';
  return args.every((value, index) => {
    if (tokenPrefix.test(value) || /:\/\/.*[@?]/.test(value)) return false;
    // After the launcher hands off, the same flags can carry credentials.
    if (launcher) {
      const packageName = !python && args[index - 1] === '-p';
      if (value === '-' || value === '--' || (!value.startsWith('-') && !packageName))
        launcher = false;
      else if (python && /^-[bBdEhiIOPqRsSuvVx]*[mc]/.test(value)) launcher = false;
      else if (python && value === '-u') return true;
      else if (!python && value === '-p')
        return !!args[index + 1] && !args[index + 1].startsWith('-');
    }
    if (['-e', '--env'].includes(args[index - 1]) && key.safeParse(value).success) return true;
    if (/^-[Hup]/.test(value) || /^(?:bearer|basic|token)\s/i.test(value)) return false;
    if (value.startsWith('-') && credentialName.test(value.split(/[=:\s]/, 1)[0])) return false;
    // Check each assignment, including nested ones like --env=NAME=value.
    for (const [, name] of value.matchAll(/([\w-]+)\s*[=:]/g)) {
      if (credentialName.test(name)) return false;
    }
    return true;
  });
}

export function sensitiveEnv(name: string, value: string) {
  return (
    /key|auth|token|secret|password|cookie|credential|passwd|(?:^|_)(?:pat|pwd|dsn|(?:database|db)_url|connection_?string)$/i.test(
      name
    ) ||
    tokenPrefix.test(value) ||
    /:\/\/[^/?#\s]*@|(?:password|pwd|accesskey|accountkey|api[-_]?key|token|secret)\s*=/i.test(
      value
    )
  );
}

export const draft = z.strictObject({
  kind: slug,
  label: line,
  description: line,
  config: z.union([
    z.strictObject({
      url: https,
      docsUrl,
      auth: z.enum(['none', 'oauth', 'bearer', 'headers']),
      headerNames: z.array(header).optional()
    }),
    z
      .strictObject({
        command: z.string().regex(/^[\w./+-]+$/),
        args: z.array(line).max(48),
        envKeys: z.array(key).optional(),
        secretEnvKeys: z.array(key).optional(),
        docsUrl
      })
      .refine(safeArguments, {
        path: ['args'],
        message: 'Put credentials in secret environment variables instead of command arguments.'
      })
  ])
});
export type Draft = z.infer<typeof draft>;
export type Tool = {
  name: string;
  description: string;
  inputSchema: unknown;
  access: 'read' | 'write';
  accessOverride?: 'read' | 'write';
};
// Fixed marker only. Never pass a credential service's error text to the UI.
export const credentialStoreError = 'credential_store_unavailable';
export type Account = Draft & {
  id: string;
  slug: string;
  tools: Tool[];
  status: string;
  last_error?: string | null;
  updated_at: string;
};
export function keys(c: Draft['config']) {
  return 'url' in c
    ? c.auth === 'bearer'
      ? ['token']
      : c.auth === 'headers'
        ? (c.headerNames ?? [])
        : []
    : [...(c.envKeys ?? []), ...(c.secretEnvKeys ?? [])];
}
const values = z.record(
  z.string(),
  z
    .string()
    .min(1)
    .max(8192)
    .regex(/^[^\r\n\0]*$/)
);
function serverMap(raw: string) {
  const input = JSON.parse(raw);
  return z.record(z.string(), z.unknown()).parse(input.mcpServers ?? input.mcp_servers);
}
export function serverNames(raw: string) {
  return Object.keys(serverMap(raw));
}
export function importServer(raw: string, selected?: string) {
  const servers = serverMap(raw);
  const namesInFile = Object.keys(servers);
  const name = selected ?? (namesInFile.length === 1 ? namesInFile[0] : undefined);
  if (!name || !Object.hasOwn(servers, name)) throw Error('Choose a server.');
  const s = z
    .object({
      url: z.string().optional(),
      command: z.string().optional(),
      args: z.array(z.string()).default([]),
      env: values.default({}),
      headers: values.default({})
    })
    .parse(servers[name]);
  const kind = slugFor(name);
  const secrets = s.url ? s.headers : s.env;
  const names = Object.keys(secrets);
  const sensitive = (k: string) => sensitiveEnv(k, secrets[k]);
  return {
    secrets,
    draft: draft.parse({
      kind,
      label: name,
      description: name + ' tools',
      config: s.url
        ? { url: s.url, auth: names.length ? 'headers' : 'none', headerNames: names }
        : {
            command: s.command,
            args: s.args,
            envKeys: names.filter((k) => !sensitive(k)),
            secretEnvKeys: names.filter(sensitive)
          }
    })
  };
}

export function connectionSummary(
  connections: Array<Pick<Account, 'slug' | 'label' | 'description'> & { access: 'read' | 'write' }>
) {
  return {
    who: 'Connected apps',
    theirs: connections
      .map(
        (a) =>
          a.slug +
          ' (' +
          a.label +
          ', ' +
          (a.access === 'write' ? 'read & write' : 'read only') +
          '): ' +
          a.description
      )
      .join('\n'),
    agentBrief: true as const
  };
}

// Only an exact directory destination may use the short review. Imported
// drafts still need a full review, even if their service name looks familiar.
export function directoryMatch(d: Draft) {
  const config = d.config;
  if (!('url' in config)) return;
  return directory.find(
    (p) => p.kind === d.kind && p.config.url === config.url && p.config.auth === config.auth
  );
}
export function registeredClient(kind: string) {
  return kind === 'gmail' || kind === 'slack';
}
export function connectionClient(id: string, secret: string) {
  if (!id.trim() && !secret) return;
  if (!id.trim()) throw Error('Missing client ID');
  return { client_id: id.trim(), client_secret: secret || undefined };
}

// Input follows the sidebar's sibling order. Keep every row reachable even
// after an interrupted move leaves an orphan or cycle.
export function folderTree<T extends { id: string; parent_id: string | null }>(folders: T[]) {
  const ids = new Set(folders.map((f) => f.id));
  const children = new Map<string | null, T[]>();
  for (const f of folders) {
    const key = f.parent_id && ids.has(f.parent_id) ? f.parent_id : null;
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(f);
  }
  const seen = new Set<string>();
  const rows: { folder: T; depth: number }[] = [];
  function visit(folder: T, depth: number) {
    if (seen.has(folder.id)) return;
    seen.add(folder.id);
    rows.push({ folder, depth });
    for (const child of children.get(folder.id) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const f of folders) visit(f, 0);
  return rows;
}
