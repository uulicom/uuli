// The MCP endpoint answers nothing until the user presses Connect: a request from a program the
// user never set up makes no token and gets a 401 (PRIVACY.md, "To an AI you connect to Uuli").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('mcp-before-connect');

const { readSecret } = await import('../src/lib/server/secrets.ts');
const { handleMcp, mcpToken, TOKEN_SERVICE, TOKEN_ACCOUNT } =
  await import('../src/lib/server/mcp.ts');
const TOKEN = { service: TOKEN_SERVICE, account: TOKEN_ACCOUNT };

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 't', version: '1' }
  }
};

function ask(token: string): Promise<Response> {
  return handleMcp(
    new Request('http://127.0.0.1:4600/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify(INITIALIZE)
    })
  );
}

test('before Connect the endpoint refuses every request and makes no token', async () => {
  assert.equal((await ask('anything')).status, 401);
  assert.equal((await ask('')).status, 401);
  assert.equal(await readSecret(TOKEN), null, 'no token was made by asking');
});

test('after Connect only the token Connect made is let in', async () => {
  const token = await mcpToken();
  assert.equal((await ask('wrong')).status, 401);
  assert.notEqual((await ask(token)).status, 401);
});
