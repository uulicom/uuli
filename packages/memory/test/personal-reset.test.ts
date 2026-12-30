import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';

test('only a personal reset clears phone alerts and connected accounts', async (t) => {
  const m = await Memory.temporary();
  t.after(() => m.close());
  await m.db.exec(`
 insert into mcp_connections(id,slug,kind,label,description,transport,config,status)
 values('00000000-0000-4000-8000-000000000001','garden','garden','Garden','','remote','{}','connected');
 insert into phone_alerts(device,pairing,item,kind) values('device','sample','seed','chat');
 `);
  for (const personal of [false, true]) {
    await m.resetGathered({ personal });
    for (const table of ['mcp_connections', 'phone_alerts'])
      assert.equal(
        (await m.db.query('select * from ' + table)).rows.length,
        personal ? 0 : 1,
        table
      );
  }
});
