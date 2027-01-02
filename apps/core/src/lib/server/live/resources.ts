import { desktopBoxAvailable } from './desktop-box.ts';
import { memory } from '@uuli/memory';
import {
  byService,
  serviceId,
  type LinkedPull,
  type ChatResources
} from '../../chats/resources.ts';
import { reviewsAvailable } from './pull-watch.ts';
import { sessionOf } from './session.ts';
import {
  previewActivity,
  previewNotices,
  previewRequests,
  previewRows,
  stopPreview
} from './dev-server.ts';
import { detect, projectURL } from '../../chats/forge.ts';
const prefix = 'linked-pulls:';
export async function linkPull(chat: string, pull: LinkedPull) {
  if (
    detect(projectURL(pull.repo)) !== pull.repo ||
    !Number.isSafeInteger(pull.number) ||
    pull.number < 1
  )
    return;
  await (await memory()).mergeSetting(prefix + chat, { [pull.repo + '#' + pull.number]: pull });
}
export async function resources(): Promise<ChatResources> {
  const reviews = reviewsAvailable();
  if (!reviews && !desktopBoxAvailable()) return { links: {}, servers: [] };
  const { rows } = reviews
    ? await (
        await memory()
      ).db.query<{ key: string; value: Record<string, LinkedPull> }>(
        "select key,value from settings where key like 'linked-pulls:%'"
      )
    : { rows: [] };
  const plans = reviews
    ? (
        await (
          await memory()
        ).db.query<{ key: string; value: import('../../chats/resources.ts').PlannedPull[] }>(
          "select key,value from settings where key like 'pull-plan:%'"
        )
      ).rows
    : [];
  return {
    plans: Object.fromEntries(plans.map((r) => [r.key.slice('pull-plan:'.length), r.value])),
    links: Object.fromEntries(
      rows.map((r) => [r.key.slice(prefix.length), Object.values(r.value)])
    ),
    activity: previewActivity().filter((n) => sessionOf(n.chat)?.id === n.session),
    notices: previewNotices().filter((n) => sessionOf(n.chat)?.id === n.session),
    previewRequests: previewRequests(),
    servers: byService(previewRows())
  };
}

// A result preview has its own session. Match the exact launch the user saw
// even if the chat's editing session changed or ended. Logs use the group ID.
export async function stopListedPreview(
  chat: string,
  session: string,
  token: string,
  port?: number
) {
  const row = previewRows().find(
    (r) =>
      r.chat === chat &&
      r.session === session &&
      (port === undefined ? serviceId(r) === token : r.port === port && r.token === token)
  );
  if (!row) return false;
  await stopPreview(session, row.port);
  return true;
}

// Validate the whole displayed list before aborting anything. Stop each group
// once, without ending the session or clearing its private access grants.
export async function stopListedPreviews(chat: string, session: string, ids: unknown) {
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string'))
    return false;
  const expected = new Set(ids);
  const current = byService(
    previewRows().filter((row) => row.chat === chat && row.session === session)
  );
  if (
    expected.size !== ids.length ||
    current.length !== expected.size ||
    current.some((row) => !expected.has(serviceId(row)))
  )
    return false;
  await Promise.all(current.map((row) => stopPreview(session, row.port)));
  return true;
}
