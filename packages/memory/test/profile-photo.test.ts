import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { applyOnce } from '../src/once.ts';

test('upgrading removes only the saved profile photo, including on a repeated open', async () => {
  const memory = await Memory.temporary();
  try {
    await memory.db.exec(
      "update settings set value = value - 'remove-profile-photo' where key = 'once'"
    );
    await memory.setSetting('portrait', 'old profile picture');
    await memory.setSetting('people', { shareNames: false });
    await applyOnce(memory.db);
    await applyOnce(memory.db);
    assert.equal(await memory.getSetting('portrait'), null);
    assert.deepEqual(await memory.getSetting('people'), { shareNames: false });
  } finally {
    await memory.close();
  }
});
