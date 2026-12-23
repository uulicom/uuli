import { logApproval } from '#lib/server/approval-history.ts';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { draftsIn } from '#lib/draft-cards.ts';
import { continueTurn, getChat } from '#lib/server/chats.ts';
import {
  canContinuePermission,
  permissionChoices,
  permissionLabels,
  permissionRequests,
  permissionsIn,
  offeredPermissions
} from '#lib/chats/permissions.ts';
import { savePermission } from '#lib/chats/permission-switches.ts';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import type { PermissionState } from '#lib/chats/permissions.ts';
import { fullTextAllowed } from '#lib/server/mcp-grants.ts';
import { chatToolsAvailable } from '#lib/server/ai/chat-driver.ts';
import { toolsCanAsk } from '#lib/server/agent-tools.ts';
import { watchState } from '#lib/server/watch/state.ts';
import { learningOn } from '#lib/server/learned.ts';
import { writingChoice } from '#lib/server/writing/state.ts';
import { desktopDev, readHome } from '#lib/server/homes.ts';

// No login discovery, folder paths, calendar events or writing samples in a chat card.
export async function GET(event?: { url: URL }) {
  const headers = { 'cache-control': 'no-store' };
  if (event?.url.searchParams.has('setup')) {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const choice = setupChoice(access);
    return json({ choice: choice && (await fullTextAllowed(access)) ? choice : null }, { headers });
  }
  return json(await permissionState(), { headers });
}

// Only older profiles can have a missing answer. A declined choice is final
// until changed in Settings. Never ask for a setting the profile cannot use.
function setupChoice(access: AccessChoice | null) {
  if (!access?.agent || access.privateMode) return null;
  if (access.liveReads === undefined) return 'liveReads';
  if (access.liveReads && access.liveWrites === undefined && readHome()) return 'liveWrites';
  return null;
}
async function permissionState(): Promise<PermissionState> {
  const a = await (await memory()).getSetting<AccessChoice>('access');
  if (!a?.agent || a.privateMode) return {};
  if (!(await fullTextAllowed(a))) {
    // A profile limit is never changed by switching on the global setting.
    return a.aiReadsText === false && (await fullTextAllowed({ ...a, aiReadsText: true }))
      ? { aiReadsText: false }
      : {};
  }
  const [watch, writing, learnChats] = await Promise.all([
    watchState(),
    writingChoice(),
    learningOn()
  ]);
  const state: PermissionState = {
    liveReads: a.liveReads === true,
    aiReadsText: true,
    learnChats,
    ...(available('messages') || available('mail') ? { writingStudy: writing.study } : {}),
    noteDay: watch.on,
    aiSort: watch.aiSort
  };
  if (!desktopDev()) state.aiSaves = a.aiSaves === true;
  if (readHome()) {
    state.liveWrites = a.liveWrites === true;
    if (available('live-commands')) state.liveInstalls = a.liveInstalls === true;
  }
  if (!chatToolsAvailable() && toolsCanAsk(a.agent.cli)) state.agentTools = !!a.agentTools;
  if (available('calendar')) {
    state.calendar = (a.deep?.calendar ?? a.sources?.calendar) === true;
    state.liveCalendar = a.liveCalendar !== false;
  }
  if (available('messages')) state.messages = !!a.deep?.messages;
  if (available('mail')) {
    state.mail = !!a.deep?.mail;
    state.mailAttachments = !!a.deep?.mailAttachments;
  }
  if (available('browser')) {
    state.browser = !!a.sources?.browser;
    state.searches = !!a.deep?.searches;
  }
  if (available('files') && a.folders?.length) {
    state.files = !!a.sources?.files;
    state.documents = !!a.deep?.documents;
  }
  return state;
}

const saving = new Set<string>();

/** The model can suggest a setting. Only a click on a currently offered card can enable it. */
export async function POST({ request, fetch }) {
  const { chat, line, id, allow, setup, continue: proceed } = await request.json();
  const [choice] = permissionRequests([id]);
  if (!choice || typeof chat !== 'string' || typeof line !== 'string' || typeof allow !== 'boolean')
    error(400);
  if (saving.has(choice)) error(409);
  saving.add(choice);
  try {
    const found = await getChat(chat);
    const answer = found?.messages.at(-1);
    if (!found || !answer || answer.id !== line || answer.failed) error(409);
    if (setup === true) {
      if (choice !== 'liveReads' && choice !== 'liveWrites') error(400);
      const access = await (await memory()).getSetting<AccessChoice>('access');
      if (choice !== setupChoice(access)) error(409);
    } else if (answer.role !== 'uuli') error(409);
    const requested =
      setup === true ? [choice] : permissionsIn(answer.text, answer.trail?.permissions);
    if (
      found.messages.find((m) => m.role === 'uuli' && draftsIn(m.trail).some((d) => d.unstudied))
        ?.id === line
    )
      requested.push('writingStudy');
    const answered = answer.trail?.cardActions?.map((a) => a.key) ?? [];
    const state = await permissionState();
    if (!offeredPermissions(requested, state, answered).includes(choice)) error(409);
    if (allow || setup === true) {
      await savePermission(choice, allow, async (path, method, body) => {
        // Use the original local Settings endpoint, with the same window cookie and host checks.
        const endpoint = /^\/api\/([a-z-]+)$/.exec(path)?.[1];
        if (!endpoint) error(400);
        const response = await fetch(`/api/${endpoint}`, {
          method,
          headers: { 'content-type': 'application/json', host: request.headers.get('host') ?? '' },
          body: JSON.stringify(body)
        });
        if (!response.ok) error(409);
      });
      const after = await permissionState();
      if (after[choice] !== allow) error(409);
    }
    const kept = await keepCardAction(
      chat,
      line,
      choice,
      allow
        ? permissionChoices[choice][1]
        : 'You chose “Not now” for “' + permissionLabels[choice] + '”.'
    ).catch(() => false);
    // A chat may be removed while Settings saves the choice. Never tell the person
    // an enabled permission failed just because the chat receipt was lost.
    if (!kept && !allow && setup !== true) error(409);
    await logApproval(chat, `setting:${choice}`, allow ? 'allowed' : 'declined', 'always');
    const continued =
      proceed === true &&
      kept &&
      allow &&
      setup !== true &&
      canContinuePermission(choice) &&
      (await continueTurn(chat, line, permissionChoices[choice][1]));
    return json({ ok: true, recorded: kept, ...(proceed === true ? { continued } : {}) });
  } finally {
    saving.delete(choice);
  }
}
