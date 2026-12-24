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

import { chatChoiceKey } from './chat-models.ts';
import type { ChatChoice } from '../chats/models.ts';

export async function planChoice(chat: string) {
  const mem = await memory();
  const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  if (choice?.mode !== 'plan') return null;
  const { rows } = await mem.db.query(
    "select 1 from chats where id=$1 and archived_at is null and coalesce(context, '') not like 'handoff:%'",
    [chat]
  );
  return rows.length ? choice : null;
}

export async function permissionState(chat?: string): Promise<PermissionState> {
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
    if (chat && (await planChoice(chat))) state.switchToAsk = false;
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
