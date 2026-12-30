import assert from 'node:assert/strict';
import test from 'node:test';
import { gridLayout, gridSize, nextView, readWorkbenchLayout } from '#lib/chats/workbench.ts';

test('legacy per-chat dock opens the appropriate pane, project defaults cannot select a team', () => {
  for (const tab of ['teams', 'changes', 'preview', 'terminal', 'checks']) {
    const saved = JSON.stringify({
      open: tab,
      width: 510,
      height: 330,
      team: 'herbs',
      appWidth: 800
    });
    const { right, bottom } = readWorkbenchLayout(saved);
    const utility = tab === 'terminal' || tab === 'checks';
    assert.equal(bottom.open, utility);
    assert.equal(right.open, !utility);
    assert.equal(utility ? bottom.tab : right.tab, tab);
    assert.equal(right.team, tab === 'teams' ? 'herbs' : undefined);
    assert.equal(right.width, 510);
    assert.equal(right.appWidth, 800);
    assert.equal(bottom.height, 330);
    assert.equal(readWorkbenchLayout(saved, 'project').right.team, undefined);
  }
});
test('simultaneous panes round trip without storing commands, paths or URLs', () => {
  const data = readWorkbenchLayout(
    JSON.stringify({
      version: 2,
      right: {
        open: true,
        tab: 'teams',
        split: 'horizontal',
        width: 420,
        secondaryWidth: 405,
        splitRatio: 2,
        team: 'one',
        url: 'private'
      },
      bottom: { open: true, tab: 'servers', height: 160, command: 'private' },
      path: 'private'
    })
  );
  assert.equal(data.right.splitRatio, 0.7);
  assert.equal(data.right.secondary, 'changes');
  assert.equal(data.bottom.tab, 'servers');
  assert.equal(data.bottom.height, 180);
  assert.equal(data.bottom.open && data.right.open, true);
  const stored = JSON.stringify(data);
  assert(!stored.includes('private'));
  assert.deepEqual(readWorkbenchLayout(stored), data);
  assert.deepEqual(readWorkbenchLayout('invalid'), readWorkbenchLayout());
  assert.deepEqual(
    readWorkbenchLayout('{"version":2,"right":{"tab":"nope","open":true},"bottom":null}'),
    readWorkbenchLayout()
  );
});
test('grid limits depend on both axes and repeat chats take an unused view', () => {
  for (const [w, h, n] of [
    [1500, 900, 6],
    [1200, 900, 4],
    [1500, 680, 3],
    [920, 740, 2],
    [650, 850, 2],
    [650, 400, 1]
  ]) {
    assert.equal(gridSize(w, h).capacity, n);
  }
  assert.deepEqual(gridSize(1500, 900, 4), { columns: 2, capacity: 4 });
  assert.equal(nextView(['chat', 'teams', 'changes'], ['chat', 'teams']), 'changes');
  assert.equal(nextView(['chat'], ['chat']), 'chat');
});

test('either inspector can independently restore each available view, including duplicates', () => {
  for (const tab of ['teams', 'changes', 'preview'])
    for (const secondary of ['teams', 'changes', 'preview']) {
      const data = readWorkbenchLayout(
        JSON.stringify({
          version: 2,
          right: {
            open: true,
            split: 'vertical',
            tab,
            secondary,
            team: 'primary',
            secondaryTeam: 'other',
            teamView: 'Map',
            secondaryTeamView: 'Progress'
          }
        })
      );
      assert.equal(data.right.tab, tab);
      assert.equal(data.right.secondary, secondary);
      assert.equal(data.right.secondaryTeam, 'other');
      assert.equal(data.right.teamView, 'Map');
      assert.equal(data.right.secondaryTeamView, 'Progress');
      assert.deepEqual(readWorkbenchLayout(JSON.stringify(data)), data);
    }
  const bad = readWorkbenchLayout(
    JSON.stringify({
      version: 2,
      right: { open: true, tab: 'preview', secondary: 'terminal', split: 'vertical' }
    })
  );
  assert.equal(bad.right.split, 'none');
});

test('the saved grid keeps repeated chats, empty slots and team views without content', () => {
  const available = new Set(['chat', 'child']);
  const data = {
    preferred: 4,
    focus: 2,
    zoomed: true,
    slots: [
      {
        id: 'chat',
        view: 'chat',
        drafts: 'secret',
        saved: { preview: 'secret' },
        title: 'secret',
        concealed: false
      },
      {
        id: 'chat',
        view: 'teams',
        team: 'garden',
        teamView: 'Map',
        member: { id: 'child', view: 'chat', files: ['secret'] }
      },
      { id: 'deleted', view: 'terminal' },
      null,
      null,
      null
    ]
  };
  const saved = gridLayout(data, available);
  assert.deepEqual(saved, {
    preferred: 4,
    focus: 0,
    zoomed: true,
    slots: [
      { id: 'chat', view: 'chat' },
      {
        id: 'chat',
        view: 'teams',
        team: 'garden',
        teamView: 'Map',
        member: { id: 'child', view: 'chat' }
      },
      null,
      null,
      null,
      null
    ]
  });
  assert.deepEqual(gridLayout(JSON.parse(JSON.stringify(saved)), available), saved);
  assert.equal(gridLayout(data, new Set()), undefined);
  assert.equal(gridLayout({ slots: [] }, available), undefined);
  assert.equal(gridLayout({ slots: Array(6).fill(null) }, available)?.zoomed, false);
});
