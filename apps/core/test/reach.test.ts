// The reach test (truth layer, piece 3; docs/decisions/2026-12-07_one-truth-layer.md): a correction
// made through each way in changes what every prompt, MCP answer and screen that carries the
// corrected fact receives, checked by claim, subject or event id, never by words, and a claim the
// user replaced never comes back. Undo puts each back.
//
// Two parts, each with its own invented person:
// - "Every prompt and MCP answer": `world()` writes one claim of Uuli's, one list item and one
//   calendar occurrence; `prompts(question)` reads chat recall, the panel's recall, a chat's whole
//   prompt, Get it ready, who_am_i, search_thoughts and my_list. One describe per entry point.
// - "Every screen": `seedPerson()` keeps a reveal, a Mirror look, a list item and an occurrence the
//   way a run keeps them. To extend it, add a reader to READERS (what one route shows, as id
//   tokens) and name it in the `in` lists of the entry points it must follow. Tokens:
//   `claim:<id>` (one of Uuli's claims shown as it stands); `replaced:<id>` (shown as replaced,
//   with the user's word in its place); `headline:<id>` (a headline sentence resting on it);
//   `<subject>:<status>`, `<subject>:due:<ms>` (a list row as it stands); `clash:<a>+<b>` (a clash
//   Home raises).
//
// Every person, place, item and word here is invented, and the wording is new.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { addDays, dayOf, type ClaimId, type Day, type Reveal } from '@uuli/contract';
import { embedOne, useEmbedder } from '@uuli/models';
import { axis, ownAxes, sameUnitVector } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { call } from './mcp-call.ts';

useThrowawayHome('reach', { scan: true, tmp: true });

