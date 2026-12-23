import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { callAi } from '../ai/call.ts';
import { openGate } from '../gate/index.ts';
import { directory, draft } from '../../connections.ts';
import { supportedConfig } from './catalog.ts';
import { searchWeb } from '../live/web-search.ts';
import { record } from '../diagnostics.ts';
export const aiDraft = draft.refine(({ config }) => {
  if (!config.docsUrl) return false;
  if (!('command' in config)) return true;
  if (config.args.length !== 1) return false;
  const [pkg] = config.args;
  if (config.command === 'uvx') return /^[a-z0-9][a-z0-9._-]*$/i.test(pkg);
  return config.command === 'npx' && /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(pkg);
});

export async function assist(question: string, signal: AbortSignal) {
  const start = Date.now();
  let ok = false;
  try {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    if (!access?.agent || access.privateMode || !access.aiReadsText) throw Error();
    const gate = await openGate('chat');
    if (!gate.fullText) throw Error();
    const known = directory.some((d) => question.toLowerCase().includes(d.kind));
    const lookup =
      !known && ['claude', 'codex'].includes(access.agent.cli)
        ? await searchWeb(
            { agent: access.agent, signal, searchQuestions: [question], now: new Date() },
            [question]
          ).catch(() => undefined)
        : undefined;
    const evidence = lookup?.lines[0]?.text;
    const { system, prompt } = await gate.seal({
      system: [
        process.platform === 'win32'
          ? 'Draft one remote MCP connection as JSON only. Prefer an official hosted HTTPS URL from the directory. Include docsUrl, a suggested account label and a short description. Never include credentials or suggest a local command. Return null without a verified HTTPS service.'
          : 'Draft one MCP connection as JSON only. Prefer an official hosted URL from this directory. Include docsUrl, a suggested account label and a short description. Never include credentials. For other services prefer official HTTPS with OAuth or bearer, else an official local config {command:"npx" or "uvx",args:[package],docsUrl,secretEnvKeys:[]}. Return null when uncertain.',
        JSON.stringify(directory)
      ],
      prompt: [{ theirs: question }, ...(evidence ? [{ theirs: evidence }] : [])]
    });
    const result = await callAi({
      system,
      prompt,
      agent: access.agent,
      signal,
      tools: false,
      ms: 60000
    });
    if (!result.ok) throw Error();
    const proposal = aiDraft.parse(
      JSON.parse(result.value.trim().replace(/^\x60{3}(json)?|\x60{3}$/g, ''))
    );
    if (!supportedConfig(proposal.config)) throw Error();
    ok = true;
    return proposal;
  } finally {
    record('connection.action', { operation: 'assist', ok, ms: Date.now() - start });
  }
}
