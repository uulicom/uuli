import { memory } from '@uuli/memory';
import { byService, type LinkedPull, type ChatResources } from '../../chats/resources.ts';
import { macCommandsAvailable } from './mac-command.ts';
import { previewRows } from './dev-server.ts';
import { githubRepo } from './pull-policy.ts';
const prefix = 'linked-pulls:';
export async function linkPull(chat: string, pull: LinkedPull) {
  if (
    githubRepo('https://github.com/' + pull.repo) !== pull.repo ||
    !Number.isSafeInteger(pull.number) ||
    pull.number < 1
  )
    return;
  await (await memory()).mergeSetting(prefix + chat, { [pull.repo + '#' + pull.number]: pull });
}
export async function resources(): Promise<ChatResources> {
  if (!macCommandsAvailable()) return { links: {}, servers: [] };
  const { rows } = await (
    await memory()
  ).db.query<{ key: string; value: Record<string, LinkedPull> }>(
    "select key,value from settings where key like 'linked-pulls:%'"
  );
  return {
    links: Object.fromEntries(
      rows.map((r) => [r.key.slice(prefix.length), Object.values(r.value)])
    ),
    servers: byService(previewRows())
  };
}
