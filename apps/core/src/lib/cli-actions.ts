import { cliTarget } from './credentials.ts';
export type ActionKind = 'read' | 'preview' | 'production';
export type ActionInput = { kind: ActionKind; destination: string; directory: string };
export type CliAction = ActionInput & { id: string; project: string; pin: string };

// Only accept arguments constructed here. A tool name or a branch called "preview"
// alone cannot establish what will be published.
export function actionOptions(target: string) {
  const [path, variable] = cliTarget(target);
  if (path.includes('/node_modules/')) return;
  const tool = path.split('/').at(-1);
  if (tool === 'wrangler' && variable === 'CLOUDFLARE_API_TOKEN')
    return { tool, deploy: true, label: 'Worker name', example: 'my-site' };
  if (tool === 'vercel' && variable === 'VERCEL_TOKEN')
    return { tool, deploy: true, label: 'Team / project', example: 'my-team/my-site' };
  if (tool === 'gh' && ['GH_TOKEN', 'GITHUB_TOKEN'].includes(variable))
    return { tool, deploy: false, label: 'Repository', example: 'owner/project' };
  if ((tool === 'neon' || tool === 'neonctl') && variable === 'NEON_API_KEY')
    return { tool, deploy: false, label: 'Organization ID', example: 'org-example' };
}
export function actionSpec(target: string, input: ActionInput) {
  const option = actionOptions(target);
  if (!option || !input) return;
  const { kind, destination, directory } = input;
  if (
    typeof directory !== 'string' ||
    directory.length > 180 ||
    (directory && !directory.split('/').every((p) => /^[\w-][\w.-]*$/.test(p)))
  )
    return;
  if (
    typeof destination !== 'string' ||
    !destination.split('/').every((p) => /^[a-zA-Z0-9][\w.-]{0,62}$/.test(p))
  )
    return;
  const parts = destination.split('/');
  if (parts.length !== (['vercel', 'gh'].includes(option.tool) ? 2 : 1)) return;
  const [one, two] = parts;
  if (!option.deploy) {
    if (kind !== 'read') return;
    if (option.tool === 'gh')
      return { args: ['pr', 'list', '--repo', destination], prompt: 'List PRs for ' + destination };
    if (!/^org-[a-z0-9-]+$/.test(one)) return;
    return { args: ['projects', 'list', '--org-id', one], prompt: 'List projects for ' + one };
  }
  if (kind !== 'preview' && kind !== 'production') return;
  const prod = kind === 'production';
  const args =
    option.tool === 'wrangler'
      ? prod
        ? ['deploy', '--name', one]
        : ['preview', '--worker-name', one, '--name', 'uuli-preview']
      : [
          'deploy',
          '--scope',
          one,
          '--project',
          two,
          ...(prod ? ['--prod'] : ['--target', 'preview'])
        ];
  return { args, prompt: 'Deploy ' + destination + ' to ' + kind };
}

export function requestedAction(target: string, input: ActionInput, question: string) {
  const spec = actionSpec(target, input);
  if (!spec) return false;
  const q = question
    .trim()
    .replace(/^please +/i, '')
    .replace(/[.!]$/, '');
  if (input.kind === 'read') return q === spec.prompt || q === spec.prompt.replace('List', 'list');
  const match = /^(?:deploy|ship)(?: (.+))? to (production|preview)$/i.exec(q);
  return (
    !!match &&
    match[2].toLowerCase() === input.kind &&
    (!match[1] || match[1] === input.destination)
  );
}
