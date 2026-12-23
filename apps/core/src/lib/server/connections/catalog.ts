import { toolTokens } from '../tool-tokens.ts';
import { compactSchema } from '../tool-schema.ts';
import { z } from 'zod';
import { draft, slug, keys, type Tool, type Account, https } from '../../connections.ts';
/** Windows supports reviewed HTTPS accounts. Check both new and saved
 * configurations, including databases restored from another computer. */
export function supportedConfig(config: Account['config'], os = process.platform) {
  return (
    os !== 'win32' ||
    (!('command' in config) && 'url' in config && https.safeParse(config.url).success)
  );
}

const credential = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .regex(/^[^\r\n\0]*$/);
export const oauthClient = z
  .strictObject({
    client_id: credential,
    client_secret: credential.optional()
  })
  .transform((client) => ({
    ...client,
    token_endpoint_auth_method: client.client_secret ? 'client_secret_post' : 'none'
  }));
export const create = draft
  .extend({
    slug,
    client: oauthClient.optional(),
    secrets: z.record(
      z.string(),
      z
        .string()
        .min(1)
        .max(8192)
        .regex(/^[^\r\n\0]*$/)
    )
  })
  .refine(
    ({ config, secrets, client }) =>
      (!client || ('auth' in config && config.auth === 'oauth')) &&
      (!('auth' in config) || config.auth !== 'headers' || !!config.headerNames?.length) &&
      keys(config).every((k) => Object.hasOwn(secrets, k)) &&
      Object.keys(secrets).length === keys(config).length
  );
export function classify(
  tools: {
    name: string;
    description?: string;
    inputSchema: unknown;
    annotations?: { readOnlyHint?: boolean };
  }[],
  prior: Tool[]
): Tool[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description?.slice(0, 1000) ?? '',
    inputSchema: t.inputSchema,
    access: t.annotations?.readOnlyHint === true ? 'read' : 'write',
    accessOverride: prior.find((p) => p.name === t.name)?.accessOverride
  }));
}
export const resultLimit = 50_000;

// Keep short parameter hints when longer prose or a regex consumes the budget.
function fitTool(tool: Tool, room: number, first: boolean) {
  for (const omitPatterns of first ? [false, true] : [false]) {
    for (const limit of [512, 128, 0]) {
      const description = omitPatterns
        ? 'Patterns omitted. The server still validates inputs.'
        : limit === 512
          ? tool.description
          : tool.description.slice(0, limit);
      const hit = {
        ...tool,
        description,
        inputSchema: compactSchema(tool.inputSchema, limit, omitPatterns)
      };
      const length = JSON.stringify(hit).length;
      if (length <= room) return { hit, length };
    }
  }
  if (!first) return;
  const hit = { ...tool, description: 'Schema too large to display.', inputSchema: null };
  const length = JSON.stringify(hit).length;
  if (length <= room) return { hit, length };
}

export function discover(tools: Tool[], write: boolean, query = '') {
  const visible = tools.filter((t) => write || (t.accessOverride ?? t.access) === 'read');
  const term = query.trim().toLowerCase();
  if (!term) {
    const summary = {
      total: visible.length,
      tools: visible.map(({ name, description }) => ({
        name,
        description: description.replace(/\s+/g, ' ').slice(0, 100)
      }))
    };
    if (JSON.stringify(summary).length <= resultLimit) return summary;
    const names: { name: string }[] = [];
    let size = JSON.stringify({ ...summary, tools: [] }).length;
    for (const { name } of visible) {
      size += JSON.stringify({ name }).length + Number(names.length > 0);
      if (size > resultLimit) break;
      names.push({ name });
    }
    return { ...summary, tools: names };
  }
  const parts = toolTokens(query);
  const words = [...new Set(parts)];
  const ranked = visible
    .map((tool) => {
      const name = toolTokens(tool.name);
      const description = tool.description.toLowerCase();
      const exact =
        tool.name.toLowerCase() === term
          ? 2
          : parts.length && name.join('') === parts.join('')
            ? 1
            : 0;
      const matches = words.reduce(
        (sum, w) => sum + (name.includes(w) ? 2 : name.some((n) => n.includes(w)) ? 1 : 0),
        0
      );
      const mentions = words.filter((w) => description.includes(w)).length;
      const read = Number((tool.accessOverride ?? tool.access) === 'read');
      return { tool, exact, matches, mentions, read };
    })
    .filter((hit) => hit.exact || hit.matches || hit.mentions)
    .sort(
      (a, b) =>
        b.exact - a.exact || b.matches - a.matches || b.mentions - a.mentions || b.read - a.read
    );

  const hits: Tool[] = [];
  let size = 2;
  for (const { tool } of ranked) {
    const separator = Number(hits.length > 0);
    const fit = fitTool(tool, resultLimit - size - separator, !hits.length);
    if (!fit) continue;
    size += fit.length + separator;
    hits.push(fit.hit);
    if (hits.length === 12) break;
  }
  return hits;
}
