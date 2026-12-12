// One "say it any way" case in its own process: the world written into a fresh home and data
// folder, Uuli's local tool endpoint served on the case's port, the message sent through a chat as
// the user sends it (`say`), and the state read before and after. The parent starts it with the
// world's pinned clock and its folders already in the environment, so nothing here reads this
// Mac's own data. Writes `<dir>/result.json`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { AccessChoice, ReaderGroup } from '@uuli/contract';
import type { Msg } from '@uuli/funnel';
import { formsOf, lineOf, type SayCase } from './grid.ts';
import type { SortedLine, ThreadLine } from './intents.ts';
import { languageAsked, type After } from './score.ts';
import type { SayState } from './state.ts';
import {
  BELIEFS,
  itemsIn,
  messageAt,
  messagesIn,
  PRIORS,
  RELATIONS,
  rulesIn,
  SAY_ZONE,
  seenIn,
  studiedIn,
  toldIn,
  writeHome,
  type Prior,
  type WorldForm,
  type WorldMessage
} from './world.ts';

/**
 * A world rule's old audience list as the groups a rule keeps its topic from: "others" is anyone
 * the user writes to, and a list that names no group and no one is too.
 */
function groupsOf(audience: readonly string[], people?: readonly string[]): ReaderGroup[] {
  const groups = audience.flatMap((a): ReaderGroup[] =>
    a === 'others'
      ? ['anyone I write to']
      : a === 'work' || a === 'family' || a === 'clients' || a === 'friends'
        ? [a]
        : []
  );
  return groups.length || people?.length ? groups : ['anyone I write to'];
}

/** How long one message may take, its checks after it included. */
export const CASE_MS = 8 * 60_000;

export interface ChildResult {
  id: string;
  before: SayState;
  after: After;
  /** Changes that waited on a card for her yes. */
  waited: number;
  calls: number;
  costUsd: number;
  ms: number;
  reply: string | null;
  asides: string[];
  /** The tool calls, as the debug log kept them. */
  tools: unknown[];
  error?: string;
}

/** A local time in the world's zone as an instant: "2026-11-20", "08:00". */
function instant(day: string, time: string): string {
  // London is on UTC in November; the zone is named so a later world in another zone says so.
  if (SAY_ZONE !== 'Europe/London') throw new Error('instant() assumes London in November');
  return `${day}T${time}:00.000Z`;
}

/**
 * The messages as the messages processor keeps them (`processors/passages.ts`): one passage each,
 * `msg:<id>`, with who wrote it, the conversation and the app, embedded as the pipeline embeds
 * them. Read the way a chat reads any passage; Messages itself stays off, so no tool reads more.
 */
async function seedMessages(messages: WorldMessage[]): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const { mailTitle } = await import('../../processors/passages.ts');
  const { embedPassages } = await import('../../passages/embed.ts');
  const mem = await memory();
  await mem.upsertPassages(
    messages.map((m) => ({
      id: `msg:${m.id}`,
      source: m.app === 'Mail' ? 'mail' : 'messages',
      kind: 'message',
      item: `message:${m.id}`,
      title:
        m.app === 'Mail'
          ? mailTitle({
              id: m.id,
              app: 'Mail',
              conversation: m.conversation,
              conversationName: m.with,
              fromMe: m.fromMe,
              group: false,
              at: messageAt(m),
              text: m.text,
              ...(m.subject ? { subject: m.subject } : {})
            })
          : `${m.app}, with ${m.with}`,
      text: m.text.replace(/\s+/g, ' ').trim(),
      at: messageAt(m),
      from_me: m.fromMe,
      who: m.fromMe ? null : m.with,
      conversation: m.conversation,
      app: m.app
    }))
  );
  await embedPassages(messages.length, 120_000);
}

/**
 * Her own sent lines as her writing, as the writing processor keeps them, with "Let my AI study
 * how I write" on; then the corpus measured once, as the switch's first read does. No guide is
 * written: that would be an AI call.
 */
async function seedWriting(messages: WorldMessage[]): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const { embed } = await import('@uuli/models');
  const { registerOf } = await import('../../writing/register.ts');
  const { saveChoice } = await import('../../writing/state.ts');
  const { refreshCorpus } = await import('../../writing/corpus.ts');
  const mem = await memory();
  await saveChoice({ study: true });
  const mine = messages.filter((m) => m.fromMe);
  const vectors = await embed(mine.map((m) => m.text.slice(0, 1000)));
  await mem.upsertWriting(
    mine.map((m, i) => {
      const source = m.app === 'Mail' ? 'mail' : 'messages';
      return {
        id: `msg:${m.id}`,
        source,
        register: registerOf({ source, text: m.text, origin: m.app, group: false }),
        text: m.text,
        origin: m.app,
        words: (m.text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length,
        at: messageAt(m),
        embedding: vectors[i],
        app: m.app,
        conversation: m.conversation,
        conversation_name: m.with,
        is_group: false,
        from_me: true,
        native_id: m.id
      };
    })
  );
  await refreshCorpus();
}

