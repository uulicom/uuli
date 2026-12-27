// What a new user lands on (src/lib/keepers/home-lines.ts and homeView's catch-up): Home lists
// what Uuli found from before it started, offers example asks from the person's own items, opens a
// chat with whatever is typed in its box, and Your list's header counts the catch-up.
// Every name here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { starters } from '#lib/ideas/starts.ts';
import {
  lessonProgress,
  lessons,
  packingPrompt,
  perspectives,
  toggleLesson
} from '#lib/ideas/lessons.ts';
import { findSettings } from '#lib/settings/catalog.ts';
import { suggestedProjects, type Project } from '#lib/chats/projects.ts';
import { HOME_OFF } from '#lib/day/lines.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchupLine, exampleAsks, listLede, type BoxItem } from '#lib/keepers/home-lines.ts';
import type { Ordered, Placed } from '#lib/keepers/order-types.ts';
import type { KeeperView } from '#lib/keepers/types.ts';
import { homeView } from '#lib/keepers/views.ts';

const item = (
  id: string,
  kind: BoxItem['kind'],
  who: string | null,
  title = 'Can you look at this?'
): BoxItem => ({ id, kind, who, title });
/** The test's `canReady`: an ask or a promise owed to a named person. */
const replyable = (k: BoxItem) => !!k.who && (k.kind === 'ask' || k.kind === 'promise');

const sam = item('a1', 'ask', 'Sam Okafor');
const lena = item('a2', 'ask', 'Lena');
const dentist = item('p1', 'plan', 'Dr Ruiz');
const scam = item('s1', 'scam', 'Parcel Desk');
const handle = item('a3', 'ask', '+44 7700 900123');

test("Home's off line says what Uuli is and what turning it on does", () => {
  assert.equal(
    `${HOME_OFF.before} ${HOME_OFF.button} ${HOME_OFF.after}`,
    'Uuli is off. Turn it on to keep your list current.'
  );
});

test("Home's catch-up line counts what Uuli found before it started", () => {
  assert.equal(
    catchupLine(4),
    'Uuli found 4 things from before it started. They may still be open.'
  );
  assert.equal(catchupLine(1), 'Uuli found 1 thing from before it started. It may still be open.');
});

test("Your list's header counts the catch-up and never says nothing waits above it", () => {
  const none = { waiting: 0, catchup: 0, onIt: 0, overdue: 0, dueToday: 0, dates: 0 };
  assert.equal(listLede(none), 'Nothing waiting on you.');
  assert.equal(listLede({ ...none, catchup: 4 }), '4 from before Uuli started.');
  assert.equal(
    listLede({ ...none, waiting: 2, catchup: 4, dates: 1 }),
    '2 waiting on you. 4 from before Uuli started. 1 date ahead.'
  );
  assert.equal(
    listLede({ ...none, onIt: 3, overdue: 1, dueToday: 2, dates: 2 }),
    "Nothing waiting on you. 3 you're on, 1 overdue. 2 dates ahead."
  );
});

test("the example asks come from the person's own items, three at most", () => {
  assert.deepEqual(exampleAsks([dentist, sam, lena], replyable), [
    { text: 'What do I need to do this week?' },
    { text: 'Draft a reply to Sam', item: 'a1' },
    { text: 'What was I working on yesterday?' }
  ]);
  // A handle or a number is never put in an example; the next person owed a reply is.
  assert.equal(exampleAsks([handle, lena], replyable)[1].text, 'Draft a reply to Lena');
  // Nothing owed a reply: the week, then the person's recent work.
  assert.deepEqual(
    exampleAsks([dentist, handle], replyable).map((e) => e.text),
    [
      'What do I need to do this week?',
      'What was I working on yesterday?',
      'What have I been busy with lately?'
    ]
  );
  // An empty list, or only a scam: no week to plan and no one to answer.
  for (const items of [[], [scam]])
    assert.deepEqual(
      exampleAsks(items, replyable).map((e) => e.text),
      [
        'What was I working on yesterday?',
        'What have I been busy with lately?',
        'What do you know about me?'
      ]
    );
});