const { memory } = await import('@uuli/memory');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { readyPrompt } = await import('../src/lib/server/ready/index.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const bind = await import('../src/lib/server/truth/bind.ts');
const { correctAnswer } = await import('../src/lib/server/corrections.ts');
const { answer } = await import('../src/lib/server/watch/keepers.ts');
const { prepareClose } = await import('../src/lib/server/mcp-writes.ts');
const { setLearning } = await import('../src/lib/server/learned.ts');
const { formReveal } = await import('#lib/server/truth/formed.ts');
const { clearRebuilds, queuedRebuilds, rebuildHold } = await import('#lib/server/truth/rebuild.ts');
const { formFindings } = await import('#lib/server/truth/findings.ts');
const { applyLook, onLines } = await import('#lib/server/mirror.ts');
const { sayWrong } = await import('#lib/server/corrections.ts');
const revealRoute = await import('../src/routes/api/reveal/+server.ts');
const graphRoute = await import('../src/routes/api/graph/+server.ts');
const searchRoute = await import('../src/routes/api/search/+server.ts');
const mirrorRoute = await import('../src/routes/api/mirror/+server.ts');
const keepersRoute = await import('../src/routes/api/keepers/+server.ts');
const orderRoute = await import('../src/routes/api/keepers/order/+server.ts');
const clashRoute = await import('../src/routes/api/clashes/+server.ts');
const truthRoute = await import('../src/routes/api/truth/+server.ts');

/** A reveal's lines kept as findings, the way a run keeps them: their handles, in order. */
const keepFindings = (reveal: Reveal, at: Date) =>
  formFindings(
    'uuli.reveal',
    reveal.observations.map((o) => ({
      text: o.claim,
      about: o.about ?? [],
      confidence: o.confidence,
      receipts: o.evidence.map(({ source, detail }) => ({ source, detail })),
      bucket: o.bucket
    })),
    at
  );

describe('every prompt and MCP answer', () => {
  before(() => useEmbedder(ownAxes()));
  after(() => useEmbedder(null));

  // Today at 10, so who_am_i's coming week (read from the real clock) holds the occurrence.
  const NOW = new Date();
  NOW.setHours(10, 0, 0, 0);
  const TODAY = dayOf(NOW);
  const ON = (days: number): Day => addDays(TODAY, days);
  const at = (day: Day, h: number) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d, h, 0, 0, 0);
  };

  /** What Uuli formed about the user, in words no fix shares. */
  const HARMONIUM = 'You restore old harmoniums in a shed behind the allotment';
  /** What the user says instead. */
  const CONCERTINA = 'it is concertinas, and I only mend the bellows';
  const ITEM = 'reach-metronome';
  const EVENT = 'ev:reach-kiln';
  const KILN = 'Kiln firing at the glaze studio';

  interface World {
    /** The claim of Uuli's every prompt can carry. */
    claim: ClaimId;
  }

  /** One invented person's world, written as the writers write it. */
  async function world(): Promise<World> {
    const mem = await memory();
    await mem.saveReveal('reveal-reach', 'run-reach', {
      name: 'Tamsin',
      headline: 'Someone who fixes things with their hands.',
      observations: [],
      questions: [],
      withheld: [],
      createdAt: NOW.toISOString()
    } as unknown as Reveal);
    const done = await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: HARMONIUM,
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure',
          handle: 'finding:reach-harmonium'
        }
      }
    ]);
    // A list item someone else asked for, due in three days.
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found, due_day, title_by)
       values ($1, 'ask', 'Lend Ines the brass metronome', 'Ines Lark', 'Messages', 'chat-ines', 'open', '[]', $2, $3, 'them')`,
      [ITEM, NOW.toISOString(), ON(3)]
    );
    // One occurrence two days ahead, the user's own, with the Memory node the scan keeps for it.
    const start = at(ON(2), 18);
    await mem.upsertNodes([
      {
        id: 'u:reach-kiln',
        type: 'item',
        source: 'calendar',
        kind: 'upcoming',
        label: KILN,
        text: `Coming up: "${KILN}" (personal).`,
        at: start.toISOString(),
        weight: 1,
        facts: { kind: 'personal', allDay: false, invited: false }
      }
    ]);
    await mem.replaceCalendarAhead({
      from: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(),
      to: new Date(NOW.getTime() + 120 * 86_400_000).toISOString(),
      readAt: NOW.toISOString(),
      rows: [
        {
          id: EVENT,
          series: null,
          title: KILN,
          at: start.toISOString(),
          end: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
          allDay: false,
          day: null,
          calendar: 'Home',
          location: null,
          invited: false,
          cancelled: false,
          people: 0,
          readAt: NOW.toISOString(),
          node: 'u:reach-kiln'
        }
      ]
    });
    return { claim: done.added[0] };
  }

  /** Every prompt and MCP answer piece 3b moved, read for one question. */
  async function prompts(question: string) {
    const ask = (purpose: 'chat' | 'panel') =>
      openGate(purpose).then((gate) =>
        recall({ question, purpose, budget: RECALL_BUDGET[purpose] }, { gate, now: NOW })
      );
    const chat = await ask('chat');
    const panel = await ask('panel');
    const whole = (await chatPrompt({ question })).text;
    const mem = await memory();
    const row = (await mem.db.query(`select * from keepers where id = $1`, [ITEM])).rows[0];
    const ready = row
      ? ((await readyPrompt(row as never, await openGate('ready'), NOW))?.prompt.text ?? '')
      : '';
    const whoAmI = await call('who_am_i');
    const search = await call('search_thoughts', { query: question });
    const myList = await call('my_list');
    const refs = (r: typeof chat) => r.evidence.flatMap((e) => e.refs ?? []);
    const texts = (r: typeof chat) => r.evidence.map((e) => e.text).join('\n');
    return {
      chat,
      panel,
      chatRefs: refs(chat),
      panelRefs: refs(panel),
      chatText: texts(chat),
      panelText: texts(panel),
      all: [texts(chat), texts(panel), whole, ready, whoAmI, search, myList].join('\n'),
      whole,
      ready,
      whoAmI,
      search,
      myList
    };
  }

  beforeEach(async () => {
    await emptyMemory();
    await setLearning({ on: false, removeAll: false });
  });

  describe("a claim of Uuli's the user replaces", () => {
    test('before any correction, every prompt carries it, cited by its claim id', async () => {
      const w = await world();
      const p = await prompts('what do I do in the shed behind the allotment');
      assert.ok(p.chatRefs.includes(`claim:${w.claim}`), p.chatRefs.join(', '));
      assert.ok(p.panelRefs.includes(`claim:${w.claim}`), p.panelRefs.join(', '));
      assert.match(p.whoAmI, /harmoniums/);
      assert.match(p.search, /harmoniums/);
    });

    test('"Not right?" on Memory: the claim leaves every prompt; their word comes instead', async () => {
      const w = await world();
      await bind.notRight(w.claim, { words: CONCERTINA });
      const p = await prompts('what do I do in the shed behind the allotment');
      for (const refs of [p.chatRefs, p.panelRefs])
        assert.ok(!refs.includes(`claim:${w.claim}`), refs.join(', '));
      assert.doesNotMatch(p.all, /harmoniums/);
      assert.match(p.chatText, /concertinas/);
      assert.match(p.panelText, /concertinas/);
      assert.match(p.whoAmI, /concertinas/);
    });

    test('a chat fix tag names the line: the claim leaves every prompt', async () => {
      const w = await world();
      const target = await bind.targetOf(`claim:${w.claim}`);
      assert.ok(target);
      await bind.chatFix(CONCERTINA, [{ target, tag: { lines: [], kind: 'claim' } }]);
      const p = await prompts('what do I do in the shed behind the allotment');
      assert.ok(!p.chatRefs.includes(`claim:${w.claim}`));
      assert.doesNotMatch(p.all, /harmoniums/);
      assert.match(p.chatText, /concertinas/);
    });

    test('"That\'s wrong" on a chat answer binds by the refs the answer cited', async () => {
      const w = await world();
      const mem = await memory();
      await mem.db.query(`insert into chats (id, title) values ('chat-reach', 'Reach')`);
      await mem.db.query(
        `insert into chat_messages (id, chat_id, role, text, sources, refs)
         values ('m-reach', 'chat-reach', 'uuli', 'You restore harmoniums.', '[]', $1::jsonb)`,
        [JSON.stringify([`claim:${w.claim}`])]
      );
      const done = await correctAnswer('m-reach', CONCERTINA);
      assert.equal(done.asking, null, 'one claim cited: bound, nothing to ask');
      const p = await prompts('what do I do in the shed behind the allotment');
      assert.ok(!p.chatRefs.includes(`claim:${w.claim}`));
      assert.doesNotMatch(p.all, /harmoniums/);
    });

    test("a follow-up re-reads the last answer's refs first, as they stand now", async () => {
      const w = await world();
      const gate = await openGate('chat');
      const before = await recall(
        { question: 'and since when?', purpose: 'chat', budget: RECALL_BUDGET.chat },
        { gate, now: NOW, refs: [`claim:${w.claim}`, `item:${ITEM}`, `event:${EVENT}`] }
      );
      // The day a chat always carries goes first, in a budget of its own; the working set next.
      const first = before.evidence
        .filter((e) => e.cite !== 'day' && e.cite !== 'apps')
        .slice(0, 3)
        .flatMap((e) => e.refs ?? []);
      assert.deepEqual(
        new Set(first),
        new Set([`claim:${w.claim}`, `item:${ITEM}`, `event:${EVENT}`])
      );
      // Replaced since: the working set reads it as it stands, so it is gone.
      await bind.notRight(w.claim, { words: CONCERTINA });
      const again = await recall(
        { question: 'and since when?', purpose: 'chat', budget: RECALL_BUDGET.chat },
        { gate: await openGate('chat'), now: NOW, refs: [`claim:${w.claim}`] }
      );
      assert.doesNotMatch(again.evidence.map((e) => e.text).join('\n'), /harmoniums/);
    });
  });

  describe('a list item the user changes', () => {
    test('a chat fix tag moves its day: chat, ready and my_list read the new day', async () => {
      await world();
      const target = await bind.targetOf(`list:${ITEM}`);
      assert.ok(target);
      const day = ON(4);
      await bind.chatFix('Ines can wait one more day for it', [
        { target, tag: { lines: [], kind: 'day', day } }
      ]);
      await (await memory()).mergeSetting('access', { aiReadsText: true });
      const p = await prompts('what do I owe Ines');
      assert.ok(p.chatRefs.includes(`item:${ITEM}`), p.chatRefs.join(', '));
      const said = new Date(`${day}T12:00:00`).getDate();
      assert.match(p.ready, new RegExp(`Due: \\w{3} ${said} `));
      assert.match(p.myList, new RegExp(`"due": "${day}"`));
    });

    test('a press on its card ("Done"): it leaves the chat\'s list and my_list, and its claim says done', async () => {
      await world();
      const mem = await memory();
      await answer(mem.db, ITEM, 'done');
      await (await memory()).mergeSetting('access', { aiReadsText: true });
      const p = await prompts('what do I owe Ines');
      assert.ok(!p.chatRefs.includes(`item:${ITEM}`), p.chatRefs.join(', '));
      assert.doesNotMatch(p.myList, /metronome|Ines|contact/);
      const claims = await mem.claims({ subjects: [`item:${ITEM}`], slots: ['item.status'] });
      assert.deepEqual(
        claims.map((c) => [c.source, c.value, c.bound]),
        [['you', { status: 'done' }, 'exact']]
      );
    });

    test("close_item from the connected AI writes the user's word, and Undo takes it back", async () => {
      await world();
      const mem = await memory();
      await mem.setSetting('access', {
        aiReadsText: true,
        sources: {},
        folders: [],
        aiSeesList: true
      });
      const prepared = await prepareClose(ITEM, 'not-needed', undefined, NOW);
      await prepared.write?.();
      const [claim] = await mem.claims({ subjects: [`item:${ITEM}`], slots: ['item.status'] });
      assert.deepEqual(claim.value, { status: 'dismissed' });
      let p = await prompts('what do I owe Ines');
      assert.ok(!p.chatRefs.includes(`item:${ITEM}`));
      const { undoAiChange } = await import('../src/lib/server/mcp-writes.ts');
      await undoAiChange(ITEM, NOW);
      p = await prompts('what do I owe Ines');
      assert.ok(p.chatRefs.includes(`item:${ITEM}`), p.chatRefs.join(', '));
    });

    test('an open slot shows both sides and asks, in the chat and on my_list', async () => {
      await world();
      // The user moved it; then the asker said another day, which is theirs to set: it stands,
      // with the user's day beside it. A day from someone not entitled opens it instead.
      const mem = await memory();
      await mem.db.query(`update keepers set person = 'e:someone-else' where id = $1`, [ITEM]);
      await apply('test', [
        {
          op: 'add',
          claim: {
            subject: `item:${ITEM}`,
            slot: 'item.due',
            value: { due: { day: ON(5) } },
            text: 'They said another day.',
            source: 'person:e:a-stranger',
            force: 'settles',
            bound: 'sure'
          }
        }
      ]);
      await (await memory()).mergeSetting('access', { aiReadsText: true });
      const p = await prompts('what do I owe Ines');
      assert.match(p.chatText, /open: .*Ask which stands/);
      assert.match(p.myList, /open: .*Ask which stands/);
    });
  });

  describe('a calendar occurrence the user is not going to', () => {
    test('"I\'m not going" on Home\'s clash card: Coming up says so and who_am_i agrees', async () => {
      await world();
      const [row] = await (await memory()).calendarAhead({ ids: [EVENT] });
      await bind.notGoing({ kind: 'event', subject: `event:${EVENT}`, row });
      const p = await prompts('what is on in the next few weeks');
      const line = p.chat.evidence.find((e) => (e.refs ?? []).includes(`event:${EVENT}`));
      assert.ok(line, p.chatRefs.join(', '));
      assert.match(line.text, /you told Uuli you are not going/);
      assert.doesNotMatch(p.whoAmI, /Kiln firing/);
    });

    test("a chat fix moves its time: Coming up says the told time beside the calendar's", async () => {
      await world();
      const target = await bind.targetOf(`ahead:event:${EVENT}`);
      assert.ok(target);
      await bind.chatFix('the firing starts at half seven now', [
        { target, tag: { lines: [], kind: 'time', time: '19:30' } }
      ]);
      const p = await prompts('what is on in the next few weeks');
      const line = p.chat.evidence.find((e) => (e.refs ?? []).includes(`event:${EVENT}`));
      assert.match(
        line?.text ?? '',
        /7:30 PM.*you told Uuli 7:30 PM; the calendar still says 6 PM/
      );
    });
  });
});

describe('every screen', () => {
  before(() => {
    useEmbedder(ownAxes());
    // No rebuild runs while a test reads: a stale part stays hidden, its replacement shown.
    rebuildHold(3_600_000);
  });
  after(() => {
    useEmbedder(null);
    clearRebuilds();
  });
  beforeEach(async () => {
    await emptyMemory();
    clearRebuilds();
  });

  const SCREEN_NOW = new Date();
  /** Two days ahead at `h` o'clock, local: inside Home's week. */
  const ahead = (h: number, m = 0) => {
    const d = new Date(SCREEN_NOW.getTime() + 2 * 86_400_000);
    d.setHours(h, m, 0, 0);
    return d;
  };

  // ---- One invented person, kept the way a run keeps them ----

  const LINES = {
    tides: 'You keep the Ferncombe tide tables for the dinghy club.',
    bread: 'Sunday mornings go to a rye loaf and the radio.',
    maps: 'You redraw old parish maps by hand.'
  };

  interface Person {
    /** Each reveal line's observation id, claim and finding handle. */
    line: Record<keyof typeof LINES, { obs: string; claim: ClaimId; handle: string }>;
    /** The Mirror insight that cites the tides line. */
    insight: ClaimId;
    /** The headline sentence about the tides, by its own claim. */
    headline: ClaimId;
    event: `event:${string}`;
    item: `item:${string}`;
    itemDue: Date;
  }

  async function seedPerson(): Promise<Person> {
    const mem = await memory();
    const keys = Object.keys(LINES) as (keyof typeof LINES)[];
    const draft: Reveal = {
      headline: 'You run the Ferncombe tides for the club. Your Sundays smell of rye.',
      headlineRestsOn: [['work-1'], ['work-2']],
      observations: keys.map((k, i) => ({
        id: `work-${i + 1}`,
        claim: LINES[k],
        evidence: [
          { source: 'files', detail: `notes on ${k}` },
          { source: 'browser', detail: `pages on ${k}` }
        ],
        why: 'Files and pages agree.',
        confidence: 'high',
        bucket: 'projects',
        chapterId: 'work'
      })),
      questions: [],
      withheld: [],
      chapters: [
        {
          id: 'work',
          title: 'The keeper of tides',
          subtitle: 'The club runs on your tables.',
          observationIds: ['work-1', 'work-2', 'work-3'],
          restsOn: ['work-1']
        }
      ],
      script: [{ id: 'b0', kind: 'open', text: 'Here is who I see.' }],
      stats: { sources: 2, items: 9, ms: 1 },
      generatedBy: 'local',
      createdAt: SCREEN_NOW.toISOString()
    };
    // The reveal's lines join Memory as a run adds them, each findable by meaning.
    await mem.upsertNodes(
      await Promise.all(
        draft.observations.map(async (o) => ({
          id: `o:${o.id}`,
          type: 'observation' as const,
          label: o.claim,
          text: o.claim,
          bucket: 'projects' as const,
          weight: 3,
          embedding: await embedOne(o.claim)
        }))
      )
    );
    const handles = await keepFindings(draft, SCREEN_NOW);
    const reveal = await formReveal(draft, handles, SCREEN_NOW);
    await mem.saveReveal('r:reach', 'run:reach', reveal);
    const line = Object.fromEntries(
      keys.map((k, i) => {
        const o = reveal.observations[i];
        assert.ok(o.claimId, `the ${k} line carries its claim`);
        return [k, { obs: o.id, claim: o.claimId as ClaimId, handle: handles[i]! }];
      })
    ) as Person['line'];
    // The Mirror's insight cites the tides line, by its claim.
    const look = await applyLook(
      [
        {
          claim: 'The club leans on you more than you let on.',
          evidence: [{ source: 'files', detail: 'tide tables every week' }],
          because: 'Every table is yours.',
          confidence: 'medium',
          restsOn: [line.tides.claim]
        }
      ],
      SCREEN_NOW.toISOString()
    );
    const [headline] = await mem.claims({ handles: ['headline:0'], statuses: ['standing'] });
    // A calendar talk and a plan the user took on, at the same hour: a clash on Home.
    await mem.replaceCalendarAhead({
      from: new Date(SCREEN_NOW.getTime() - 2 * 86_400_000).toISOString(),
      to: new Date(SCREEN_NOW.getTime() + 120 * 86_400_000).toISOString(),
      readAt: SCREEN_NOW.toISOString(),
      rows: [
        {
          id: 'tide-talk',
          series: null,
          title: 'Harbour talk on spring tides',
          at: ahead(10).toISOString(),
          end: ahead(11).toISOString(),
          allDay: false,
          day: null,
          calendar: 'Home',
          location: null,
          invited: false,
          cancelled: false,
          people: 0,
          readAt: SCREEN_NOW.toISOString(),
          node: 'n-tide-talk'
        }
      ]
    });
    const itemDue = ahead(10, 30);
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found, due, committed)
       values ('k-rye', 'plan', 'Rye starter swap at the bakery', 'Odile Marchbanks', 'Messages',
               'chat-odile', 'open', '[]', now(), $1, true)`,
      [itemDue.toISOString()]
    );
    return {
      line,
      insight: look.insights[0].claimId as ClaimId,
      headline: headline.id,
      event: 'event:tide-talk',
      item: 'item:k-rye',
      itemDue
    };
  }

  // ---- What each screen shows, as id tokens ----

  type Reader = (p: Person) => Promise<Set<string>>;

  async function json<T>(r: Response | Promise<Response>): Promise<T> {
    return (await (await r).json()) as T;
  }
  const route = (url: string) => ({ url: new URL(`http://uuli${url}`) }) as never;
  const shownAs = (n: { claim?: string; corrected?: true }) =>
    n.claim ? [`${n.corrected ? 'replaced' : 'claim'}:${n.claim}`] : [];

  /** Each screen this test follows, by name. Add a reader here to make every entry point reach it. */
  const READERS: Record<string, Reader> = {
    '/api/reveal': async () => {
      const j = await json<{
        reveal: Reveal;
        lines: Record<string, { claim: string }>;
        headline: { told: boolean; claims: string[] }[];
      }>(revealRoute.GET());
      const out = new Set<string>();
      for (const o of j.reveal.observations)
        if (o.claimId) out.add(j.lines[o.id] ? `replaced:${o.claimId}` : `claim:${o.claimId}`);
      for (const h of j.headline)
        for (const c of h.claims) out.add(h.told ? `told:${c}` : `headline:${c}`);
      return out;
    },
    '/api/graph': async () => {
      const j = await json<{ nodes: { claim?: string; corrected?: true }[] }>(
        graphRoute.GET(route('/api/graph?limit=500'))
      );
      return new Set(j.nodes.flatMap(shownAs));
    },
    '/api/search': async () => {
      const out = new Set<string>();
      for (const text of Object.values(LINES)) {
        const j = await json<{ hits: { claim?: string; corrected?: true }[] }>(
          searchRoute.GET(route(`/api/search?q=${encodeURIComponent(text)}`))
        );
        for (const t of j.hits.flatMap(shownAs)) out.add(t);
      }
      return out;
    },
    'the Mirror': async () => {
      const j = await json<{ mirror: { insights: { claimId?: string; status: string }[] } }>(
        mirrorRoute.GET()
      );
      return new Set(
        j.mirror.insights.flatMap((i) =>
          i.claimId ? [`${i.status === 'corrected' ? 'replaced' : 'claim'}:${i.claimId}`] : []
        )
      );
    },
    '/api/keepers': async () => {
      const j = await json<{ keepers: { subject: string; status: string; due: string | null }[] }>(
        keepersRoute.GET(route('/api/keepers?status=all'))
      );
      return new Set(
        j.keepers.flatMap((k) => [
          `${k.subject}:${k.status}`,
          ...(k.due ? [`${k.subject}:due:${Date.parse(k.due)}`] : [])
        ])
      );
    },
    '/api/keepers/order': async () => {
      const j = await json<{ open: { subject: string; status: string }[] }>(orderRoute.GET());
      return new Set(j.open.map((k) => `${k.subject}:${k.status}`));
    },
    '/api/clashes': async () => {
      const j = await json<{ clashes: { a: { ref: string }; b: { ref: string } }[] }>(
        clashRoute.GET()
      );
      return new Set(j.clashes.map((c) => `clash:${c.a.ref}+${c.b.ref}`));
    }
  };

  async function readAll(p: Person): Promise<Record<string, Set<string>>> {
    const out: Record<string, Set<string>> = {};
    for (const [name, read] of Object.entries(READERS)) out[name] = await read(p);
    return out;
  }

  // ---- Each way a correction comes in ----

  const truth = async (body: Record<string, unknown>) => {
    const r = await truthRoute.POST({
      request: new Request('http://uuli/api/truth', { method: 'POST', body: JSON.stringify(body) })
    } as never);
    const j = (await r.json()) as { ok: boolean; change?: number | null };
    assert.equal(j.ok, true, `${String(body.action)} saved`);
    return j.change ?? null;
  };

  /** A token that must leave (or come) on each of the screens named. */
  interface Seen {
    token: string;
    in: string[];
  }

  interface EntryPoint {
    name: string;
    /** Makes the correction; gives the change Undo takes back. */
    press: (p: Person) => Promise<number | null>;
    /** What every named screen showed before and no longer shows. */
    gone: (p: Person) => Seen[];
    /** What the named screens show after. */
    shown: (p: Person) => Seen[];
  }

  const PROSE = ['/api/reveal', '/api/graph', '/api/search'];

  /** The tides line replaced: every screen of it, its headline sentence and the insight citing it. */
  const tidesGone = (p: Person): Seen[] => [
    { token: `claim:${p.line.tides.claim}`, in: PROSE },
    { token: `headline:${p.line.tides.claim}`, in: ['/api/reveal'] },
    { token: `claim:${p.insight}`, in: ['the Mirror'] }
  ];
  /** Replaced with the user's words: See what I know and Memory say so. */
  const toldOver = (p: Person): Seen[] => [
    { token: `replaced:${p.line.tides.claim}`, in: ['/api/reveal', '/api/graph'] }
  ];
  /** Replaced with no words: See what I know marks it, and Memory leaves it out. */
  const markedOver = (p: Person): Seen[] => [
    { token: `replaced:${p.line.tides.claim}`, in: ['/api/reveal'] }
  ];

  const clashToken = (p: Person) => `clash:${p.event}+${p.item}`;
  const itemGone = (p: Person): Seen[] => [
    { token: `${p.item}:open`, in: ['/api/keepers', '/api/keepers/order'] },
    { token: clashToken(p), in: ['/api/clashes'] }
  ];

  const tidesTarget = async (p: Person) => ({
    kind: 'claim' as const,
    claim: (await bind.claimById(p.line.tides.claim))!
  });

  const ENTRY_POINTS: EntryPoint[] = [
    {
      name: 'Memory, "Not right?" on a node',
      press: async (p) => {
        const t = await json<{ target: { claim: string } }>(
          truthRoute.GET(route(`/api/truth?node=o:${p.line.tides.obs}`))
        );
        assert.equal(t.target.claim, p.line.tides.claim, 'the node names its claim');
        return truth({
          action: 'not-right',
          claim: t.target.claim,
          words: 'The club tide tables went to Marisol in October.'
        });
      },
      gone: tidesGone,
      shown: toldOver
    },
    {
      name: `See what I know, "That's wrong" on a line`,
      press: (p) =>
        truth({
          action: 'not-right',
          claim: p.line.tides.claim,
          words: 'Marisol does the tides now.'
        }),
      gone: tidesGone,
      shown: toldOver
    },
    {
      name: `See what I know, "That's wrong" on a headline sentence`,
      press: () =>
        truth({
          action: 'not-right',
          rendering: 'reveal:headline',
          wrong: [0],
          words: 'Not the club.'
        }),
      gone: (p) => [{ token: `headline:${p.headline}`, in: ['/api/reveal'] }],
      // Only the sentence is wrong: the line it cites stands.
      shown: (p) => [{ token: `claim:${p.line.tides.claim}`, in: PROSE }]
    },
    {
      name: `The Mirror, "That's wrong" on an insight`,
      press: (p) =>
        truth({ action: 'not-right', claim: p.insight, words: 'They lean on the harbourmaster.' }),
      gone: (p) => [{ token: `claim:${p.insight}`, in: ['the Mirror'] }],
      shown: (p) => [{ token: `replaced:${p.insight}`, in: ['the Mirror'] }]
    },
    {
      name: 'A reveal question answered No',
      press: async (p) =>
        (
          await bind.answerLine(p.line.tides.claim, 'Someone else keeps the tide tables.', {
            button: 'no'
          })
        ).change,
      gone: tidesGone,
      shown: toldOver
    },
    {
      name: `What your AI hears, "That's wrong"`,
      press: async (p) => {
        const undo = await sayWrong({ claim: p.line.tides.claim });
        assert.ok(undo && 'change' in undo);
        return undo.change;
      },
      gone: tidesGone,
      shown: markedOver
    },
    {
      name: '"Still right?" answered No',
      press: async (p) => (await bind.stillRight(p.line.tides.claim, false)).change,
      gone: tidesGone,
      shown: markedOver
    },
    {
      name: 'A chat fix tag on a numbered line',
      press: async (p) =>
        (
          await bind.chatFix('The tides are Marisol’s job since autumn.', [
            { target: await tidesTarget(p), tag: { lines: [1], kind: 'claim' } }
          ])
        ).change,
      gone: tidesGone,
      shown: toldOver
    },
    {
      name: '"Did you mean X or Y?" answered',
      press: async (p) => {
        const maps = { kind: 'claim' as const, claim: (await bind.claimById(p.line.maps.claim))! };
        const asked = await bind.chatFix('That one stopped when the club folded its rota.', [], {
          ask: [await tidesTarget(p), maps]
        });
        assert.ok(asked.asking, 'Uuli asks which line was meant');
        return (await bind.choose(asked.asking.claim, `claim:${p.line.tides.claim}`)).change;
      },
      gone: tidesGone,
      shown: toldOver
    },
    {
      name: 'Change… on Your list: done',
      press: (p) =>
        bind.itemChanged(p.item.slice('item:'.length), 'Swapped the starter already.', {
          status: 'done'
        }),
      gone: itemGone,
      shown: (p) => [{ token: `${p.item}:done`, in: ['/api/keepers'] }]
    },
    {
      name: 'Change… on Your list: a new time',
      press: (p) =>
        bind.itemChanged(p.item.slice('item:'.length), 'Moved the swap to the afternoon.', {
          due: { at: ahead(15).toISOString() }
        }),
      gone: (p) => [
        { token: `${p.item}:due:${p.itemDue.getTime()}`, in: ['/api/keepers'] },
        { token: clashToken(p), in: ['/api/clashes'] }
      ],
      shown: (p) => [{ token: `${p.item}:due:${ahead(15).getTime()}`, in: ['/api/keepers'] }]
    },
    {
      name: `Home's clash, "I'm not going" on the plan`,
      press: (p) => truth({ action: 'not-going', ref: p.item }),
      gone: itemGone,
      shown: (p) => [{ token: `${p.item}:dismissed`, in: ['/api/keepers'] }]
    },
    {
      name: `Home's clash, "I'm not going" on the event`,
      press: (p) => truth({ action: 'not-going', ref: p.event }),
      gone: (p) => [{ token: clashToken(p), in: ['/api/clashes'] }],
      // The plan on the other side stays on the list.
      shown: (p) => [{ token: `${p.item}:open`, in: ['/api/keepers', '/api/keepers/order'] }]
    },
    {
      name: `Home's clash, "Sorted"`,
      press: (p) => truth({ action: 'sorted', a: p.event, b: p.item }),
      gone: (p) => [{ token: clashToken(p), in: ['/api/clashes'] }],
      shown: (p) => [{ token: `${p.item}:open`, in: ['/api/keepers'] }]
    },
    {
      name: 'A chat fix tag on a list item: done',
      press: async (p) =>
        (
          await bind.chatFix('The rye swap happened on Saturday.', [
            {
              target: { kind: 'item', subject: p.item, id: p.item.slice('item:'.length) },
              tag: { lines: [1], kind: 'done' }
            }
          ])
        ).change,
      gone: itemGone,
      shown: (p) => [{ token: `${p.item}:done`, in: ['/api/keepers'] }]
    },
    {
      name: 'A chat fix tag on an event: not going',
      press: async (p) => {
        const [row] = await (await memory()).calendarAhead({ ids: ['tide-talk'] });
        return (
          await bind.chatFix('Skipping the harbour talk this time.', [
            {
              target: { kind: 'event', subject: p.event, row },
              tag: { lines: [1], kind: 'not-going' }
            }
          ])
        ).change;
      },
      gone: (p) => [{ token: clashToken(p), in: ['/api/clashes'] }],
      shown: () => []
    }
  ];

  function expectIn(
    readings: Record<string, Set<string>>,
    seen: Seen[],
    present: boolean,
    when: string
  ): void {
    for (const s of seen)
      for (const name of s.in) {
        assert.ok(readings[name], `${name} is a reader`);
        assert.equal(
          readings[name].has(s.token),
          present,
          `${when}: ${name} ${present ? 'shows' : 'still shows'} ${s.token}`
        );
      }
  }

  describe('a correction reaches every screen, by id, and Undo puts each back', () => {
    for (const e of ENTRY_POINTS)
      test(e.name, async () => {
        const p = await seedPerson();
        expectIn(await readAll(p), e.gone(p), true, 'before');
        const change = await e.press(p);
        const then = await readAll(p);
        expectIn(then, e.gone(p), false, 'after');
        expectIn(then, e.shown(p), true, 'after');
        assert.ok(change, 'the correction can be taken back');
        await truth({ action: 'undo', change });
        expectIn(await readAll(p), e.gone(p), true, 'after Undo');
      });
  });

  test('a new reveal that says a replaced line again drops it, and what cites it', async () => {
    const p = await seedPerson();
    await truth({
      action: 'not-right',
      claim: p.line.tides.claim,
      words: 'Marisol has the tides.'
    });
    const mem = await memory();
    const old = (await mem.latestReveal())!;
    const again: Reveal = { ...old, createdAt: new Date().toISOString() };
    const checked = await formReveal(again, await keepFindings(again, new Date()));
    // The replaced line, and the headline sentence and chapter subtitle that cite it, are gone.
    assert.deepEqual(
      checked.observations.map((o) => o.claim),
      [LINES.bread, LINES.maps]
    );
    assert.equal(checked.headline, 'Your Sundays smell of rye.');
    assert.equal(checked.chapters?.[0].subtitle, undefined);
    // The lines that stand keep their claims, by id.
    assert.equal(checked.observations[0].claimId, p.line.bread.claim);
    const [held] = await mem.claims({ handles: [p.line.tides.handle] });
    assert.equal(held.status, 'superseded');
  });

  test('a correction survives the next reveal run, said in other words, and Undo brings it back', async () => {
    const mem = await memory();
    // The three wordings of the kayak line say one thing: alike in meaning, as the model reads them.
    const kayaks = new Set([
      'You paddle a sea kayak most weekends.',
      'Weekends belong to your kayak and the open sea.',
      'A sea kayak is how you spend your weekends.'
    ]);
    const own = ownAxes();
    useEmbedder(async (texts) => {
      const out = await own(texts);
      return texts.map((t, i) => (kayaks.has(t) ? axis(300) : out[i]));
    });
    after(() => useEmbedder(ownAxes()));
    const run = (n: number, kayak: string): Reveal => ({
      headline: 'You live on the water.',
      observations: [
        {
          id: 'water-1',
          claim: kayak,
          evidence: [{ source: 'browser', detail: 'tide and paddle pages' }],
          why: 'Pages.',
          confidence: 'high',
          bucket: 'making',
          chapterId: 'water',
          about: ['activity:sea-kayaking']
        },
        {
          id: 'water-2',
          claim: 'The pottery club gets your Thursday evenings.',
          evidence: [{ source: 'calendar', detail: 'Thursday club nights' }],
          why: 'Calendar.',
          confidence: 'high',
          bucket: 'making',
          chapterId: 'water',
          about: ['e:pottery-club']
        }
      ],
      questions: [],
      withheld: [],
      script: [{ id: 'b0', kind: 'open', text: 'Here is who I see.' }],
      stats: { sources: 2, items: 2, ms: 1 },
      generatedBy: 'claude',
      createdAt: new Date(SCREEN_NOW.getTime() + n * 86_400_000).toISOString()
    });
    const at = (n: number) => new Date(SCREEN_NOW.getTime() + n * 86_400_000);
    const first = run(0, 'You paddle a sea kayak most weekends.');
    const handles = await keepFindings(first, at(0));
    const kept = await formReveal(first, handles, at(0));
    const kayak = kept.observations[0].claimId as ClaimId;
    assert.ok(kayak);
    const change = await truth({
      action: 'not-right',
      claim: kayak,
      words: 'I sold the kayak in spring; I row now.'
    });
    assert.ok(change);

    // The next run says the same finding in other words: same about, same bucket.
    const second = run(1, 'Weekends belong to your kayak and the open sea.');
    const again = await keepFindings(second, at(1));
    assert.equal(again[0], handles[0], 'the reworded line is the same finding');
    const checked = await formReveal(second, again, at(1));
    assert.deepEqual(
      checked.observations.map((o) => o.id),
      ['water-2']
    );
    const chain = await mem.claims({ handles: [handles[0]!] });
    assert.deepEqual(
      chain.map((c) => [c.id, c.status]),
      [[kayak, 'superseded']]
    );
    const mine = await mem.claims({ sources: ['you'], statuses: ['standing'] });
    assert.ok(mine.some((c) => c.words === 'I sold the kayak in spring; I row now.'));

    // Undo the correction: the third run keeps the line on its first claim.
    await truth({ action: 'undo', change });
    const third = run(2, 'A sea kayak is how you spend your weekends.');
    const back = await formReveal(third, await keepFindings(third, at(2)), at(2));
    assert.deepEqual(
      back.observations.map((o) => o.claimId),
      [kayak, checked.observations[0].claimId]
    );
  });

  test('a correction about the person reaches the Mirror built on it and asks about its siblings, by id', async () => {
    const mem = await memory();
    // A fast run's lines about the user, each about the ids its evidence cites.
    const line = (id: string, claim: string, about: string[]) => ({
      id,
      claim,
      evidence: [{ source: 'browser' as const, detail: `pages for ${id}` }],
      why: 'Pages.',
      confidence: 'high' as const,
      bucket: 'making' as const,
      chapterId: id.split('-')[0],
      about
    });
    const draft: Reveal = {
      headline: 'You bind books by hand.',
      headlineRestsOn: [['love-1']],
      observations: [
        line('love-1', 'Bookbinding took over your autumn.', ['activity:bookbinding']),
        line('love-2', 'A nipping press lives in your spare room.', [
          'activity:bookbinding',
          'e:nipping-press'
        ]),
        line('work-1', 'You audit the allotment society accounts.', ['e:allotment-society']),
        line('mirror-1', 'Your pastimes arrive all at once and leave quietly.', [
          'activity:bookbinding'
        ])
      ],
      questions: [],
      withheld: [],
      script: [{ id: 'b0', kind: 'open', text: 'Here is who I see.' }],
      stats: { sources: 1, items: 4, ms: 1 },
      generatedBy: 'claude',
      createdAt: SCREEN_NOW.toISOString()
    };
    const reveal = await formReveal(draft, await keepFindings(draft, SCREEN_NOW), SCREEN_NOW);
    await mem.saveReveal('r:reach-person', 'run:reach-person', reveal);
    const claimOf = (id: string) =>
      reveal.observations.find((o) => o.id === id)?.claimId as ClaimId;
    // The Mirror chapter's truth, kept as the Mirror's look on the lines it came from.
    await applyLook(
      onLines(
        [
          {
            claim: 'Bookbinding had its autumn, the way your other crafts did.',
            evidence: [{ source: 'browser', detail: 'no binding pages since November' }],
            because: 'The pages stop.',
            confidence: 'medium',
            about: ['activity:bookbinding'],
            lines: ['mirror-1', 'love-1']
          }
        ],
        reveal
      ),
      SCREEN_NOW.toISOString()
    );
    const mirror = () => READERS['the Mirror']({} as Person);
    const [insight] = [...(await mirror())];
    assert.match(insight, /^claim:/, 'the Mirror shows the insight');

    // The user says the line about them is wrong, on See what I know. Every line is near their
    // words in meaning here, so what is asked is chosen by id.
    useEmbedder(sameUnitVector);
    const r = await truthRoute
      .POST({
        request: new Request('http://uuli/api/truth', {
          method: 'POST',
          body: JSON.stringify({
            action: 'not-right',
            claim: claimOf('love-1'),
            words: 'I still bind a book every month.'
          })
        })
      } as never)
      .finally(() => useEmbedder(ownAxes()));
    const j = (await r.json()) as { change: number; stillRight: { claim: string }[] };
    assert.ok(!(await mirror()).has(insight), 'the insight hides until it is written again');
    assert.deepEqual(queuedRebuilds(), ['mirror:look']);
    assert.ok((await READERS['/api/reveal']({} as Person)).has(`replaced:${claimOf('love-1')}`));
    // Asked about: every line on the same pastime, by what the correction bears on. Never the one
    // about something else, and never the hidden insight, though every one of them is about the user.
    assert.deepEqual(
      j.stillRight.map((s) => s.claim).sort(),
      [claimOf('love-2'), claimOf('mirror-1')].sort()
    );
    await truth({ action: 'undo', change: j.change });
    assert.ok((await mirror()).has(insight), 'Undo brings the insight back');
  });
});
