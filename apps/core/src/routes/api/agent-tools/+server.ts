import { readSkills } from '#lib/server/live/skills.ts';
import { profiles, idOf, chatAgent } from '#lib/server/chat-models.ts';
import { withChatTarget } from '#lib/server/chat-context.ts';
import { programChoices } from '#lib/server/ai/local-programs.ts';
import { record } from '#lib/server/diagnostics.ts';
import {
  changeKeychain,
  clearPreviews,
  availableDriver,
  chatToolsAvailable,
  chatPreview,
  PREVIEW_SETTING,
  previewKey,
  skillKey
} from '#lib/server/ai/chat-driver.ts';
import { fullTextAllowed, stopSharing } from '#lib/server/mcp-grants.ts';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice, AgentChoice, AgentCli } from '@uuli/contract';
import { detectAgents } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import {
  agentFromPick,
  isPick,
  OWN_SETUP_RETRY_MS,
  ownSetupNow,
  toolsCanAsk,
  toolServers
} from '#lib/server/agent-tools.ts';
import { NO_HOME, readHome } from '#lib/server/homes.ts';
import type { OwnSetupRead } from '#lib/settings/words.ts';

// Resolve the same registered login as the composer. Never accept a directory
// from the settings client or change the primary AI to manage a second login.
async function forProfile<T>(id: unknown, run: (access: AccessChoice | null) => Promise<T>) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (id === undefined || id === null) return run(access);
  if (
    !access?.agent ||
    access.privateMode ||
    !chatToolsAvailable() ||
    typeof id !== 'string' ||
    !id
  )
    error(403, 'Check your AI privacy settings.');
  const target = await chatAgent({ profile: id });
  if (!target || !availableDriver(target.agent)) error(409, 'Choose a connected profile.');
  return withChatTarget({ ...target, model: undefined, effort: undefined }, () =>
    run({ ...access, agent: target.agent })
  );
}

/**
 * Whether the saved AI's calls may leave its own setup out. `available` is `null` while Uuli is
 * still reading what the installed app can do (the read is never waited on, so the screen asks
 * again), `false` when the app has no way to, and `'failed'` when the read gave no answer, with
 * the minutes a failed read is kept before a use of the app reads again.
 */
function ownSetup(agent: AgentChoice, access: AccessChoice) {
  const answer = ownSetupNow(agent);
  const read: OwnSetupRead =
    answer === 'failed'
      ? { available: 'failed', retryMinutes: Math.round(OWN_SETUP_RETRY_MS / 60_000) }
      : { available: answer === 'checking' ? null : answer !== null };
  return { cli: agent.cli, on: access.agentOwnSetup === true, ...read };
}

/**
 * Your AI's tools: whether they are on, and the MCP servers a login has. ?cli=claude&dir=...
 * asks about a login the access screen is showing; without it, the saved one. `ownSetup` is
 * always about the saved AI, and `null` with none picked; `picked` says whether one is. `canAsk`
 * is false for an AI that cannot stop to ask before a tool runs (Codex): there the switch does
 * nothing (docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md).
 */
