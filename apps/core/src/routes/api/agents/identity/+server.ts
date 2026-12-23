import { teamRequest } from '#lib/server/workflows/observe.ts';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { callAi } from '#lib/server/ai/call.ts';
import { withChatTarget } from '#lib/server/chat-context.ts';
import { agentProfile } from '#lib/server/chat-models.ts';
import { openGate } from '#lib/server/gate/index.ts';
import { hasToken } from '#lib/server/gate/stand-ins.ts';
import { avatarIcon, identityRequest, identityPrompt } from '#lib/server/workflows/identity.ts';

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

export async function GET({ url }) {
  const project = url.searchParams.has('projectAvatar');
  const icon = 'avatar:' + url.searchParams.get(project ? 'projectAvatar' : 'avatar');
  if (!avatarIcon.test(icon)) error(404);
  const png = await (await memory()).getSetting<string>((project ? 'project-' : 'agent-') + icon);
  if (!png) error(404);
  return new Response(new Uint8Array(Buffer.from(png, 'base64')), {
    headers: { ...headers, 'content-type': 'image/png' }
  });
}

export async function POST({ request }) {
  const parsed = identityRequest.safeParse(await request.json());
  if (!parsed.success) error(400);
  const input = parsed.data;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode || access.aiReadsText !== true) error(403);
  const primary = access.agent;
  const agent = await agentProfile(input.profile);
  if (input.action === 'portrait' && agent.cli !== 'codex') error(400);
  return teamRequest(input.action, () =>
    withChatTarget({ primary, agent, model: undefined, effort: undefined }, async () => {
      const gate = await openGate('chat');
      if (!gate.fullText) error(403);
      const { system, prompt } = await gate.seal(identityPrompt(input));
      const common = { system, prompt, agent, tools: false, signal: request.signal };
      if (input.action === 'portrait') {
        let png: Buffer | undefined;
        const answer = await callAi({
          ...common,
          ms: 180000,
          onPortrait: (bytes) => {
            png = bytes;
          }
        });
        if (!answer.ok || !png) error(502);
        return new Response(new Uint8Array(png), {
          headers: { ...headers, 'content-type': 'image/png' }
        });
      }
      const answer = await callAi({ ...common, ms: 60000 });
      if (!answer.ok) error(502);
      const name = answer.value.trim();
      if (hasToken(name) || !/^[\p{L}][\p{L}\p{M} ’'.-]{0,63}$/u.test(name)) error(422);
      return json({ name }, { headers });
    })
  );
}
