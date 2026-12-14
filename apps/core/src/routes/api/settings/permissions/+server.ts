import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import type { PermissionState } from '#lib/chats/permissions.ts';
import { fullTextAllowed } from '#lib/server/mcp-grants.ts';
import { toolsCanAsk } from '#lib/server/agent-tools.ts';
import { watchState } from '#lib/server/watch/state.ts';
import { writingChoice } from '#lib/server/writing/state.ts';
import { readHome } from '#lib/server/homes.ts';

// No login discovery, folder paths, calendar events or writing samples in a chat card.
export async function GET() {
  const a = await (await memory()).getSetting<AccessChoice>('access');
  const headers = { 'cache-control': 'no-store' };
  if (!a?.agent || a.privateMode) return json({}, { headers });
  if (!(await fullTextAllowed(a))) {
    // A profile limit is never changed by switching on the global setting.
    return json(
      a.aiReadsText === false && (await fullTextAllowed({ ...a, aiReadsText: true }))
        ? { aiReadsText: false }
        : {},
      { headers }
    );
  }
  const [watch, writing] = await Promise.all([watchState(), writingChoice()]);
  const state: PermissionState = {
    liveReads: a.liveReads === true,
    aiReadsText: true,
    writingStudy: writing.study,
    noteDay: watch.on,
    aiSort: watch.aiSort
  };
  if (readHome()) {
    state.liveWrites = a.liveWrites === true;
    state.liveInstalls = a.liveInstalls === true;
  }
  if (toolsCanAsk(a.agent.cli)) state.agentTools = !!a.agentTools;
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
  return json(state, { headers });
}
