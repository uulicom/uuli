import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { ONCE } from '../src/once.ts';

test('older ACP requests take the kind of agent from a connection that is still here', async () => {
  const m = await Memory.temporary();
  try {
    await m.setSetting('acp-profile:one', { name: 'Kiro', preset: 'kiro-cli' });
    await m.setSetting('acp-profile:two', { name: 'Garden helper' });
    const send = (to: string, profile: string | null, acpAgent?: string) =>
      m.startEgress({
        purpose: 'chat',
        to,
        profile,
        model: null,
        tools: false,
        bytes: 1,
        withheld: [],
        pieces: null,
        ...(acpAgent && { acpAgent })
      });
    await send('acp', 'one');
    await send('acp', 'two');
    await send('acp', 'gone');
    await send('acp', null);
    await send('acp', 'one', 'goose');
    await send('claude', 'one');
    await m.db.exec(ONCE.find((s) => s.name === 'egress-acp-agent')!.sql);
    const { rows } = await m.db.query<{ acp_agent: string | null }>(
      'select acp_agent from egress order by seq'
    );
    assert.deepEqual(
      rows.map((r) => r.acp_agent),
      ['kiro-cli', 'custom', null, null, 'goose', null]
    );
  } finally {
    await m.close();
  }
});
