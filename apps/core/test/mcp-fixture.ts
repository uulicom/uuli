export async function mcpToken() {
  const { provision, profileId, changeGrant } = await import('../src/lib/server/mcp-grants.ts');
  const profile = { cli: 'claude' as const, profileDir: process.env.UULI_SCAN_HOME + '/.claude' };
  const t = await provision(profile);
  await changeGrant(profileId(profile), 'changes');
  return t;
}
