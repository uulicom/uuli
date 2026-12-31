// A live switch grants access across chats. It never approves an individual
// install, a folder, a work session or a file review.
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ChatChoice } from '../../chats/models.ts';
import { permissionChoices, permissionLabels } from '../../chats/permissions.ts';
import type { LiveTool } from '../ai/purposes.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { chatChoiceKey, idOf } from '../chat-models.ts';
import { currentTarget, sameProfile } from '../chat-context.ts';
import { projectKey } from '../folder-defaults.ts';
import { readHome } from '../homes.ts';
import { fullTextAllowed, sharingSignal } from '../mcp-grants.ts';
import { expand } from './scope.ts';
import { sessionOf } from './session.ts';
import { addable, writeRoots } from './write-scope.ts';
import { withPausedIdle, writeTurn, type LiveTurn, type WriteTurn } from './turn.ts';

const order = ['liveReads', 'liveWrites', 'liveInstalls'] as const;
type Switch = (typeof order)[number];

const needed: Partial<Record<LiveTool, Switch>> = {
  list_folder: 'liveReads',
  read_file: 'liveReads',
  search_files: 'liveReads',
  repo_history: 'liveReads',
  list_ai_sessions: 'liveReads',
  search_ai_sessions: 'liveReads',
  read_ai_session: 'liveReads',
  read_page: 'liveReads',
  write_file: 'liveWrites',
  edit_file: 'liveWrites',
  delete_file: 'liveWrites',
  move_file: 'liveWrites',
  design_file: 'liveWrites',
  finish_file: 'liveWrites',
  make_document: 'liveWrites',
  make_spreadsheet: 'liveWrites',
  convert_image: 'liveWrites',
  combine_pdf: 'liveWrites',
  offer_work_session: 'liveWrites',
  work_session: 'liveWrites',
  folder_settings: 'liveWrites',
  install_tool: 'liveInstalls'
};

const changed = 'Access or the chat changed. The tool did not run. Do not retry it this turn.';
const declined = 'The user declined access. The tool did not run. Do not ask again this turn.';

export interface SwitchRequests {
  answered: Set<string>;
  request(tool: LiveTool): Promise<{ refusal?: string; enabled?: string }>;
}

