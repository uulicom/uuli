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
