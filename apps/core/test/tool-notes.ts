// What the user tells Uuli, as the chat's note tool keeps it (`live/note-tool.ts`), for tests.
// `toolNote` builds a note as the tool would, without a turn. `noteThrough` calls the tool from a
// stand-in AI app during a real turn, with the turn's own token, as the user's AI would. `because`
// defaults to the text: the user's own words, as they typed them.
import { readFileSync } from 'node:fs';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import type { Note } from '../src/lib/server/noted.ts';
import { noteOf, type NoteCall } from '../src/lib/server/live/note-tool.ts';

export function toolNote(
  text: string,
  call: Omit<NoteCall, 'text' | 'because'> = {},
  because = text
): Note {
  const note = noteOf({ text, ...call }, because);
  if (!note) throw new Error(`no note from "${text}"`);
  return note;
}

/**
 * Calls one of Uuli's own tools from a stand-in AI app's run, with the turn's token from the
 * settings file the run names. Gives the tool's text. Throws when the run names no such file.
 */
export async function toolThrough(
  run: CliRun,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
  const i = run.args.indexOf('--mcp-config');
  if (!run.chatInput?.config && i < 0) throw new Error('the run names no tools');
  const config = JSON.parse(readFileSync(run.chatInput?.config ?? run.args[i + 1], 'utf8')) as {
    mcpServers: Record<string, { headers: { Authorization: string } }>;
  };
  const r = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: config.mcpServers['uuli-local'].headers.Authorization,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  const body = (await r.json()) as { result?: { content: { text: string }[] } };
  return body.result?.content.map((c) => c.text).join('\n') ?? '';
}

/** The note tool, called from a stand-in's run: `because` defaults to the text. */
export const noteThrough = (run: CliRun, text: string, call: Omit<NoteCall, 'text'> = {}) =>
  toolThrough(run, 'note', { text, because: text, ...call });
