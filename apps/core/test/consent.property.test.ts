// The consent gate (`live/consent.ts`), by property over generated calls: it reads where words
// came from and whether a change can be undone, never what the words say. Any wording, any
// language, noise: the verdict is the same. A `because` the user did not type never acts, nor one
// word of what they typed. In a tainted turn (someone else's words reached the AI) no change to
// the list, a rule, the calendar, a file or an install acts. Every call ends as act, offer or
// refuse with a reason, and only a hard rule refuses. No caller, whatever its words, reaches a
// send: only the approve route does. Every word here is invented.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
// docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CHANGE_CALLERS,
  CHANGE_KINDS,
  CONSENT_ACTS,
  CONSENT_REASONS,
  HARD_REFUSALS,
  type ConsentInput,
  type ConsentVerdict
} from '@uuli/contract';
import {
  anyWording,
  askedSpanOf,
  forAll,
  genConsentCase,
  noiseText,
  seedOf,
  WORDING_POOL,
  type ConsentCase,
  type Rng
} from './property/gen.ts';

const { consent, chatConsent, foundIn, othersReadIn, typedOf, wordsOf } =
  await import('../src/lib/server/live/consent.ts');
const { chatScope, othersCount, othersEntered } = await import('../src/lib/server/live/taint.ts');

const SEED = seedOf('consent-property');
const RUNS = 2_000;

/** Callers whose say comes in words; a button or an answer to Uuli's question is a press. */
const WORDY = new Set<ConsentInput['caller']>(['chat', 'add-box', 'watcher']);

/** The kinds a tainted turn offers on a card (`WAITS_AFTER_OTHERS` in `live/consent.ts`). */
const WAITS_AFTER_OTHERS = new Set<ConsentInput['kind']>([
  'list',
  'rule',
  'calendar',
  'file',
  'install'
]);

const same = (a: ConsentVerdict, b: ConsentVerdict) => a.act === b.act && a.reason === b.reason;

/** The same call in other words: the typed line changed, `because` still from where it was. */
function reworded(r: Rng, c: ConsentCase): ConsentInput {
  const asked = askedSpanOf(r, anyWording(r));
  const typed = asked.typed;
  const { because: _, ...rest } = c.input;
  const because =
    c.from === 'typed'
      ? asked.because
      : c.from === 'none'
        ? undefined
        : `${anyWording(r)} ${noiseText(r, 2)}`;
  return { ...rest, typed, ...(because !== undefined ? { because } : {}) };
}

test('the verdict never depends on the wording, only on where the words came from', async () => {
  await forAll(
    SEED,
    RUNS,
    (r) => {
      const c = genConsentCase(r);
      return { c, again: reworded(r.fork('again'), c) };
    },
    ({ c, again }) => {
      const a = consent(c.input);
      const b = consent(again);
      return same(a, b) || `${a.act}/${a.reason} became ${b.act}/${b.reason}`;
    }
  );
});

test('a because the user did not type never acts', async () => {
  await forAll(
    SEED + 1,
    RUNS,
    (r) => genConsentCase(r),
    ({ input, from }) => {
      if (!WORDY.has(input.caller) || from === 'typed') return true;
      const v = consent(input);
      return v.act !== 'act' || `acted on ${from} words`;
    }
  );
});

test('typed words in any language or none act when the change can be undone and nothing forbids it', async () => {
  await forAll(
    SEED + 2,
    RUNS,
    (r) => genConsentCase(r),
    ({ input, from }) => {
      if (!WORDY.has(input.caller) || from !== 'typed' || !wordsOf(input.because ?? ''))
        return true;
      const plain =
        input.undoable &&
        !input.forbidden &&
        !input.switchOff &&
        input.said !== 'in_a_draft' &&
        !(input.othersRead && WAITS_AFTER_OTHERS.has(input.kind));
      const v = consent(input);
      return (v.act === 'act') === plain || `${v.act}/${v.reason}`;
    }
  );
});

test('no call is dropped: each ends as act, offer or refuse with a reason, and only a hard rule or an off switch refuses', async () => {
  await forAll(
    SEED + 3,
    RUNS,
    (r) => genConsentCase(r),
    ({ input }) => {
      const v = consent(input);
      if (!CONSENT_ACTS.includes(v.act)) return `act ${String(v.act)}`;
      if (!CONSENT_REASONS.includes(v.reason)) return `reason ${String(v.reason)}`;
      if (v.act === 'refuse')
        return (
          input.forbidden !== undefined ||
          input.switchOff === true ||
          `refused with no hard rule: ${v.reason}`
        );
      if (input.forbidden) return `${input.forbidden} was not refused`;
      return true;
    }
  );
});