/** Only the foreground chat can expose tools that need an inline switch. */
export async function enableSwitchRequests(
  turn: LiveTurn,
  onChange: WriteTurn['onChange'],
  answerId?: string
) {
  const home = readHome();
  if (
    !turn.chat ||
    !home ||
    !turn.list?.line ||
    turn.list.chat !== turn.chat ||
    turn.mode === 'plan' ||
    turn.tools.makeIdea ||
    turn.tools.installs ||
    !turn.access?.agent ||
    turn.access.privateMode ||
    !turn.access.aiReadsText ||
    !sameProfile(turn.access.agent, turn.agent) ||
    !(await fullTextAllowed(turn.access, turn.agent))
  )
    return;
  const { chat, access: original } = turn;
  const session = turn.write?.session?.id;
  if (sessionOf(chat)?.id !== session) return;
  const primary = currentTarget()?.primary ?? turn.agent;
  const mem = await memory();
  const project = await mem.getSetting<string>(projectKey(chat));
  // Anchor relative paths without touching the folder before read access.
  if (!turn.tools.files && project) turn.project = expand(project, home);

  const signal = AbortSignal.any([turn.signal, sharingSignal()]);
  const answered = new Set<string>();
  const blocked = new Map<Switch, string>();
  const firstOff = order.findIndex((id) => !original[id]);

  async function current() {
    const [access, choice, folder] = await Promise.all([
      mem.getSetting<AccessChoice>('access'),
      mem.getSetting<ChatChoice>(chatChoiceKey(chat)),
      mem.getSetting<string>(projectKey(chat))
    ]);
    if (
      !access?.agent ||
      !sameProfile(access.agent, primary) ||
      (choice?.profile ?? idOf(access.agent)) !== idOf(turn.agent) ||
      choice?.mode === 'plan' ||
      (choice?.mode && choice.mode !== turn.mode) ||
      folder !== project ||
      !(await fullTextAllowed(access, turn.agent)) ||
      sessionOf(chat)?.id !== session ||
      signal.aborted ||
      turn.closed
    )
      return;
    return access;
  }

  async function grant(id: Switch, target: Switch) {
    const why =
      id === target
        ? ''
        : target === 'liveInstalls'
          ? 'Install requests need this setting. '
          : 'File changes need this setting. ';
    const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
    try {
      const yes = await askLocal(
        call,
        {
          setting: id,
          title: permissionLabels[id] + '?',
          detail: why + 'Applies across chats. You can turn it off in Settings.'
        },
        {},
        signal
      );
      answered.add(id);
      if (yes !== true) {
        const reason =
          yes === false
            ? declined
            : 'The permission request expired or was cancelled. Do not ask again this turn.';
        blocked.set(id, reason);
        for (const dependent of order.slice(order.indexOf(id))) answered.add(dependent);
        turn.decision?.(
          yes === false
            ? 'You declined “' + permissionLabels[id] + '”.'
            : 'The permission request ended.'
        );
        return reason;
      }
      const latest = await current();
      if (!latest || order.slice(0, order.indexOf(id)).some((p) => !latest[p])) return changed;
      // These switches use the same single-field merge as their Settings endpoints.
      await mem.mergeSetting('access', { [id]: true });
      turn.decision?.(permissionChoices[id][1]);
    } finally {
      closePermitCall(call);
    }
  }

  async function allow(target: Switch) {
    const prerequisites = order.slice(0, order.indexOf(target) + 1);
    let access = await current();
    if (!access) return { refusal: changed };
    const enabled: string[] = [];
    for (const id of prerequisites) {
      if (blocked.has(id)) return { refusal: blocked.get(id) };
      if (access[id]) continue;
      if (original[id] || answered.has(id)) return { refusal: changed };
      const refusal = await grant(id, target);
      if (refusal) return { refusal };
      access = await current();
      if (!access || !access[id]) return { refusal: changed };
      enabled.push(permissionLabels[id]);
    }
    if (prerequisites.some((id) => !access[id])) return { refusal: changed };
    if (project && !session) {
      const resolved = addable(project, access);
      if (!resolved.ok || resolved.shown !== project) return { refusal: changed };
    }
    if (!turn.write && target !== 'liveReads') {
      const work = writeTurn(chat, access, turn.typed);
      if (!work || work.session) return { refusal: changed };
      work.onChange = onChange;
      work.answerId = answerId;
      turn.write = work;
      turn.tools.writes = true;
    }
    if (turn.write && !turn.write.session) turn.write.roots = writeRoots(access);
    turn.access = {
      ...original,
      liveReads: true,
      liveWrites: !!turn.write,
      liveInstalls: target === 'liveInstalls' || !!turn.tools.installs,
      folders: access.folders,
      writeFolders: access.writeFolders,
      writeDefaults: access.writeDefaults,
      titlesOnly: access.titlesOnly
    };
    turn.tools.files = true;
    turn.tools.pages = true;
    delete turn.tools.listOnly;
    if (target === 'liveInstalls') turn.tools.installs = true;
    return enabled.length ? { enabled: 'Enabled ' + enabled.join(', ') + ' in Settings.' } : {};
  }

  // Parallel reads share each decision. Release the queue before executing the tool.
  let queue = Promise.resolve();
  turn.switches = {
    answered,
    async request(tool) {
      const target = needed[tool];
      if (!target || order.indexOf(target) < firstOff) return {};
      const result = queue
        .then(() => withPausedIdle(turn, () => allow(target)))
        .catch(() => ({ refusal: changed }));
      queue = result.then(() => {});
      return result;
    }
  };
}
