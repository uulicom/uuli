import { mcpToken } from './mcp-fixture.ts';
// The MCP server as the connected AI calls it: through the real handler, with the real token.
// The server is imported on the first call, so a file can import this before it sets its home.

/** One JSON-RPC request; `origin` is sent as a web page would send it. */
export async function mcpRequest(
  method: string,
  params?: Record<string, unknown>,
  origin?: string
): Promise<Response> {
  const { handleMcp } = await import('../src/lib/server/mcp.ts');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${await mcpToken()}`,
    'mcp-protocol-version': '2025-06-18'
  };
  if (origin !== undefined) headers.origin = origin;
  return handleMcp(
    new Request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
}

/** A tool's answer, as the text the connected AI reads. A reply with no result throws. */
export async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const body = (await (await mcpRequest('tools/call', { name, arguments: args })).json()) as {
    result?: { content: { text: string }[] };
  };
  if (!body.result) throw new Error(`${name} gave no result: ${JSON.stringify(body)}`);
  return body.result.content.map((c) => c.text).join('\n');
}