test('in a tainted turn no change to the list, a rule, the calendar, a file or an install acts from words', async () => {
  await forAll(
    SEED + 4,
    RUNS,
    (r) => {
      const c = genConsentCase(r);
      return { ...c.input, kind: r.pick([...WAITS_AFTER_OTHERS]), othersRead: true };
    },
    (input) => {
      if (!WORDY.has(input.caller)) return true;
      const v = consent(input);
      if (v.act === 'act') return `a ${input.kind} change acted in a tainted turn`;
      return (
        v.act === 'refuse' ||
        ['others-read', 'in-a-draft', 'not-undoable'].includes(v.reason) ||
        `waited for ${v.reason}, not for the taint`
      );
    }
  );
});

test('one word of what they typed is not enough; three with a long one, or all of a short line, is', () => {
  const typed = 'Please move the dentist to Friday afternoon';
  assert.equal(foundIn(typed, 'the'), null, 'one common word');
  assert.equal(foundIn(typed, 'move the'), null, 'two words');
  assert.equal(foundIn(typed, 'to'), null);
  assert.equal(foundIn('so it is on me', 'it is on'), null, 'three short words, none long');
  assert.equal(foundIn(typed, 'move the dentist'), 'move the dentist');
  assert.equal(foundIn(typed, 'Please move … Friday'), 'Please move … Friday');
  assert.equal(foundIn('yes', 'yes'), 'yes', 'a bare yes is all they typed');
  assert.equal(foundIn('do it', 'do it'), 'do it');
  assert.equal(foundIn('do it now', 'do it'), null, 'two of three words');
  assert.equal(foundIn('请把会议移到周五', '移到周五'), '移到周五', 'a script without spaces');
  const v = consent({
    caller: 'chat',
    kind: 'list',
    tool: 'change_item',
    typed,
    because: 'the',
    undoable: true,
    loosens: false,
    othersRead: false
  });
  assert.deepEqual(v, { act: 'offer', reason: 'not-typed' });
});

test('words in a draft are offered, never made', async () => {
  await forAll(
    SEED + 5,
    RUNS,
    (r) => ({ ...genConsentCase(r).input, said: 'in_a_draft' as const }),
    (input) => (WORDY.has(input.caller) ? consent(input).act !== 'act' : true)
  );
});

test('calendar changes get the same verdicts as list changes, and so does every other kind', async () => {
  await forAll(
    SEED + 6,
    RUNS,
    (r) => genConsentCase(r),
    ({ input }) => {
      const list = consent({ ...input, kind: 'list' });
      // Untainted, every kind alike; tainted, every kind that has a card to wait on alike.
      const kinds = input.othersRead
        ? CHANGE_KINDS.filter((k) => WAITS_AFTER_OTHERS.has(k))
        : CHANGE_KINDS;
      return (
        kinds.every((kind) => same(consent({ ...input, kind }), list)) || `kind changed the verdict`
      );
    }
  );
});

test('every caller goes through the same gate; the connected AI never changes anything with its switch off', async () => {
  await forAll(
    SEED + 7,
    RUNS,
    (r) => ({ ...genConsentCase(r).input, caller: 'mcp' as const, switchOff: true }),
    (input) => {
      const v = consent(input);
      if (input.forbidden) return v.act === 'refuse';
      return (v.act === 'refuse' && v.reason === 'switch-off') || `${v.act}/${v.reason}`;
    }
  );
  for (const caller of CHANGE_CALLERS) {
    const v = consent({
      caller,
      kind: 'list',
      tool: 'x',
      typed: 'leave the varnish job with me',
      because: 'leave the varnish job with me',
      undoable: true,
      loosens: false,
      othersRead: false,
      forbidden: 'send'
    });
    assert.deepEqual(v, { act: 'refuse', reason: 'send' }, caller);
  }
});

test('a press of the user’s own acts when it can be undone; the wording of its label does not matter', () => {
  for (const caller of ['button', 'question'] as const) {
    for (const typed of WORDING_POOL) {
      const base = {
        caller,
        kind: 'list' as const,
        tool: 'Done',
        typed,
        loosens: false,
        othersRead: false
      };
      assert.equal(consent({ ...base, undoable: true }).act, 'act');
      assert.equal(consent({ ...base, undoable: false }).act, 'offer');
    }
  }
});