test('Home can suggest useful questions without borrowing day notes or restricted tasks', () => {
  const starters = exampleAsks([], replyable, 3, 'tasks');
  assert.equal(starters.length, 3);
  assert.ok(starters.every((e) => !e.item && !/yesterday|lately|know about me/i.test(e.text)));
  assert.deepEqual(exampleAsks([sam], replyable, 3, 'tasks'), [
    { text: 'What do I need to do this week?' },
    { text: 'Draft a reply to Sam', item: 'a1' },
    starters[0]
  ]);
  assert.deepEqual(exampleAsks([sam], replyable, 2, 'question'), starters.slice(0, 2));
});

// "Draft a reply to Ade" gave a bake plan: Get it ready picked a plan by the job, as the box never
// said a reply was asked for. A reply is offered only where one fits, and pressing it asks for one.
test('an example reply is offered only where a reply fits', () => {
  const mum = item('m1', 'ask', 'Rana Aziz', 'Can you ring the surgery about my repeat?');
  const kit = item('k1', 'promise', 'Tobi Hale', "I'll bring the 30 loaves on Saturday");
  // A call's help is its plan, from its own Get it ready; the next person gets the reply.
  assert.deepEqual(exampleAsks([mum, kit], replyable)[1], {
    text: 'Draft a reply to Tobi',
    item: 'k1'
  });
  assert.ok(!exampleAsks([mum], replyable).some((e) => e.item));
});