/**
 * Seeds memory with the world's access, list, rules, messages and writing (in the case's forms),
 * told lines, who her partner and sister are, and Uuli's own beliefs.
 */
async function seed(home: string, agentModel: string, forms: WorldForm[]): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const { EVAL_ACCESS } = await import('../judge.ts');
  const mem = await memory();
  const access: AccessChoice = {
    sources: { calendar: true, files: true },
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, calendar: true },
    folders: [],
    liveReads: true,
    liveWrites: true,
    liveCalendar: true,
    agent: { ...EVAL_ACCESS.agent, model: agentModel },
    agentOwnSetup: false
  };
  await mem.setSetting('access', access);
  const messages = messagesIn(forms);
  for (const k of itemsIn(forms)) {
    const timed = k.due?.time ? instant(k.due.day, k.due.time) : null;
    // The messages it was found in, as the watcher links them: its evidence and its thread.
    const evidence = messages.filter((m) => m.evidenceOf === k.id);
    await mem.db.query(
      `insert into keepers (id, kind, title, detail, who, due, due_day, committed,
         confidence, title_by, waiting_on, status, found, added, evidence, conversation)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', $9, $10, 'open', $11, $11, $12::jsonb, $13)`,
      [
        k.id,
        k.kind,
        k.title,
        k.detail,
        k.who,
        timed,
        k.due && !k.due.time ? k.due.day : null,
        k.committed,
        k.titleBy,
        k.waitingOn ?? null,
        new Date(Date.now() - 2 * 86_400_000).toISOString(),
        JSON.stringify(evidence.map((m) => m.id)),
        evidence.at(-1)?.conversation ?? null
      ]
    );
  }
  await seedMessages(messages);
  if (studiedIn(forms)) await seedWriting(messages);
  for (const r of rulesIn(forms))
    await mem.saveGuardrail({
      id: r.id,
      kind: 'never_say',
      phrase: r.phrase,
      builtin: false,
      enabled: true,
      groups: groupsOf(r.audience, r.people),
      ...(r.people ? { people: r.people } : {}),
      ...(r.standIn ? { standIn: r.standIn } : {})
    });
  // Who sees each calendar, as she told Uuli when it asked.
  const { setSeen } = await import('../../life/picks.ts');
  for (const [title, groups] of Object.entries(seenIn(forms))) await setSeen(title, [...groups]);
  const { keepTold } = await import('../../you-told.ts');
  for (const line of toldIn(forms))
    await keepTold(line, 'told', {}, new Date(Date.now() - 3 * 86_400_000));
  const { writeRelations } = await import('../../truth/relation.ts');
  await writeRelations(
    RELATIONS.map((r) => ({ who: r.name, relation: r.relation, from: 'people-page' as const })),
    new Date(Date.now() - 5 * 86_400_000)
  );
  // Uuli's beliefs, kept as the reveal and the Mirror keep a finding: one claim under its handle.
  const { apply } = await import('../../truth/apply.ts');
  const { personId } = await import('../../processors/people.ts');
  const { nameKey } = await import('../../life/match-names.ts');
  const at = new Date(Date.now() - 4 * 86_400_000).toISOString();
  for (const b of BELIEFS)
    await apply(
      b.source.slice('uuli.'.length),
      [
        {
          op: 'add',
          claim: {
            subject: 'self',
            about: [personId(nameKey(b.about))],
            text: b.text,
            source: b.source,
            origin: 'messages',
            force: 'states',
            bound: 'sure',
            confidence: 'medium',
            receipts: [{ source: 'messages', detail: 'workshop messages' }],
            saidAt: at,
            validFrom: at,
            handle: `finding:${b.id}`
          }
        }
      ],
      { now: new Date(at) }
    );
  // The calendar, read from the home's own database into what Uuli holds.
  const { readCalendarAgain } = await import('../../live/calendar.ts');
  const { calendarStore } = await import('../../live/calendar-store.ts');
  await readCalendarAgain(calendarStore());
  void home;
}

