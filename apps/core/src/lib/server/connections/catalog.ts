import { z } from 'zod';
import { draft, slug, keys, type Tool } from '../../connections.ts';
export const create = draft
  .extend({
    slug,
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
    ({ config, secrets }) =>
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
export function discover(tools: Tool[], write: boolean, query = '') {
  const visible = tools.filter((t) => write || (t.accessOverride ?? t.access) === 'read');
  const term = query.trim().toLowerCase();
  if (!term)
    return {
      total: visible.length,
      tools: visible.map(({ name, description }) => ({
        name,
        description: description.replace(/\s+/g, ' ').slice(0, 100)
      }))
    };
  const words = [...new Set(term.split(/\s+/))];
  return visible
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const text = name + ' ' + tool.description.toLowerCase();
      const score = name === term ? Infinity : words.filter((word) => text.includes(word)).length;
      return { tool, score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((hit) => hit.tool);
}
