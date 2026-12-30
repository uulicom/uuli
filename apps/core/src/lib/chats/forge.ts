export type Forge = 'github' | 'gitlab' | 'ado';
export const forgeName = { github: 'GitHub', gitlab: 'GitLab', ado: 'Azure DevOps' };
const part = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/;
function safe(s: string) {
  return part.test(s) && !s.endsWith('.') && !s.includes('..');
}
export function detect(remote: string): string | undefined {
  // Keep GitHub's owner/name keys. Other keys include the approved host.
  const m =
    /^(?:https:\/\/(?:([a-zA-Z0-9_.-]+)@)?|ssh:\/\/git@|git@)([a-zA-Z0-9.-]+)([/:])([^?#\s]+)$/.exec(
      remote
    );
  if (!m || (m[3] === ':') !== remote.startsWith('git@')) return;
  const host = m[2].toLowerCase(),
    parts = m[4].replace(/\.git$/, '').split('/');
  if (!host.includes('.') || !host.split('.').every(safe) || !parts.every(safe) || parts.length < 2)
    return;
  if (m[1]) {
    const org = m[1].toLowerCase();
    if (
      host === 'dev.azure.com' ? parts[0].toLowerCase() !== org : host !== org + '.visualstudio.com'
    )
      return;
  }
  if (host === 'github.com') return parts.length === 2 ? parts.join('/') : undefined;
  if (host === 'ssh.dev.azure.com' && parts.length === 4 && parts[0] === 'v3')
    return 'dev.azure.com/' + parts[1] + '/' + parts[2] + '/_git/' + parts[3];
  if (host === 'dev.azure.com')
    return parts.length === 4 && parts[2] === '_git' ? host + '/' + parts.join('/') : undefined;
  if (host.endsWith('.visualstudio.com'))
    return parts.length === 3 && parts[1] === '_git' ? host + '/' + parts.join('/') : undefined;
  // A custom hostname still requires explicit approval and a matching glab login.
  return host + '/' + parts.join('/');
}
export function kindOf(repo: string): Forge {
  if (repo.split('/').length === 2) return 'github';
  return /^(?:dev\.azure\.com|[\w-]+\.visualstudio\.com)\//.test(repo) ? 'ado' : 'gitlab';
}
export function projectURL(repo: string) {
  return 'https://' + (kindOf(repo) === 'github' ? 'github.com/' : '') + repo;
}
export function reviewURL(repo: string, n: number) {
  return (
    projectURL(repo) +
    { github: '/pull/', ado: '/pullrequest/', gitlab: '/-/merge_requests/' }[kindOf(repo)] +
    n
  );
}
export function reviewNumber(repo: string, n: number) {
  return (kindOf(repo) === 'gitlab' ? 'MR !' : 'PR #') + n;
}
