// Reads every AI session and the user's own AI notes on this Mac, as "Learn from my AI sessions"
// would, and prints counts, sizes and timings only: never a line, a name, a project or a path.
// Phase 1 of docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md: how much
// signal is there before anything is trained or kept. Run from the repo root:
//   node packages/funnel/scripts/sessions-dry.ts [days]
import { homedir } from 'node:os';
import { ownAiNotes, readPromptHistory, readSessions, type SessionMoment } from '../src/index.ts';

const days = Number(process.argv[2] ?? 0);
const since = days > 0 ? Date.now() - days * 86_400_000 : 0;
const t0 = performance.now();
const { sessions, totals } = await readSessions(homedir(), { since });
const readMs = performance.now() - t0;
const th = performance.now();
const history = await readPromptHistory(homedir(), {
  since,
  skip: new Set(sessions.map((s) => s.id))
});
const historyMs = performance.now() - th;
const t1 = performance.now();
const { notes, stats: noteStats } = await ownAiNotes(homedir());
const notesMs = performance.now() - t1;

const moments = sessions.flatMap((s) => s.moments);
const by = (k: SessionMoment['kind']) => moments.filter((m) => m.kind === k);
const said = by('said') as Extract<SessionMoment, { kind: 'said' }>[];
const lens = said.map((m) => m.text.length).sort((a, b) => a - b);
const pct = (q: number) => lens[Math.min(lens.length - 1, Math.floor(q * lens.length))] ?? 0;
const chars = lens.reduce((a, b) => a + b, 0);
const withBefore = said.filter((m) => m.before).length;
const chose = by('chose') as Extract<SessionMoment, { kind: 'chose' }>[];
const recommended = chose.filter((m) => m.recommended);
const tookIt = recommended.filter((m) => m.picked.includes(m.recommended!)).length;
const projects = new Set(sessions.map((s) => `${s.cli}:${s.project}`)).size;
const withMoments = sessions.filter((s) => s.moments.length);
const perSession = withMoments.map((s) => s.moments.length).sort((a, b) => a - b);
const months = new Map<string, number>();
for (const m of said)
  if (m.at) months.set(m.at.slice(0, 7), (months.get(m.at.slice(0, 7)) ?? 0) + 1);
const n = (x: number) => x.toLocaleString('en-US');

console.log(
  `Sessions (${days > 0 ? `last ${days} days` : 'all'}), read in ${(readMs / 1000).toFixed(1)} s`
);
console.log(
  `  files ${n(totals.files)}: read ${n(sessions.length)}, started by a program ${n(totals.automated)}, steered in the Claude app ${n(totals.steered)}, unreadable ${n(totals.unreadable)}`
);
console.log(
  `  Claude Code ${n(sessions.filter((s) => s.cli === 'claude').length)}, Codex ${n(sessions.filter((s) => s.cli === 'codex').length)}; projects ${n(projects)}`
);
console.log(
  `  with at least one moment ${n(withMoments.length)}; moments per session: median ${perSession[Math.floor(perSession.length / 2)] ?? 0}, 90th ${perSession[Math.floor(perSession.length * 0.9)] ?? 0}`
);
console.log('Moments');
console.log(
  `  typed lines ${n(said.length)} (${n(chars)} characters; length median ${pct(0.5)}, 90th ${pct(0.9)}, cut at 1,000: ${n(lens.filter((l) => l >= 990).length)})`
);
console.log(
  `  with the AI's prose before them ${n(withBefore)} (${said.length ? Math.round((100 * withBefore) / said.length) : 0}%)`
);
console.log(
  `  choices in a question ${n(chose.length)} (the AI recommended one in ${n(recommended.length)}; took it ${n(tookIt)}), with a note ${n(chose.filter((m) => m.note).length)}`
);
console.log(
  `  sent back ${n(by('declined').length)} (with words ${n(by('declined').filter((m) => m.kind === 'declined' && m.text).length)}), stopped ${n(by('stopped').length)}`
);
console.log('Left out');
console.log(
  `  injected ${n(totals.injected)}, pasted ${n(totals.pasted)}, secret-looking ${n(totals.secret)}, lines that did not parse ${n(totals.unparsed)}`
);
console.log('Typed lines by month');
for (const [k, v] of [...months].sort()) console.log(`  ${k} ${n(v)}`);
console.log(`Your own AI notes, read in ${notesMs.toFixed(0)} ms`);
console.log(
  `  files ${noteStats.files} (instructions ${notes.filter((x) => x.kind === 'instructions').length}, memory ${notes.filter((x) => x.kind === 'memory').length}), passages ${n(noteStats.passages)}, secret-looking ${noteStats.secret}, too big ${noteStats.tooBig}`
);
const hs = history.stats;
const hLines = history.threads.flatMap((t) => t.lines);
const hMonths = new Map<string, number>();
for (const l of hLines) hMonths.set(l.at.slice(0, 7), (hMonths.get(l.at.slice(0, 7)) ?? 0) + 1);
const perThread = history.threads.map((t) => t.lines.length).sort((a, b) => a - b);
console.log(`Prompt history, sessions no longer on disk, read in ${historyMs.toFixed(0)} ms`);
console.log(
  `  files ${hs.files}; lines kept ${n(hs.typed)} in ${n(history.threads.length)} sessions across ${n(new Set(history.threads.map((t) => t.project)).size)} projects`
);
console.log(
  `  lines per session: median ${perThread[Math.floor(perThread.length / 2)] ?? 0}, 90th ${perThread[Math.floor(perThread.length * 0.9)] ?? 0}; follow-ups (not the first line) ${n(hLines.length - history.threads.length)}`
);
console.log(
  `  left out: read whole as a session ${n(hs.inSessions)}, commands ${n(hs.commands)}, only a paste ${n(hs.pasted)}, secret-looking ${n(hs.secret)}, did not parse ${hs.unparsed}`
);
for (const [k, v] of [...hMonths].sort()) console.log(`  ${k} ${n(v)}`);
