import { z } from 'zod';
import {
  dependencyCommands,
  environmentPath,
  examplePath,
  setupProblem,
  type Setup
} from './development.ts';
import { validRepoIcon } from './project-icon.ts';

export const configSources = ['uuli.json', '.uuli/config.json', 't3.json'] as const;
export type ConfigSource = (typeof configSources)[number];

// Only values that can be represented by the local preview controls. A repository
// cannot provide credentials, process environment, a browser or permission flags.
const label = z
  .string()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,47}$/u)
  .refine((v) => v === v.trim());
const files = z
  .array(z.string().refine(environmentPath))
  .max(32)
  .refine((v) => new Set(v).size === v.length);
const install = z.enum(dependencyCommands).exclude(['']);
const devCommand = z
  .string()
  .min(1)
  .max(300)
  .refine((v) => v === v.trim());
const service = z.strictObject({
  name: label,
  command: devCommand,
  port: z.number().int().min(1024).max(65535).optional(),
  readinessPath: z.string().max(512).optional(),
  acceptedStatuses: z.array(z.number().int().min(200).max(499)).min(1).max(16).optional(),
  launchUrl: z.string().max(550).optional(),
  files: files.default([])
});
// Checks are local references. Use exact named scripts, with no free-form arguments.
const checkCommand = z
  .string()
  .max(180)
  .regex(
    /^(?:(?:npm|pnpm|bun|yarn) (?:run )?[\w-]+(?:[:.][\w-]+)*|(?:cargo|go) (?:test|check)|pytest|make (?:test|check|lint)|node --test)$/
  );
const check = z.strictObject({ name: label, command: checkCommand });
// A project can name a task, never an interpreter, shell expression or credential.
const actionProgram =
  /^(?:npm|yarn|pnpm|bun|node|deno|cargo|go|python3?|pytest|make|dotnet|gradle|mvn|swift|ruby|uv|just|task)(?= |$)/;
const task = z.strictObject({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/),
  name: label,
  command: z
    .string()
    .max(300)
    .regex(actionProgram)
    .regex(/^[a-z0-9]+(?: [a-zA-Z0-9_./:@-]+)+$/)
    .refine(
      (v) =>
        !/(?:\.\.|\/\/|^\w+ (?:-c|-e|--eval)\b|passw|secret|token|credential|api[_-]?key|auth|gh[pousr]_|github_pat_|sk-|AKIA|AIza|[a-zA-Z0-9]{32})/i.test(
          v
        )
    ),
  cwd: z
    .string()
    .max(240)
    .regex(/^(?:\.\/)?[\w-]+(?:\/[\w-]+)*$|^\.$/)
    .optional(),
  runIn: z.enum(['terminal', 'background']),
  shortcut: z
    .string()
    .regex(/^(?:CmdOrCtrl|Ctrl|Cmd)\+Shift\+[A-Z0-9]$/)
    .optional(),
  confirm: z.boolean().optional()
});
const actions = z
  .array(task)
  .max(24)
  .refine((v) => new Set(v.map((t) => t.id.toLowerCase())).size === v.length)
  .refine((v) => new Set(v.map((t) => t.name.toLowerCase())).size === v.length)
  .refine((v) => {
    const keys = v.flatMap((t) => (t.shortcut ? [t.shortcut.at(-1)] : []));
    return new Set(keys).size === keys.length && !keys.some((k) => 'DPT'.includes(k!));
  })
  .optional();