export async function GET({ url }) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  // The chat header only needs the selection. Never probe a login or list its tools here.
  if (url.searchParams.has('selection')) {
    const privateMode = access?.privateMode === true;
    return json(
      { agent: privateMode ? null : (access?.agent?.cli ?? null), privateMode },
      { headers: { 'cache-control': 'no-store' } }
    );
  }
  if (url.searchParams.has('commandSkills')) {
    const id = url.searchParams.get('profile');
    const home = readHome();
    const headers = { 'cache-control': 'no-store' };
    if (!id || !home || !access?.liveReads || access.privateMode || !chatToolsAvailable())
      return json(null, { headers });
    return forProfile(id, async (selected) => {
      const agent = selected?.agent;
      if (
        !agent ||
        idOf(agent) !== id ||
        (agent.cli !== 'claude' && agent.cli !== 'codex') ||
        !(await fullTextAllowed(selected))
      )
        return json(null, { headers });
      if ((await (await memory()).getSetting(skillKey(agent))) !== true)
        return json({ approval: true }, { headers });
      const result = await readSkills({ agent, access: selected, typed: '' }, home);
      return json(
        {
          items: result.lines.flatMap((line) => {
            const name = line.cite?.split('/')[1];
            return name && line.passage
              ? [{ name, description: line.passage.passage.slice(name.length + 3) }]
              : [];
          })
        },
        { headers }
      );
    });
  }
  // Mode setup only needs this login's grant. Don't enumerate servers or inspect programs.
  if (url.searchParams.has('autoTools')) {
    const id = url.searchParams.get('profile');
    const headers = { 'cache-control': 'no-store' };
    if (!id || !chatToolsAvailable() || access?.privateMode) return json(null, { headers });
    return forProfile(id, async (selected) => {
      const preview = await chatPreview(selected?.agent);
      return json(
        preview?.connectors && (await fullTextAllowed(selected))
          ? { toolProfile: id, driver: preview.driver, autoTools: preview.autoTools === true }
          : null,
        { headers }
      );
    });
  }
  if (url.searchParams.has('preview')) {
    const primary = access?.agent;
    const choices =
      primary && !access.privateMode && chatToolsAvailable() && url.searchParams.has('profiles')
        ? (await profiles(primary))
            .filter((p) => availableDriver(p.agent))
            .map((p) => ({
              value: p.id,
              label:
                (p.agent.cli === 'claude'
                  ? 'Claude Code'
                  : p.agent.cli === 'codex'
                    ? 'Codex'
                    : p.agent.cli) +
                ' · ' +
                p.label
            }))
        : [];
    return forProfile(url.searchParams.get('profile'), async (access) => {
      const driver = availableDriver(access?.agent);
      const preview = await chatPreview(access?.agent);
      const selected = access?.agent;
      const skills =
        selected &&
        chatToolsAvailable() &&
        !access.privateMode &&
        (selected.cli === 'codex' || selected.cli === 'claude')
          ? skillKey(selected)
          : null;
      return json(
        {
          available: chatToolsAvailable(),
          toolProfiles: choices,
          toolProfile: selected && driver ? idOf(selected) : null,
          driver,
          cli: access?.agent?.cli ?? null,
          commands: skills && (await (await memory()).getSetting(skills + ':runs')) ? skills : null,
          skills: skills && (await (await memory()).getSetting(skills)) === true ? skills : null,
          otherPreviews:
            (!primary || (selected && idOf(selected) === idOf(primary))) &&
            !!(
              await (
                await memory()
              ).db.query(
                "select 1 from settings where key like $1 and key not in ($2,$3,$4) and value <> 'null'::jsonb limit 1",
                [
                  PREVIEW_SETTING + ':%',
                  selected ? previewKey(selected) : '',
                  selected ? skillKey(selected) : '',
                  selected ? skillKey(selected) + ':runs' : ''
                ]
              )
            ).rows.length,
          permissions: Object.entries(preview?.permissions ?? {}).map(
            ([id, { label, chatOnly }]) => ({ id, label, chatOnly })
          ),
          grants: Object.entries(preview?.grants ?? {}).map(([id, { label, host }]) => ({
            id,
            label,
            host
          })),
          programs:
            selected &&
            driver === 'claude-sdk' &&
            preview?.connectors &&
            (await fullTextAllowed(access))
              ? await programChoices(selected, preview.localPrograms)
              : [],
          connectors: preview?.connectors === true,
          autoTools: preview?.connectors === true && preview.autoTools === true,
          keychain:
            driver === 'codex-app' && preview?.connectors === true && preview.keychain === true,
          allowed: !!driver && (await fullTextAllowed(access))
        },
        { headers: { 'cache-control': 'no-store' } }
      );
    });
  }
  const cli = (url.searchParams.get('cli') as AgentCli | null) ?? access?.agent?.cli;
  const dir = url.searchParams.has('cli')
    ? url.searchParams.get('dir') || undefined
    : access?.agent?.profileDir;
  return json({
    picked: !!access?.agent,
    on: !!access?.agentTools,
    servers: cli ? toolServers({ cli, profileDir: dir }) : [],
    canAsk: cli ? toolsCanAsk(cli) : true,
    ownSetup: access?.agent ? ownSetup(access.agent, access) : null
  });
}

/**
 * { on?, ownSetup?, agent? }: turn the login's tools on or off for chats and the list's Change
 * box, whether Uuli's calls load the AI app's own setup, and which AI Uuli answers with ("Uuli
 * answers with": `null` for None, or `{ cli, profileDir }` of an AI this Mac has). Only the fields
 * given change, and a refused field changes nothing.
 */