test('whatever is typed in the box opens a chat, where the AI reads it', () => {
  // docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md: no code reads the line first.
  const page = readFileSync(
    join(import.meta.dirname, '../src/routes/(app)/home/+page.svelte'),
    'utf8'
  );
  const go = page.slice(page.indexOf('async function go('));
  const body = go.slice(0, go.indexOf('\n  }\n') + 4);
  assert.match(body, /const typed = \(example \?\? composer\.text\)\.trim\(\);/);
  assert.match(
    body,
    /await startChat\(\s*typed,\s*undefined,\s*example === undefined \? 'home' : undefined,\s*homeChoice,\s*project\?\.id\s*\);/
  );
  assert.doesNotMatch(
    body,
    /composer\.(text\s*=|clear\()/,
    'keep the draft until the chat takes it'
  );
  assert.doesNotMatch(body, /\bif \(i\.|goto\(|replyOn\(/, 'one path, a chat');
});

test('Home lists what Uuli found from before it started, less a date already on its line', () => {
  const placed = (over: Partial<Placed> & Pick<Placed, 'id' | 'place'>): Placed => ({
    section: 'on-it',
    group: 'none',
    score: 50,
    why: '',
    whyWhole: '',
    touches: [],
    urgent: false,
    held: null,
    back: null,
    mark: null,
    nudge: false,
    clash: null,
    ...over
  });
  const o: Ordered = {
    items: [
      placed({ id: 'n1', place: 'now', section: 'waiting' }),
      placed({ id: 'c1', place: 'apart', section: 'catchup' }),
      placed({ id: 'c2', place: 'apart', section: 'catchup' }),
      // A catch-up date the user took on, due today, shows on the dates line instead.
      placed({ id: 'c3', place: 'apart', section: 'catchup', group: 'today' }),
      placed({ id: 'o1', place: 'apart', section: 'older' })
    ],
    protected: null,
    partial: []
  };
  const k = (id: string, kind: KeeperView['kind'], committed = false) =>
    ({ id, kind, committed }) as KeeperView;
  const open = [
    k('n1', 'ask'),
    k('c1', 'ask'),
    k('c2', 'promise'),
    k('c3', 'plan', true),
    k('o1', 'ask')
  ];
  const home = homeView(o, open);
  assert.deepEqual(
    home.catchup.map((e) => e.k.id),
    ['c1', 'c2']
  );
  assert.deepEqual(
    home.dates.map((e) => e.k.id),
    ['c3']
  );
  assert.deepEqual(
    home.now.map((e) => e.k.id),
    ['n1']
  );
});

test('Home offers editable examples and matches local names without selecting a folder', () => {
  for (const choice of starters.make) assert.match(choice.text, /chat/i);
  for (const choice of starters.team) assert.match(choice.text, /team.+working copy/i);
  const projects: Project[] = [
    { id: 'a', name: 'Garden Club', path: '~/Projects/Spring', pinned: false, code: true },
    { id: 'b', name: 'Garden Club', path: 'C:\\Projects\\north-garden', pinned: true, code: true },
    { id: 'c', name: 'Pro', path: '~/Projects/pro', pinned: false, code: false }
  ];
  assert.deepEqual(suggestedProjects(projects, 'Garden club landing page'), projects.slice(0, 2));
  assert.deepEqual(suggestedProjects(projects, 'Update north garden'), [projects[1]]);
  assert.deepEqual(suggestedProjects(projects, 'Build a professional poll in projects'), []);
  assert.deepEqual(suggestedProjects(projects, ''), []);
});

test('Home lessons cover the built-in agents and compose only the details picked for practice', async () => {
  const { starterFaces } = await import('../src/lib/chats/starter-faces.ts');
  const { starterNames } = await import('../src/lib/server/workflows/builtins.ts');
  assert.equal(new Set(lessons.map((l) => l.id)).size, lessons.length);
  const starters = starterNames();
  for (const agent of starterFaces()) {
    const speaker = starters.find((item) => item.id === agent.id);
    assert.ok(speaker);
    assert.equal(perspectives[agent.id].role, speaker.role);
    assert.ok(perspectives[agent.id].answer.trim());
  }
  for (const lesson of lessons) assert.ok(lesson.prompt.trim());
  for (const who of [true, false])
    for (const format of [true, false]) {
      const result = packingPrompt(who, format);
      assert.equal(result.includes('toddler'), who);
      assert.equal(result.includes('checkable'), format);
    }
});

test('Learn Uuli hides on the final check in any order and can be reopened for review', () => {
  let progress = lessonProgress(null);
  for (const { id } of [...lessons].reverse()) {
    assert.equal(progress.visible, true);
    progress = toggleLesson(progress, id);
  }
  assert.equal(progress.visible, false);
  assert.equal(progress.completed.length, lessons.length);
  const review = lessonProgress(JSON.parse(JSON.stringify({ ...progress, visible: true })));
  assert.equal(review.visible, true);
  assert.equal(review.completed.length, lessons.length);
  const undone = toggleLesson(review, 'agents');
  assert.equal(undone.visible, true);
  assert.ok(!undone.completed.includes('agents'));
  assert.equal(toggleLesson(undone, 'agents').visible, false);
});

test('Learn Uuli preserves partial progress on dismissal, independently of collapsing', () => {
  const collapsed = lessonProgress(null, true);
  assert.equal(collapsed.collapsed, true);
  assert.equal(collapsed.visible, true);
  const partial = toggleLesson(collapsed, 'revise');
  const hidden = lessonProgress({ ...partial, visible: false });
  assert.equal(hidden.visible, false);
  assert.deepEqual(hidden.completed, ['revise']);
  const restored = lessonProgress({ ...hidden, visible: true, collapsed: false }, true);
  assert.deepEqual(restored, { visible: true, collapsed: false, completed: ['revise'] });
  assert.deepEqual(lessonProgress({ completed: ['revise', 'unknown', 'revise', 3] }), restored);
  assert.deepEqual(lessonProgress({ completed: 'agents', visible: 'false' }), lessonProgress(null));
});

test('Learn Uuli is easy to find in Settings on every desktop', () => {
  for (const os of ['darwin', 'linux', 'win32'] as const) {
    for (const query of ['learn uuli', 'lessons', 'tutorials']) {
      assert.equal(findSettings(query, false, os)[0]?.id, 'learn-uuli', os + ' ' + query);
    }
  }
});