const worktree = z.strictObject({
  baseBranch: z
    .string()
    .max(180)
    .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/)
    .refine((v) => !v.includes('..') && !v.endsWith('.') && !v.endsWith('.lock') && v !== 'HEAD')
    .optional(),
  copyFiles: files.refine((paths) => !paths.some(examplePath)).default([])
});
const schema = z
  .strictObject({
    name: label.optional(),
    icon: z.string().refine(validRepoIcon).optional(),
    setup: install.optional(),
    services: z.array(service).max(16).default([]),
    checks: z.array(check).max(32).default([]),
    actions,
    worktree: worktree.optional()
  })
  .refine(
    (v) =>
      v.name ||
      v.icon ||
      v.setup ||
      v.services.length ||
      v.checks.length ||
      v.actions?.length ||
      v.worktree?.baseBranch ||
      v.worktree?.copyFiles.length
  )
  .refine((v) => new Set(v.checks.map((c) => c.name.toLowerCase())).size === v.checks.length)
  .refine((v) => {
    const dev = repoDevelopment(v);
    return !dev || !setupProblem(dev);
  });
export type RepoConfig = z.infer<typeof schema>;
export type ApprovedAction = z.infer<typeof task> & { revision: string };
export function projectActions(config: RepoConfig, revision: string): ApprovedAction[] {
  return [
    ...(config.actions ?? []).map((a) => ({ ...a, revision })),
    ...config.checks.map((check, i) => ({
      ...check,
      revision,
      id: 'check:' + i,
      runIn: 'terminal' as const,
      confirm: true
    }))
  ];
}

const t3 = z.strictObject({
  actions,
  setup: install.optional(),
  dev: z
    .union([devCommand, service.extend({ name: label.default('Web app') }), z.array(service)])
    .optional(),
  scripts: z.union([z.array(check), z.record(label, checkCommand)]).optional(),
  worktree: worktree.optional()
});
// Only schema field names and indices can go into a rejection. A key or command
// in an invalid file can contain a credential.
function rejected(error: z.ZodError, input: unknown) {
  const issue = error.issues[0];
  const [group, index, field] = issue?.path ?? [];
  if (group === 'actions' && typeof index === 'number') {
    const at = 'actions[' + index + ']';
    if (field === 'command') {
      const command = (input as { actions: { command?: unknown }[] }).actions[index]?.command;
      const reason =
        typeof command === 'string' && !actionProgram.test(command)
          ? 'Uuli doesn’t support this program.'
          : 'Use simple arguments without shell expressions or secrets.';
      return {
        problem: at + '.command is invalid. ' + reason + ' Try "command": "node --version".'
      };
    }
    if (field === 'runIn') return { problem: at + '.runIn must be "terminal" or "background".' };
    if (field === 'cwd') return { problem: at + '.cwd must be a relative folder such as "app".' };
    if (field === 'shortcut')
      return { problem: at + '.shortcut must look like "CmdOrCtrl+Shift+B".' };
    if (field === 'id') return { problem: at + '.id must start with a letter. Try "verify".' };
    if (field === 'name') return { problem: at + '.name needs a short label such as "Run tests".' };
    if (field === 'confirm') return { problem: at + '.confirm must be true or false.' };
    return {
      problem: 'Check the fields in ' + at + '. Each action needs id, name, command and runIn.'
    };
  }
  if (group === 'actions')
    return {
      problem:
        'Use up to 24 actions with unique IDs, names and shortcuts. Shortcuts ending in D, P or T are reserved.'
    };
  const section =
    typeof group === 'string' && Object.hasOwn(schema.shape, group) ? group : 'the file';
  return {
    problem:
      'Check ' +
      section +
      ' for unsupported fields, commands or paths. Remove secrets, credentials in URLs and permission flags.'
  };
}
export function validateRepoConfig(
  source: ConfigSource,
  input: unknown
): { config: RepoConfig } | { problem: string } {
  if (source === 't3.json') {
    const parsed = t3.safeParse(input);
    if (!parsed.success) return rejected(parsed.error, input);
    const { setup, dev, scripts, worktree } = parsed.data;
    input = {
      setup,
      actions: parsed.data.actions,
      worktree,
      services:
        typeof dev === 'string'
          ? [{ name: 'Web app', command: dev }]
          : Array.isArray(dev)
            ? dev
            : dev
              ? [dev]
              : [],
      checks: Array.isArray(scripts)
        ? scripts
        : Object.entries(scripts ?? {}).map(([name, command]) => ({ name, command }))
    };
  }
  const parsed = schema.safeParse(input);
  return parsed.success ? { config: parsed.data } : rejected(parsed.error, input);
}
export function parseRepoConfig(source: ConfigSource, input: unknown): RepoConfig | undefined {
  const result = validateRepoConfig(source, input);
  return 'config' in result ? result.config : undefined;
}