export async function POST({ request }) {
  const mem = await memory();
  if ((await mem.getSetting<AccessChoice>('access'))?.privateMode)
    error(403, 'Leave Private mode in Settings before using AI.');
  const body = (await request.json()) as {
    on?: unknown;
    ownSetup?: unknown;
    agent?: unknown;
    toolProfile?: unknown;
    autoTools?: unknown;
    program?: unknown;
    enableProgram?: unknown;
    revoke?: unknown;
    revokeSkills?: unknown;
    revokeCommands?: unknown;
    resetOthers?: unknown;
    preview?: unknown;
    connectors?: unknown;
    keychain?: unknown;
    driver?: unknown;
  };
  if (
    body.autoTools !== undefined ||
    body.program !== undefined ||
    body.revokeCommands !== undefined ||
    body.revokeSkills !== undefined ||
    body.resetOthers === true ||
    body.revoke !== undefined ||
    body.connectors !== undefined
  )
    return forProfile(body.toolProfile, async (access) => {
      if (body.autoTools !== undefined) {
        const agent = access?.agent;
        const preview = await chatPreview(agent);
        if (
          !agent ||
          !preview?.connectors ||
          !body.toolProfile ||
          body.driver !== preview.driver ||
          typeof body.autoTools !== 'boolean' ||
          (body.autoTools && !(await fullTextAllowed(access)))
        )
          error(403, 'Check your selected AI profile and sharing settings.');
        const saved = await mem.db.query(
          "update settings set value=jsonb_set(value,'{autoTools}',$2::jsonb) where key=$1 and value=$3::jsonb returning key",
          [previewKey(agent), JSON.stringify(body.autoTools), JSON.stringify(preview)]
        );
        if (!saved.rows.length) error(409, 'The profile changed. Review it again.');
        stopSharing();
        record('chat.connection', {
          driver: preview.driver,
          outcome: body.autoTools ? 'saved' : 'revoked'
        });
        return json({ ok: true });
      }
      if (body.program !== undefined) {
        const agent = access?.agent;
        const preview = await chatPreview(agent);
        if (
          !agent ||
          agent.cli !== 'claude' ||
          preview?.driver !== 'claude-sdk' ||
          !preview.connectors ||
          typeof body.program !== 'string' ||
          typeof body.enableProgram !== 'boolean' ||
          access?.privateMode ||
          (body.enableProgram && !(await fullTextAllowed(access)))
        )
          error(403, 'Check your selected Claude profile and sharing settings.');
        // Resolve again. The client can only choose a fingerprint, never a command.
        const programs = await programChoices(agent, preview.localPrograms);
        const program = programs.find((p) => p.id === body.program);
        if (
          !program ||
          program.enabled === body.enableProgram ||
          (body.enableProgram && !program.executable)
        )
          error(409, 'The server changed. Review it again.');
        const next = { ...preview.localPrograms };
        if (body.enableProgram) next[program.name] = program.id;
        else delete next[program.name];
        const saved = await mem.db.query(
          "update settings set value=jsonb_set(value,'{localPrograms}',$2::jsonb) where key=$1 and value=$3::jsonb returning key",
          [previewKey(agent), JSON.stringify(next), JSON.stringify(preview)]
        );
        if (!saved.rows.length) error(409, 'The profile changed. Review it again.');
        stopSharing();
        record('chat.connection', {
          driver: preview.driver,
          outcome: body.enableProgram ? 'saved' : 'revoked'
        });
        return json({ ok: true });
      }
      if (body.revokeCommands !== undefined) {
        if (
          !chatToolsAvailable() ||
          !access?.agent ||
          body.revokeCommands !== skillKey(access.agent)
        )
          error(409, 'Check the selected AI profile.');
        await mem.db.query('delete from settings where key=$1', [skillKey(access.agent) + ':runs']);
        stopSharing();
        return json({ ok: true });
      }
      if (body.revokeSkills !== undefined) {
        if (!chatToolsAvailable() || !access?.agent || body.revokeSkills !== skillKey(access.agent))
          error(409, 'Check the selected AI profile.');
        await mem.db.query('delete from settings where key in ($1,$2)', [
          skillKey(access.agent),
          skillKey(access.agent) + ':runs'
        ]);
        stopSharing();
        return json({ ok: true });
      }
      if (body.resetOthers === true) {
        if (body.toolProfile !== undefined) error(400, 'Reset from the primary profile.');
        await clearPreviews(access?.agent);
        stopSharing();
        return json({ ok: true });
      }
      if (body.revoke !== undefined) {
        const preview = await chatPreview(access?.agent);
        if (
          !access?.agent ||
          !preview?.connectors ||
          preview.driver !== body.driver ||
          typeof body.revoke !== 'string' ||
          !/^[a-f0-9]{64}$/.test(body.revoke) ||
          !(preview.grants?.[body.revoke] || preview.permissions?.[body.revoke])
        )
          error(404, 'Permission not found.');
        await mem.db.query(
          `update settings set value=(value #- ARRAY['grants',$2::text]) #- ARRAY['permissions',$2::text] where key=$1`,
          [previewKey(access.agent), body.revoke]
        );
        stopSharing();
        record('chat.connection', { driver: preview.driver, outcome: 'revoked' });
        return json({ ok: true });
      }
      if (body.connectors !== undefined) {
        const driver = availableDriver(access?.agent);
        if (
          !access?.agent ||
          access.privateMode ||
          !driver ||
          body.driver !== driver ||
          typeof body.connectors !== 'boolean' ||
          (body.keychain !== undefined && typeof body.keychain !== 'boolean') ||
          (body.keychain && (driver !== 'codex-app' || !body.connectors)) ||
          (body.connectors && !(await fullTextAllowed(access)))
        )
          error(403, 'Check the selected AI and sharing settings.');
        const current = await chatPreview(access.agent);
        if (body.connectors && current?.connectors) {
          if (!(await changeKeychain({ ...current, keychain: body.keychain === true })))
            error(409, 'Check the selected AI.');
        } else
          await mem.setSetting(previewKey(access.agent), {
            driver,
            profile: access.agent.profileDir ?? '',
            connectors: body.connectors,
            keychain: body.keychain === true
          });
        stopSharing();
        return json({ ok: true });
      }
      error(400, 'Unknown permission.');
    });
  if (body.toolProfile !== undefined) error(400, 'Unknown permission.');
  for (const field of ['on', 'ownSetup'] as const)
    if (body[field] !== undefined && typeof body[field] !== 'boolean')
      error(400, `${field}: not true or false`);
  // The shape first, so a request that could never be an AI starts no AI app to look.
  let picked: { agent: AgentChoice | null } | undefined;
  if (body.agent !== undefined) {
    if (body.agent !== null && !isPick(body.agent))
      error(400, 'agent: not None or { cli, profileDir }');
    // Looked for in the home this copy reads, so a sandbox never takes a real login.
    const agents = body.agent === null ? [] : await detectAgents({ home: readHome() ?? NO_HOME });
    const answer = agentFromPick(body.agent, agents);
    if ('refused' in answer) error(400, answer.refused);
    picked = answer;
  }
  const access = (await mem.getSetting<AccessChoice>('access')) ?? { sources: {}, folders: [] };
  if (access.privateMode) error(403, 'Private mode');
  const next: Partial<AccessChoice> = {};
  if (typeof body.on === 'boolean') next.agentTools = body.on;
  if (typeof body.ownSetup === 'boolean') next.agentOwnSetup = body.ownSetup;
  // None leaves the tools switch as stored: no tool runs without an AI (`toolsAllowed`).
  // Cancel in-flight requests on a switch. A login keeps its own permissions.
  if (picked && chatToolsAvailable()) {
    await chatPreview(access.agent);
    stopSharing();
  }
  if (picked?.agent) next.agent = picked.agent;
  if (picked && !picked.agent) {
    await mem.db.query(
      `update settings set value=(value - 'agent') || $1::jsonb where key='access'`,
      [JSON.stringify(next)]
    );
  } else await mem.mergeSetting('access', next);
  if (
    picked &&
    (access.agent && idOf(access.agent)) !== (picked.agent ? idOf(picked.agent) : undefined)
  )
    await (await import('#lib/server/coordination.ts')).invalidateAllCoordination();
  return json({ ok: true });
}