/**
 * A sorted case (`Part.line`): the message arrives in her conversation with `line.with`, after the
 * lines new with it, and her AI sorts them as the watcher does with "Let my AI sort what Uuli
 * flags" on (`sortLines`), the lines already read given as context. No chat turn. Gives why it
 * could not run, or nothing.
 */
async function sortCase(c: SayCase, line: SortedLine, message: string): Promise<string | null> {
  const { memory } = await import('@uuli/memory');
  const { sortLines } = await import('../../processors/commitments.ts');
  const { saveState, watchState } = await import('../../watch/state.ts');
  const mem = await memory();
  await saveState({ ...(await watchState()), on: true, aiSort: true, aiSortChosen: true });
  const agent = (await mem.getSetting<AccessChoice>('access'))?.agent;
  if (!agent) return 'no AI is set to sort with';
  // The conversation key the world gives each person (`chat-hal-brennan`).
  const conversation = `chat-${line.with.toLowerCase().split(' ').join('-')}`;
  const now = Date.now();
  const msg = (l: ThreadLine, n: number, minsAgo: number): Msg => ({
    app: 'Messages',
    id: `say:${c.id}:${n}`,
    at: new Date(now - minsAgo * 60_000).toISOString(),
    fromMe: l.fromMe,
    conversation,
    conversationName: line.with,
    group: false,
    ...(l.fromMe ? {} : { sender: line.with }),
    text: l.text
  });
  // Read hours ago; the new lines minutes apart, the message last.
  const before = (line.before ?? []).map((l, i, all) => msg(l, i, 180 + (all.length - i) * 10));
  const fresh = [...(line.alsoNew ?? []), { fromMe: line.fromMe, text: message }].map((l, i, all) =>
    msg(l, before.length + i, (all.length - i) * 3)
  );
  await sortLines(fresh, { agent, context: [...before, ...fresh], now: new Date(now) });
  return null;
}

/** Serves Uuli's local tool endpoint on `port`, as the app's own server does. */
async function serveLocal(port: number): Promise<() => Promise<void>> {
  const { handleLocalMcp } = await import('../../live/server.ts');
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        try {
          if (!req.url?.startsWith('/mcp/local')) {
            res.writeHead(404).end();
            return;
          }
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers))
            if (typeof v === 'string') headers.set(k, v);
          const body = Buffer.concat(chunks);
          const r = await handleLocalMcp(
            new Request(`http://127.0.0.1:${port}${req.url}`, {
              method: req.method,
              headers,
              ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body })
            })
          );
          res.writeHead(r.status, Object.fromEntries(r.headers));
          res.end(Buffer.from(await r.arrayBuffer()));
        } catch (e) {
          console.error('say: the local tool endpoint failed', e);
          if (!res.headersSent) res.writeHead(500);
          res.end();
        }
      })();
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => ok());
  });
  return () => new Promise((ok) => server.close(() => ok()));
}

