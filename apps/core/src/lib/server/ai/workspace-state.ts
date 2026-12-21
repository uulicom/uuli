import { localPreviewUrl } from '../../chats/development.ts';
import { workspaceGit, isRepo } from '../live/commit.ts';
import { previewRows } from '../live/dev-server.ts';
import type { Session } from '../live/session.ts';

export async function workspaceState(
  session: Session,
  approved: string[],
  rows: (Pick<
    ReturnType<typeof previewRows>[number],
    'chat' | 'session' | 'configuration' | 'service' | 'port' | 'ready'
  > & { launchUrl?: string; httpStatus?: number })[] = previewRows()
) {
  const git = isRepo(session.folder)
    ? await workspaceGit(session.folder).catch(() => undefined)
    : undefined;
  const status = git?.status;
  const services = rows
    .filter((s) => s.session === session.id && s.chat === session.chat)
    .map((s) =>
      [
        s.configuration,
        s.service,
        localPreviewUrl(s.port, s.launchUrl),
        s.ready ? 'ready' : (s.httpStatus ?? 'starting')
      ]
        .filter(Boolean)
        .join(' ')
    );
  return [
    'Folder ' + session.folder,
    ...(git
      ? [
          'Git ' +
            (git.branch || 'detached') +
            ' @ ' +
            (git.parent.slice(0, 10) || 'unborn') +
            ' ' +
            git.subject,
          'Changes ' +
            (!status
              ? 'unknown'
              : status.length
                ? status
                    .slice(0, 25)
                    .map((s) => s.slice(0, 190))
                    .join(', ') +
                  (status.length > 25 ? ' and ' + (status.length - 25) + ' more' : '')
                : 'clean')
        ]
      : []),
    'Managed services ' + (services.join(', ') || 'none'),
    'Approved CLI overrides ' + (approved.join(', ') || 'none')
  ].join('\n');
}
