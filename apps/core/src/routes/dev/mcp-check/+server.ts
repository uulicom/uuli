import { error, json } from '@sveltejs/kit';
import { dayOf } from '@uuli/contract';
import { handleMcp } from '#lib/server/mcp.ts';

/**
 * Development only: a full MCP round trip through the real handler, with the
 * real token, from inside the server, so the token never leaves it.
 */
export async function GET({ url }) {
  if (!import.meta.env.DEV) error(404);
  const { grants, TOKEN_SERVICE } = await import('#lib/server/mcp-grants.ts');
  const grant = (await grants()).find((g) => g.level !== 'pending');
  if (!grant) error(403, 'Connect a profile first.');
  const { readSecret } = await import('#lib/server/secrets.ts');
  const token = await readSecret({ service: TOKEN_SERVICE, account: 'uuli-' + grant.id });
  if (typeof token !== 'string') error(403, 'No connection.');
  const call = async (
    method: string,
    params: unknown,
    id: number,
    headers: Record<string, string> = {}
  ) => {
    const res = await handleMcp(
      new Request(`${url.origin}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'mcp-protocol-version': '2025-06-18',
          ...headers
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      })
    );
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const init = await call(
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'check', version: '0' }
    },
    1
  );
  const tools = await call('tools/list', {}, 2);
  const who = await call('tools/call', { name: 'who_am_i', arguments: {} }, 3);
  const search = await call(
    'tools/call',
    {
      name: 'search_thoughts',
      arguments: { query: url.searchParams.get('q') ?? 'video editing', limit: 5 }
    },
    4
  );
  const buckets = await call('tools/call', { name: 'list_buckets', arguments: {} }, 5);
  const walk = await call(
    'tools/call',
    { name: 'explore', arguments: { id: url.searchParams.get('id') ?? 'e:tidewick', depth: 1 } },
    6
  );
  const text = (r: { body: { result?: { content?: { text: string }[] } } | null }) =>
    r.body?.result?.content?.[0]?.text?.slice(0, 900) ?? r.body;
  return json({
    init: init.status,
    tools: (tools.body as { result?: { tools?: { name: string }[] } })?.result?.tools?.map(
      (t) => t.name
    ),
    who_am_i: text(who as never),
    search_thoughts: text(search as never),
    list_buckets: text(buckets as never),
    explore: text(walk as never),
    // The list, the day and app time hold real messages and plans: shapes only, never contents.
    ...(await shapes(call))
  });
}

async function shapes(
  call: (method: string, params: unknown, id: number) => Promise<{ status: number; body: unknown }>
) {
  const raw = (r: { body: unknown }) =>
    (r.body as { result?: { content?: { text: string }[] } } | null)?.result?.content?.[0]?.text ??
    '';
  const list = JSON.parse(
    raw(await call('tools/call', { name: 'my_list', arguments: {} }, 7)) || '{}'
  ) as Record<string, unknown>;
  // Today, and yesterday's app time, each by its date.
  const day = raw(await call('tools/call', { name: 'my_day', arguments: {} }, 8));
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const apps = raw(
    await call('tools/call', { name: 'app_time', arguments: { from: dayOf(yesterday) } }, 9)
  );
  return {
    my_list: Object.fromEntries(
      Object.entries(list).map(([k, v]) => [k, Array.isArray(v) ? v.length : typeof v])
    ),
    my_day: { hours: day.split('\n').filter((l) => /^- \d\d:00/.test(l)).length },
    app_time: { first_line: apps.split('\n')[0], lines: apps.split('\n').length }
  };
}
