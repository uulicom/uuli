import { logApproval } from '#lib/server/approval-history.ts';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { draftsIn } from '#lib/draft-cards.ts';
import { continueTurn, getChat, waiting } from '#lib/server/chats.ts';
import {
  canContinuePermission,
  permissionGrants,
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
import { fullTextAllowed } from '#lib/server/mcp-grants.ts';
import { readHome } from '#lib/server/homes.ts';
import { chatChoiceKey } from '#lib/server/chat-models.ts';
import { sessionOf, setPreset } from '#lib/server/live/session.ts';
import { permissionState, planChoice } from '#lib/server/permission-state.ts';

// No login discovery, folder paths, calendar events or writing samples in a chat card.
export async function GET(event?: { url: URL }) {
  const headers = { 'cache-control': 'no-store' };
  if (event?.url.searchParams.has('setup')) {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const choice = setupChoice(access);
    return json({ choice: choice && (await fullTextAllowed(access)) ? choice : null }, { headers });
  }
  return json(await permissionState(event?.url.searchParams.get('chat') || undefined), { headers });
}

// Only older profiles can have a missing answer. A declined choice is final
// until changed in Settings. Never ask for a setting the profile cannot use.
function setupChoice(access: AccessChoice | null) {
  if (!access?.agent || access.privateMode) return null;
  if (access.liveReads === undefined) return 'liveReads';
  if (access.liveReads && access.liveWrites === undefined && readHome()) return 'liveWrites';
  return null;
}
const saving = new Set<string>();

/** The model can suggest a setting. Only a click on a currently offered card can enable it. */
export async function POST({ request, fetch }) {
  const { chat, line, id, allow, setup, reviewed, continue: proceed } = await request.json();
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
    const state = await permissionState(chat);
    if (!offeredPermissions(requested, state, answered).includes(choice)) error(409);
    const grants = permissionGrants(choice, state);
    const switching = choice === 'switchToAsk';
    if (
      switching &&
      (answer.trail?.stopped || waiting(chat).thinking || (allow && typeof proceed !== 'boolean'))
    )
      error(409);
    // A changed setting may add a prerequisite. Never grant more than the card showed.
    if (
      allow &&
      (switching || grants.length > 1 || reviewed !== undefined || !grants.includes(choice)) &&
      JSON.stringify(reviewed) !== JSON.stringify(grants)
    )
      error(409);
    if (allow || setup === true) {
      const save = async (path: string, method: string, body: unknown) => {
        // Use the original local Settings endpoint, with the same window cookie and host checks.
        const endpoint = /^\/api\/([a-z-]+)$/.exec(path)?.[1];
        if (!endpoint) error(400);
        const response = await fetch(`/api/${endpoint}`, {
          method,
          headers: { 'content-type': 'application/json', host: request.headers.get('host') ?? '' },
          body: JSON.stringify(body)
        });
        if (!response.ok) error(409);
      };
      for (const key of grants) {
        if (key === 'switchToAsk') {
          const old = await planChoice(chat);
          if (!old || waiting(chat).thinking || (await getChat(chat))?.messages.at(-1)?.id !== line)
            error(409);
          // An existing Plan choice needs no new login or model selection. Compare the
          // whole choice so a simultaneous profile or mode change wins over this card.
          const result = await (
            await memory()
          ).db.query(
            "update settings set value=jsonb_set(value - 'autoProject', '{mode}', to_jsonb('ask'::text)) where key=$1 and value=$2::jsonb returning key",
            [chatChoiceKey(chat), JSON.stringify(old)]
          );
          if (!result.rows.length) error(409);
          const session = sessionOf(chat);
          if (session?.preset) setPreset(chat, session.id, '');
          await logApproval(chat, 'chat-mode', 'allowed', 'chat');
        } else {
          await savePermission(key, allow, save);
          if ((await permissionState())[key] !== allow) error(409);
          await logApproval(chat, `setting:${key}`, allow ? 'allowed' : 'declined', 'always');
        }
      }
    }
    const receipt = grants.map((key) => permissionChoices[key][1]).join(' ');
    const kept = await keepCardAction(
      chat,
      line,
      choice,
      allow ? receipt : 'You chose “Not now” for “' + permissionLabels[choice] + '”.'
    ).catch(() => false);
    // A chat may be removed while Settings saves the choice. Never tell the person
    // an enabled permission failed just because the chat receipt was lost.
    if (!kept && !allow && setup !== true) error(409);
    if (!allow && setup !== true)
      await logApproval(
        chat,
        switching ? 'chat-mode' : `setting:${choice}`,
        'declined',
        switching ? 'chat' : 'always'
      );
    const continued =
      proceed === true &&
      kept &&
      allow &&
      setup !== true &&
      canContinuePermission(choice) &&
      (await continueTurn(chat, line, receipt, choice === 'learnChats'));
    return json({ ok: true, recorded: kept, ...(proceed === true ? { continued } : {}) });
  } finally {
    saving.delete(choice);
  }
}