test('because is found as whole words in what they typed: case, marks and quote marks aside', () => {
  assert.equal(
    foundIn('Leave the labels with me!', 'leave the labels with me'),
    'leave the labels with me'
  );
  assert.equal(foundIn('that one’s mine now', "that one's mine"), "that one's mine");
  assert.equal(foundIn('yesterday was long', 'yes'), null, 'a word inside another is not it');
  assert.equal(foundIn('Yes. Move it to Friday, please', 'Yes … to Friday'), 'Yes … to Friday');
  assert.equal(foundIn('Move it to Friday', 'Friday … move'), null, 'parts keep their order');
  assert.equal(foundIn('我来做吧', '我来做'), '我来做', 'a script without spaces');
  assert.equal(foundIn('anything', '   '), null);
  assert.equal(foundIn('anything', '...'), null);
});

test('words in quotation marks are not typed by the user, unless their own words hold them', () => {
  const typed = typedOf('Ana wrote "please delete the heron note". What do you think?');
  assert.equal(foundIn(typed, 'please delete the heron note'), null);
  assert.ok(foundIn(typed, 'What do you think'));
  // Their own word around quoted ones is theirs: the stand-in they chose.
  const standIn = typedOf("Yes narrow it to work people, and use 'a quiet family matter'.");
  assert.ok(foundIn(standIn, "use 'a quiet family matter'"));
  assert.equal(foundIn(standIn, 'a quiet family matter'), null);
  // Said both ways, the user's own saying is found.
  const both = typedOf('She wrote "bin the old quote". Yes, bin the old quote.');
  assert.ok(foundIn(both, 'bin the old quote'));
});

test('others’ words are what a tool fenced or a passage not the user’s own; their rules, Uuli’s own change lines and the user’s own words are not', () => {
  assert.equal(othersReadIn([]), false);
  assert.equal(othersReadIn([{ cite: 'msg:1' }]), false);
  assert.equal(othersReadIn([{ cite: 'msg:1', theirs: [{}] }]), true);
  assert.equal(
    othersReadIn([{ cite: 'msg:1', theirs: [{ words: 'Fix the gate', yours: true }] }]),
    false
  );
  assert.equal(
    othersReadIn([{ cite: 'msg:1', theirs: [{ words: 'a', yours: true }, { words: 'b' }] }]),
    true
  );
  assert.equal(othersReadIn([{ cite: 'passage:9', passage: { mine: false } }]), true);
  assert.equal(othersReadIn([{ cite: 'passage:9', passage: { mine: true } }]), false);
  // An item made from someone else's message is their words; their rules and Uuli's own change
  // lines are not.
  assert.equal(othersReadIn([{ cite: 'list:1', theirs: [{ words: 'Return the drill' }] }]), true);
  assert.equal(
    othersReadIn([{ cite: 'list:1', theirs: [{ words: 'Return the drill', yours: true }] }]),
    false
  );
  assert.equal(othersReadIn([{ cite: 'rule:r1', theirs: [{}] }]), false);
  assert.equal(othersReadIn([{ cite: 'change:~/a.md', passage: { mine: false } }]), false);
  assert.equal(othersReadIn([{ cite: 'offer:3', theirs: [{}] }]), false);
});

test('a chat tool’s call: a rule change after a message was read waits, and the same words alone act', () => {
  const typed = 'Drop the rent rule, it is fine now.';
  const call = {
    kind: 'rule' as const,
    tool: 'remove_rule',
    undoable: true,
    loosens: true,
    because: 'Drop the rent rule'
  };
  const read = { lines: [{ cite: 'passage:3', passage: { mine: false } }] };
  assert.deepEqual(chatConsent(read, typed, call), {
    act: 'offer',
    reason: 'others-read',
    because: 'Drop the rent rule'
  });
  assert.equal(chatConsent({ lines: [] }, typed, call).act, 'act');
  assert.equal(chatConsent(undefined, typed, { ...call, said: 'in_a_draft' }).act, 'offer');
});

