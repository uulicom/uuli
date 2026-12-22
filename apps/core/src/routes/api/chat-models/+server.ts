import { error, json } from '@sveltejs/kit';
import { record } from '#lib/server/diagnostics.ts';
import { memory } from '@uuli/memory';
import { setRunMode } from '#lib/server/workflows/modes.ts';
import { workers } from '#lib/server/workflows/active.ts';
import { catalog, chatChoiceKey, checkedChoice, defaultsKey } from '#lib/server/chat-models.ts';
import { revokePages } from '#lib/server/live/page-access.ts';
import { APPLY_DEFAULTS } from '#lib/server/folder-defaults.ts';
import { faster, supportsAuto, type ChatChoice } from '#lib/chats/models.ts';
import { folderOffer, developerChoice, modeScope, logPreset } from '#lib/server/live/mode.ts';
import { sessionOf, setPreset, switchDeveloperProfile } from '#lib/server/live/session.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { waiting } from '#lib/server/chats.ts';

export async function GET({ url }) {
  const chat = url.searchParams.get('chat') || undefined;
  if (chat && url.searchParams.has('scope'))
    return json(await modeScope(chat), { headers: { 'cache-control': 'no-store' } });
  const result = await catalog(chat);
  const profile = result.profiles.find((p) => p.id === (result.choice?.profile ?? result.primary));
  const offer =
    chat && profile && supportsAuto(profile.cli) && !result.choice?.mode
      ? await folderOffer(chat, profile.id)
      : undefined;
  return json({ ...result, offer }, { headers: { 'cache-control': 'no-store' } });
}

// Only a page card can grant access. This control can only revoke it.
export async function DELETE({ request }) {
  const { chat, profile, scope } = (await request.json().catch(() => null)) ?? {};
  if (
    typeof profile !== 'string' ||
    !/^[a-f0-9]{32}$/.test(profile) ||
    (scope !== 'chat' && scope !== 'always') ||
    (scope === 'chat' && (typeof chat !== 'string' || !chat))
  )
    error(400);
  if (!(await revokePages(profile, chat, scope))) error(409);
  return json({ ok: true });
}

export async function POST({ request }) {
  const { chat, choice, defaults, reviewed, switchProfile, useFolder } =
    (await request.json().catch(() => null)) ?? {};
  const scope = defaults === true ? 'defaults' : 'chat';
  try {
    const mem = await memory();
    if (defaults === true && chat === undefined) {
      const { profile, override } = await checkedChoice(choice, true);
      await mem.setSetting(defaultsKey(profile), override);
      record('chat.modelChoice', {
        scope,
        outcome: override?.model || override?.effort ? 'saved' : 'reset'
      });
    } else {
      if (typeof chat !== 'string' || !chat || defaults !== undefined) error(400);
      let target = choice === null ? null : await checkedChoice(choice);
      if (!(await mem.db.query('select 1 from chats where id=$1', [chat])).rows.length) error(404);
      const old = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
      // A profile pick is for future sends. Only an explicit mode change
      // reviewed for this session can affect the running turn.
      const switching =
        typeof switchProfile === 'string' && (!target || target.profile === switchProfile);
      const liveMode = waiting(chat).thinking && !switching && target?.mode !== old?.mode;
      if (liveMode) {
        if (
          !target?.mode ||
          target.profile !== (old?.profile ?? (await catalog()).primary) ||
          !reviewed
        )
          error(409);
        const now = await modeScope(chat);
        if (
          reviewed.session !== now.session ||
          reviewed.project !== now.project ||
          reviewed.direct !== now.direct ||
          reviewed.downloads !== now.downloads
        )
          error(409);
        const worker = workers.get(chat);
        if (worker) {
          await setRunMode(
            { runId: worker.run.id, mode: target.mode },
            { task: worker.task.id, session: now.session, profile: target.profile }
          );
          record('chat.modelChoice', { scope, outcome: 'saved' });
          return json({ ok: true });
        }
      } else if (
        waiting(chat).thinking &&
        !switching &&
        target?.profile !== old?.profile &&
        old?.mode
      )
        error(409);
      if (useFolder !== undefined) {
        if (target?.mode !== 'auto' || !useFolder || old?.mode) error(409);
        const next = await folderOffer(chat, target.profile);
        if (
          !next ||
          next.identity !== useFolder.identity ||
          next.isolated !== useFolder.isolated ||
          next.project !== useFolder.project ||
          next.connectors !== useFolder.connectors ||
          waiting(chat).thinking ||
          sessionOf(chat)
        )
          error(409);
        const selected = { ...old, profile: next.profile, mode: 'auto', autoProject: next.project };
        await mem.db.query(APPLY_DEFAULTS, [
          [chat],
          JSON.stringify({
            choice: selected,
            project: next.project,
            isolated: next.isolated,
            connectors: next.connectors
          })
        ]);
        await logApproval(chat, 'chat-mode', 'allowed', 'chat');
        return json({ ok: true, choice: selected });
      }
      // A provider selection is distinct from Reset or an explicit mode change.
      const folder =
        typeof switchProfile === 'string' &&
        switchProfile !== old?.profile &&
        !target?.mode &&
        (target === null || target.profile === switchProfile)
          ? await developerChoice(chat, target ?? { profile: switchProfile }, old)
          : undefined;
      if (folder) {
        if (folder.session?.id !== sessionOf(chat)?.id) error(409);
        target = folder.choice;
        if (
          folder.session &&
          !waiting(chat).thinking &&
          !switchDeveloperProfile(folder.session, target.profile, folder.grant)
        )
          error(409);
      }
      const change = old?.mode !== target?.mode || old?.profile !== target?.profile;
      if (!change && target && old?.autoProject) target.autoProject = old.autoProject;
      if (!folder && change && target && faster(target.mode)) {
        const now = await modeScope(chat);
        if (
          !reviewed ||
          reviewed.session !== now.session ||
          reviewed.project !== now.project ||
          reviewed.direct !== now.direct ||
          reviewed.downloads !== now.downloads ||
          (waiting(chat).thinking && !liveMode)
        )
          error(409);
        if (target.mode === 'auto' && now.project) target.autoProject = now.project;
        if (
          now.session &&
          !setPreset(chat, now.session, target.profile, target.mode, now.downloads)
        )
          error(409);
      } else if (!folder && change && (liveMode || !waiting(chat).thinking)) {
        const s = sessionOf(chat);
        if (s?.preset) setPreset(chat, s.id, '');
      }
      await mem.setSetting(chatChoiceKey(chat), target);
      if (change && (old?.mode || target?.mode)) {
        await logApproval(chat, 'chat-mode', faster(target?.mode) ? 'allowed' : 'revoked', 'chat');
        if (target && faster(target.mode) && reviewed?.session)
          await logPreset(chat, target, reviewed.downloads);
      }
      record('chat.modelChoice', { scope, outcome: target ? 'saved' : 'reset' });
      if (switchProfile) return json({ ok: true, choice: target });
    }
    return json({ ok: true });
  } catch (e) {
    record('chat.modelChoice', { scope, outcome: 'failed' }, 'warn');
    throw e;
  }
}
