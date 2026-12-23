/** A local bridge answers two requests and ignores the notification between them. */
export function bridgeReply(ok = true) {
  return {
    ok,
    out: ok
      ? [
          { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'uuli' } } },
          { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'who_am_i' }] } }
        ]
          .map((reply) => JSON.stringify(reply))
          .join('\n')
      : ''
  };
}

export async function mcpToken() {
  const { provision, profileId, changeGrant } = await import('../src/lib/server/mcp-grants.ts');
  const mem = await (await import('@uuli/memory')).memory();
  const a = await mem.getSetting<{ aiReadsText?: boolean; aiSaves?: boolean }>('access');
  await mem.mergeSetting('access', {
    aiReadsText: a?.aiReadsText ?? true,
    aiSaves: a?.aiSaves ?? true
  });
  const profile = { cli: 'claude' as const, profileDir: process.env.UULI_SCAN_HOME + '/.claude' };
  const t = await provision(profile);
  await changeGrant(profileId(profile), 'changes');
  return t;
}
