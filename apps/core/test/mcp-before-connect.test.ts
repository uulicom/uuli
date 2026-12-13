import { mcpToken } from './mcp-fixture.ts';
// The MCP endpoint answers nothing until the user presses Connect: a request from a program the
// user never set up makes no token and gets a 401 (PRIVACY.md, "To an AI you connect to Uuli").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('mcp-before-connect');

const { readSecret } = await import('../src/lib/server/secrets.ts');
const { handleMcp } = await import('../src/lib/server/mcp.ts');
const TOKEN = { service: 'ai.uuli.mcp', account: 'uuli' };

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

function ask(token: string, rpc: unknown = INITIALIZE): Promise<Response> {
  return handleMcp(
    new Request('http://127.0.0.1:4600/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify(rpc)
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

test('tools require both profile approval and an explicit access choice, including after reset', async () => {
  const { memory } = await import('@uuli/memory');
  const { provision, changeGrant, profileId } = await import('../src/lib/server/mcp-grants.ts');
  const { aiSaves, aiReadsText } = await import('../src/lib/server/mcp-thoughts.ts');
  const mem = await memory();
  const profile = { cli: 'claude' as const, profileDir: '/fixture/new' };
  const token = await provision(profile);
  const tool = () =>
    ask(token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'thought_stats', arguments: {} }
    });
  await mem.setSetting('access', { aiReadsText: true });
  assert.equal((await tool()).status, 403);
  await changeGrant(profileId(profile), 'read');
  assert.equal((await tool()).status, 200);
  for (const access of [null, {}, { aiReadsText: 'true', aiSaves: 1 }]) {
    await mem.setSetting('access', access);
    assert.equal(await aiSaves(), false);
    assert.equal(await aiReadsText(), false);
    assert.equal((await tool()).status, 403);
  }
  await mem.setSetting('access', { aiReadsText: true, privateMode: true });
  assert.equal((await tool()).status, 403);
  await changeGrant(profileId(profile), 'revoke');
  assert.equal((await tool()).status, 401);
});

test('a personal reset invalidates a working grant even when the Keychain survives', async () => {
  const { memory } = await import('@uuli/memory');
  const { provision, changeGrant, profileId } = await import('../src/lib/server/mcp-grants.ts');
  const mem = await memory();
  const profile = { cli: 'codex' as const, profileDir: '/fixture/second' };
  const token = await provision(profile);
  await changeGrant(profileId(profile), 'read');
  await mem.setSetting('access', { aiReadsText: true, aiSaves: true });
  const denied = await ask(token, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'capture_thought', arguments: { content: 'This must not be saved.' } }
  });
  assert.match(await denied.text(), /read-only/);
  await mem.resetGathered({ personal: true });
  assert.equal((await ask(token)).status, 401);
  await mem.setSetting('access', { aiReadsText: true, aiSaves: true });
  assert.equal((await ask(token)).status, 401);
  assert.notEqual(await provision(profile), token);
});
