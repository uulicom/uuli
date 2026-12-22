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
    z.strictObject({
      command: z.string().regex(/^[\w./+-]+$/),
      args: z
        .array(
          line.refine((s) => !/(token|password|secret|api[-_]?key|bearer|:\/\/.*[@?])/i.test(s))
        )
        .max(48),
      envKeys: z.array(key).optional(),
      secretEnvKeys: z.array(key).optional(),
      docsUrl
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
export type Account = Draft & {
  id: string;
  slug: string;
  tools: Tool[];
  status: string;
  updated_at: string;
};
export function keys(c: Draft['config']) {
  if (
    'url' in c &&
    c.auth === 'oauth' &&
    directory.some((d) => (d.kind === 'gmail' || d.kind === 'slack') && d.config.url === c.url)
  )
    return ['client_id', 'client_secret'];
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
  const sensitive = (k: string) => /key|auth|token|secret|password|cookie|credential/i.test(k);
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