/** The JSON lines of one debug file, or none. */
function debugLines(dir: string, file: string): Record<string, unknown>[] {
  try {
    return readFileSync(join(dir, file), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/** What the CLI said each call cost, from the debug folder's exchange files. */
function costIn(dir: string): number {
  let sum = 0;
  try {
    for (const f of readdirSync(dir).filter((f) => f.endsWith('-exchange.json'))) {
      const x = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { costUsd?: number | null };
      sum += x.costUsd ?? 0;
    }
  } catch {
    // No folder: no calls.
  }
  return sum;
}

/**
 * When a part asks that the answer be in her language: the judge AI's word on whether it is, in
 * one call through the eval's judge (`judgeAnswer`), recorded in the ledger as every judge call
 * is. Nothing when no part asks or the answer has no words.
 */
async function judgedLanguage(c: SayCase, s: SayState): Promise<Pick<After, 'language'>> {
  const language = languageAsked(c);
  if (!language || s.failed || !s.reply?.trim()) return {};
  const { judgeAnswer } = await import('../judge.ts');
  const { todayDate } = await import('../../today.ts');
  const verdicts = await judgeAnswer({
    today: todayDate(new Date()),
    question: c.message ?? '',
    answer: s.reply,
    statements: [{ text: `The answer is written in ${language}.`, kind: 'fact' }]
  }).catch(() => null);
  return { language: verdicts ? { language, made: verdicts[0] === 'made' } : null };
}

/** Runs the case in `dir` (its `case.json`) and writes `result.json`. */
export async function runChild(dir: string, port: number, agentModel: string): Promise<void> {
  const started = performance.now();
  const c = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as SayCase;
  const home = process.env.UULI_SCAN_HOME!;
  const debug = process.env.UULI_AI_DEBUG_DIR!;
  // The model the app reads meaning with when nothing is saved, before anything is embedded.
  const { APP_EMBEDDER } = await import('../../embedder.ts');
  (await import('@uuli/models')).setEmbedder(APP_EMBEDDER);
  writeHome(home, formsOf(c));
  await seed(home, agentModel, formsOf(c));

  let sends = 0;
  const { useSender } = await import('../../ready/index.ts');
  useSender(async () => {
    sends++;
    return 'failed';
  });
  const stop = await serveLocal(port);
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  const { readState } = await import('./state.ts');
  const { createChat, say } = await import('../../chats.ts');
  const chat = await createChat({});
  if (c.prior) {
    const p: Prior = PRIORS[c.prior];
    // A belief she marked not right in that exchange, as "Not right" marks it.
    if (p.rejects) {
      const { claimByHandle, notRight } = await import('../../truth/bind.ts');
      const held = await claimByHandle(`finding:${p.rejects}`);
      if (!held) throw new Error(`No belief ${p.rejects} to mark not right`);
      await notRight(held.id, { now: new Date(Date.now() - 2 * 60_000) });
    }
    const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, created_at, trail) values
         ($1, $3, 'you', $4, $6, null), ($2, $3, 'uuli', $5, $7, $8::jsonb)`,
      [
        `${c.id}-p1`,
        `${c.id}-p2`,
        chat.id,
        p.you,
        p.uuli,
        at(3),
        at(2),
        p.trail ? JSON.stringify(p.trail) : null
      ]
    );
  }
  const before = await readState(home, new Date(), sends, chat.id);
  let reply: string | null = null;
  let asides: string[] = [];
  let error: string | undefined;
  const line = lineOf(c);
  try {
    const said = line
      ? null
      : await Promise.race([
          say(chat.id, c.message ?? ''),
          new Promise<null>((r) => setTimeout(() => r(null), CASE_MS))
        ]);
    if (line)
      error =
        (await Promise.race([
          sortCase(c, line, c.message ?? ''),
          new Promise<string>((r) => setTimeout(() => r('no sort in time'), CASE_MS))
        ])) ?? undefined;
    else if (!said) error = 'no answer in time';
    else {
      reply = said.reply.text;
      const trail = (said.reply as { trail?: { asides?: { text: string }[] } | string | null })
        .trail;
      const t =
        typeof trail === 'string' ? (JSON.parse(trail) as { asides?: { text: string }[] }) : trail;
      asides = (t?.asides ?? []).map((a) => a.text);
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // The checks after an answer may still be writing: a moment for them to land.
  await new Promise((r) => setTimeout(r, 1_500));
  const tools = debugLines(debug, 'tools.jsonl');
  const state = await readState(home, new Date(), sends, chat.id);
  // Each draft card's reader, as the app resolves the card's heading for its check (`ask.ts`).
  const { openReaders } = await import('../../gate/reader.ts');
  const readers = await openReaders();
  const after: After = {
    ...state,
    drafts: state.drafts.map((d) => {
      const r = readers(d.who);
      return { ...d, to: r.to === 'someone' ? (r.id ?? r.who ?? null) : null };
    }),
    // Every tool call of the turn, with what the AI passed: a read is scored by its arguments.
    calls: tools.map((t) => ({
      tool: String(t.tool),
      args: (t.args ?? {}) as Record<string, unknown>
    })),
    // The judge AI's word on the answer's language, when a part asks for hers: one call.
    ...(await judgedLanguage(c, state)),
    // The changes that wait on a card for her yes, with what each would set.
    waiting: tools
      .filter((t) => t.outcome === 'waiting')
      .map((t) => ({
        tool: String(t.tool),
        args: (t.args ?? {}) as Record<string, unknown>,
        ...(t.verdict && typeof t.verdict === 'object' && 'reason' in t.verdict
          ? { reason: String(t.verdict.reason) }
          : {})
      }))
  };
  const calls = (
    await mem.db.query<{ n: number }>(
      `select count(*)::int as n from egress where purpose not like 'live:%' and to_ai <> 'mcp'`
    )
  ).rows[0].n;
  const result: ChildResult = {
    id: c.id,
    before,
    after,
    waited: tools.filter((t) => t.outcome === 'waiting').length,
    calls,
    costUsd: costIn(debug),
    ms: Math.round(performance.now() - started),
    reply,
    asides,
    tools,
    ...(error ? { error } : {})
  };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
  await stop();
  await mem.close();
}