export function repoDevelopment(config: {
  services: z.infer<typeof service>[];
  setup?: z.infer<typeof install>;
}): Setup | undefined {
  if (!config.services.length) return;
  return {
    launches: [
      {
        name: 'Repository',
        browser: 'Default',
        install: config.setup ?? '',
        access: 'ask',
        services: config.services.map((s) => ({ ...s, credentials: [] }))
      }
    ]
  };
}

export type RepoReview = {
  state: 'none' | 'blocked' | 'pending' | 'deferred' | 'applied';
  source?: ConfigSource;
  problem?: string;
  revision?: string;
  config?: RepoConfig;
  previous?: RepoConfig;
  previousRevision?: string;
};

export function repoRows(config?: RepoConfig) {
  const rows: {
    key: string;
    label: string;
    value: string;
    command?: string;
    icon: 'layers' | 'code' | 'check' | 'server' | 'branch';
  }[] = [];
  if (!config) return rows;
  if (config.name) rows.push({ key: 'name', label: 'Name', value: config.name, icon: 'layers' });
  if (config.icon) rows.push({ key: 'icon', label: 'Icon', value: config.icon, icon: 'layers' });
  if (config.setup)
    rows.push({
      key: 'setup',
      label: 'Setup',
      value: config.setup,
      icon: 'code',
      command: config.setup
    });
  for (const s of config.services) {
    const key = 'service:' + s.name;
    rows.push({ key, label: s.name, value: s.command, command: s.command, icon: 'server' });
    for (const [label, value] of [
      ['Port', s.port],
      ['Readiness', s.readinessPath],
      ['Accepted statuses', s.acceptedStatuses?.join(', ')],
      ['Open', s.launchUrl],
      ['Files', s.files.join(', ')]
    ] as const)
      if (value)
        rows.push({
          key: key + ':' + label,
          label: s.name + ' · ' + label,
          value: String(value),
          icon: 'server'
        });
  }
  for (const c of config.checks)
    rows.push({
      key: 'check:' + c.name,
      label: c.name,
      value: c.command,
      command: c.command,
      icon: 'check'
    });
  for (const a of config.actions ?? []) {
    const key = 'action:' + a.id;
    rows.push({ key, label: 'Action · ' + a.id, value: a.name, icon: 'code' });
    rows.push({
      key: key + ':command',
      label: a.name,
      value: a.command,
      command: a.command,
      icon: 'code'
    });
    rows.push({
      key: key + ':run',
      label: a.name + ' · Run in',
      value: [a.cwd ?? '.', a.runIn, a.confirm ? 'Ask first' : 'One click', a.shortcut]
        .filter(Boolean)
        .join(' · '),
      icon: 'code'
    });
  }
  const tree = config.worktree;
  if (tree?.baseBranch)
    rows.push({ key: 'base', label: 'Base branch', value: tree.baseBranch, icon: 'branch' });
  if (tree?.copyFiles.length)
    rows.push({
      key: 'copies',
      label: 'Copy to new worktrees',
      value: tree.copyFiles.join(', '),
      icon: 'branch'
    });
  return rows;
}
export function repoDiff(config?: RepoConfig, previous?: RepoConfig) {
  const old = repoRows(previous);
  const rows = repoRows(config);
  return [
    ...rows
      .map((row) => ({ ...row, before: old.find((r) => r.key === row.key)?.value }))
      .filter((r) => r.value !== r.before),
    ...old
      .filter((r) => !rows.some((n) => r.key === n.key))
      .map((r) => ({ ...r, before: r.value, value: 'Removed', command: undefined }))
  ];
}