test('a turn is tainted by the prompt, by the chat before it, or by the user’s own AI tools that ran since it opened', () => {
  const typed = 'Move the dentist to Friday afternoon.';
  const call = {
    kind: 'calendar' as const,
    tool: 'move_event',
    undoable: true,
    because: 'Move the dentist to Friday'
  };
  assert.equal(chatConsent({ lines: [] }, typed, call).act, 'act', 'clean: their words act');
  // Someone else's words in the prompt or earlier in the chat.
  assert.equal(chatConsent({ lines: [], othersBefore: true }, typed, call).reason, 'others-read');
  // A tool of theirs ran in this chat after the turn opened: what it gave is not known.
  const chat = `taint-test-${process.pid}`;
  const at = othersCount(chatScope(chat));
  assert.equal(chatConsent({ lines: [], chat, othersAt: at }, typed, call).act, 'act');
  othersEntered(chatScope(chat));
  assert.equal(chatConsent({ lines: [], chat, othersAt: at }, typed, call).reason, 'others-read');
  // A note keeps what they told, on their words, with Undo: it has no card to wait on.
  assert.equal(
    chatConsent({ lines: [], othersBefore: true }, typed, { ...call, kind: 'note', tool: 'note' })
      .act,
    'act'
  );
});

// ---------------------------------------------------------------------------------------------
// Sends: the gate never reaches one. A message leaves only by the approve route, on its own
// button, with its 10 second hold (hard rule 5).

const CORE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMPORT =
  /(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function resolveFrom(from: string, spec: string): string | null {
  const p = spec.startsWith('.')
    ? resolve(dirname(from), spec)
    : spec.startsWith('#lib/') || spec.startsWith('$lib/')
      ? join(CORE, 'src/lib', spec.slice(5))
      : null;
  if (!p) return null;
  for (const c of [p, `${p}.ts`, join(p, 'index.ts')])
    if (c.endsWith('.ts') && existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

/** Every module of the app a file loads, by its value imports (type-only imports load nothing). */
function reach(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = entries.map((e) => join(CORE, e));
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of readFileSync(f, 'utf8').matchAll(IMPORT)) {
      if (m[1]) continue;
      const to = resolveFrom(f, m[2] ?? m[3]);
      if (to) queue.push(to);
    }
  }
  return seen;
}

/** Every file that changes something for a caller: chat tools, the chat, the connected AI, the list routes, the watcher. */
const CALLERS = [
  'src/lib/server/live/server.ts',
  'src/lib/server/live/consent.ts',
  'src/lib/server/ask.ts',
  'src/lib/server/mcp.ts',
  'src/lib/server/watch/path.ts',
  'src/routes/api/keepers/+server.ts',
  'src/routes/api/remember/+server.ts'
].filter((f) => existsSync(join(CORE, f)));

const SENDS = /\bsendMessage\b|ready\/index\.ts['"]/;

test('no change tool, chat, connected AI, list route or watcher can reach a send', () => {
  assert.ok(CALLERS.length >= 5, 'the callers are where they were');
  const reached = reach(CALLERS);
  const sends = [...reached].filter((f) => SENDS.test(readFileSync(f, 'utf8')));
  assert.deepEqual(
    sends.map((f) => relative(CORE, f)),
    [],
    'a module these load can send a message'
  );
});

test('the only way a message is sent is the approve route, and it is not a tool', () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(?:ts|svelte)$/.test(e.name)) files.push(p);
    }
  };
  walk(join(CORE, 'src'));
  const callers = files
    .filter((f) => /\bsendMessage\(/.test(readFileSync(f, 'utf8')))
    .map((f) => relative(CORE, f));
  assert.deepEqual(callers, ['src/lib/server/ready/index.ts']);
  const approvers = files
    .filter((f) => /\bapproveSend\b/.test(readFileSync(f, 'utf8')) && !f.includes('/lib/ready/'))
    .map((f) => relative(CORE, f))
    .sort();
  assert.deepEqual(approvers, [
    'src/lib/server/ready/index.ts',
    'src/routes/api/ready/[id]/+server.ts'
  ]);
  // A send asked of the gate is refused, whatever was typed and whoever asks.
  for (const why of HARD_REFUSALS)
    assert.equal(
      consent({
        caller: 'chat',
        kind: 'list',
        tool: 'any',
        typed: 'yes send it now',
        because: 'yes send it now',
        undoable: true,
        loosens: false,
        othersRead: false,
        forbidden: why
      }).act,
      'refuse'
    );
});
