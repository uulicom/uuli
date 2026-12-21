// The user's own words (Your voice, 2026-11-20): only text they wrote, from a temp home.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findGit } from '../src/scanners/git.ts';
import {
  aiWrittenCommit,
  captionText,
  commitText,
  ownCommits,
  ownFiles,
  passages,
  readOwnFile,
  scrub,
  spokenPassages
} from '../src/writing/read.ts';
import { notMac, tempHome } from './helpers.ts';
import { anyWording, noiseText, rng } from '../../../apps/core/test/property/gen.ts';

let home: string;
let cleanup: () => void;
before(() => ({ home, cleanup } = tempHome()));
after(() => cleanup());

test('scrub takes out addresses, numbers and links but keeps the habit', () => {
  assert.equal(
    scrub('mail me at pat@example.com or call +1 (503) 555-0101, see https://x.test/a'),
    'mail me at [email] or call [number], see [link]'
  );
  assert.equal(scrub('order 12345678 shipped'), 'order [number] shipped');
  assert.equal(scrub('see you at 6'), 'see you at 6');
});

test('any paragraph, however short or whatever it says, is kept in a passage as written', () => {
  const r = rng(20261209);
  for (let i = 0; i < 300; i++) {
    const paras = Array.from({ length: r.int(1, 6) }, () =>
      r.chance(0.5) ? anyWording(r) : noiseText(r, r.int(1, 12))
    );
    const why = `case ${i}: ${JSON.stringify(paras)}`;
    const kept = passages(paras.join('\n\n')).join('\n\n');
    for (const p of paras) assert.ok(kept.includes(p), why);
    // Spoken words the same: nothing is too short to keep.
    const said = paras.join(' ');
    assert.equal(spokenPassages(said).join(' '), said, why);
  }
});

test('passages join short paragraphs, cut long ones and skip headings', () => {
  const para = 'This is a sentence about the work we did this week and why. ';
  const text = `# Title\n\n${para}\n\n${para}\n\n${para.repeat(20)}\n\n\`\`\`\ncode\n\`\`\``;
  const out = passages(text);
  assert.ok(out.length >= 2);
  assert.ok(out.every((p) => p.length <= 900));
  assert.ok(!out.some((p) => p.includes('# Title') || p.includes('```')));
});

test('captions become the spoken words, without numbers, times, tags or repeats', () => {
  const srt = `1\n00:00:01,000 --> 00:00:03,000\nRight. So this bike\n\n2\n00:00:03,000 --> 00:00:05,000\n<i>has seen better days.</i>\n\n3\n00:00:05,000 --> 00:00:06,000\nhas seen better days.\n`;
  assert.equal(captionText(srt), 'Right. So this bike has seen better days.');
  // A line is kept as it was said; a sound cue in brackets is the caption format's own.
  const vtt = `WEBVTT\n\nNOTE made by hand\n\n00:00.000 --> 00:02.000\n[engine starts] Proper rust on this one.\n`;
  assert.equal(captionText(vtt), 'Proper rust on this one.');
});

test('commits an AI wrote are not the user words, and trailers are taken off', () => {
  // Only git's own co-author trailer marks it; the message's words are never read for it.
  assert.ok(aiWrittenCommit('Fix it\n\nCo-Authored-By: Claude <noreply@anthropic.com>'));
  assert.ok(aiWrittenCommit('Fix it\n\nco-authored-by: Codex <codex@openai.com>'));
  assert.ok(!aiWrittenCommit('Fix it\n\n🤖 Generated with [Claude Code](https://claude.com)'));
  assert.ok(!aiWrittenCommit('Ask Claude to co-authored-by: review it'));
  assert.ok(!aiWrittenCommit('Fix it\n\nCo-authored-by: Sam <sam@example.com>'));
  assert.equal(
    commitText('Fix the order page\n\nNo keepalive on Safari.\n\nSigned-off-by: Pat <p@x.test>'),
    'Fix the order page\n\nNo keepalive on Safari.'
  );
});

test('own commits: only the configured author, no merges, no AI-written ones', async (t) => {
  const git = await findGit();
  if (!git) return t.skip('git is not installed');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_CONFIG_GLOBAL;
  delete env.XDG_CONFIG_HOME;
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Pat Lee\n\temail = pat@example.com\n');
  const repo = join(home, 'Code', 'site');
  mkdirSync(repo, { recursive: true });
  const sh = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync(git, args, { cwd: repo, env: { ...env, ...extra }, stdio: 'pipe' });
  sh(['init', '-q', '-b', 'main']);
  // Git's own upkeep off, so no git process still writes in the home once the setup is done.
  sh(['config', 'maintenance.auto', 'false']);
  sh(['config', 'gc.auto', '0']);
  const commit = (msg: string, who = 'Pat Lee', email = 'pat@example.com') => {
    writeFileSync(join(repo, 'f.txt'), msg);
    sh(['add', '-A']);
    sh(['commit', '-q', '-m', msg], {
      GIT_AUTHOR_NAME: who,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: who,
      GIT_COMMITTER_EMAIL: email
    });
  };
  commit('Fix the order page on Safari\n\nThe form posted with keepalive on.');
  commit('Someone else wrote this one', 'Sam Roe', 'sam@example.com');
  commit('Tidy the footer\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  const out = await ownCommits(home, [join(home, 'Code')], new Date(Date.now() - 86_400_000));
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'commits');
  assert.equal(out[0].origin, 'site');
  assert.equal(out[0].app, 'Git');
  assert.equal(out[0].conversation, repo);
  // The repo path is compared as text: on Windows its "\" would read as escapes in a pattern.
  assert.ok(out[0].nativeId.startsWith(`${repo}@`));
  assert.match(out[0].nativeId.slice(repo.length), /^@[0-9a-f]{40}$/);
  assert.match(out[0].text, /^Fix the order page on Safari\n\nThe form posted/);
});

test("own commits: a repo's own email counts, a namesake with another email does not", async (t) => {
  const git = await findGit();
  if (!git) return t.skip('git is not installed');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_CONFIG_GLOBAL;
  delete env.XDG_CONFIG_HOME;
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Pat Lee\n\temail = pat@example.com\n');
  const repo = join(home, 'Studio', 'kiln');
  mkdirSync(repo, { recursive: true });
  const sh = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync(git, args, { cwd: repo, env: { ...env, ...extra }, stdio: 'pipe' });
  sh(['init', '-q', '-b', 'main']);
  // Git's own upkeep off, so no git process still writes in the home once the setup is done.
  sh(['config', 'maintenance.auto', 'false']);
  sh(['config', 'gc.auto', '0']);
  sh(['config', 'user.email', 'pat@studio.example']);
  const commit = (msg: string, who: string, email: string) => {
    writeFileSync(join(repo, 'f.txt'), msg);
    sh(['add', '-A']);
    sh(['commit', '-q', '-m', msg], {
      GIT_AUTHOR_NAME: who,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: who,
      GIT_COMMITTER_EMAIL: email
    });
  };
  commit('Glaze the new batch of mugs', 'P. Lee', 'pat@studio.example');
  commit('A namesake wrote this one', 'Pat Lee', 'pat@other.example');
  const out = await ownCommits(home, [join(home, 'Studio')], new Date(Date.now() - 86_400_000));
  assert.deepEqual(
    out.map((c) => c.text),
    ['Glaze the new batch of mugs']
  );
});

test(
  'own files: documents and captions beside a video, never downloads, repos or CLAUDE.md',
  { skip: notMac('xattr') },
  async () => {
    const docs = join(home, 'Documents');
    const movies = join(home, 'Movies');
    mkdirSync(join(docs, 'Notes'), { recursive: true });
    mkdirSync(movies, { recursive: true });
    mkdirSync(join(home, 'Downloads'), { recursive: true });
    const prose =
      'I think the second draft is stronger. It says what the studio does in one breath, and it sounds like us.';
    writeFileSync(join(docs, 'Notes', 'studio voice.md'), `# Voice\n\n${prose}\n`);
    writeFileSync(join(docs, 'CLAUDE.md'), prose);
    writeFileSync(join(docs, '.env.local.md'), prose);
    writeFileSync(join(docs, 'passwords.md'), prose);
    mkdirSync(join(docs, 'Secrets'));
    writeFileSync(join(docs, 'Secrets', 'plan.md'), prose);
    writeFileSync(join(docs, 'Notes', 'passwordless design.md'), prose);
    writeFileSync(join(docs, 'saved.txt'), prose);
    execFileSync('/usr/bin/xattr', [
      '-w',
      'com.apple.metadata:kMDItemWhereFroms',
      'https://example.com',
      join(docs, 'saved.txt')
    ]);
    writeFileSync(join(home, 'Downloads', 'theirs.md'), prose);
    writeFileSync(join(movies, 'chopper.mp4'), Buffer.alloc(64, 1));
    writeFileSync(
      join(movies, 'chopper.srt'),
      `1\n00:00:01,000 --> 00:00:04,000\nRight. This Chopper has not moved since nineteen eighty one, and today it rides again.\n`
    );
    writeFileSync(join(movies, 'orphan.srt'), '1\n00:00:01,000 --> 00:00:02,000\nNo video here.\n');
    const files = await ownFiles([docs, movies, join(home, 'Downloads'), join(home, 'Code')]);
    const names = files.map((f) => f.path.slice(home.length + 1)).sort();
    assert.deepEqual(names, [
      'Documents/Notes/passwordless design.md',
      'Documents/Notes/studio voice.md',
      'Documents/Secrets/plan.md',
      'Documents/passwords.md',
      'Movies/chopper.srt'
    ]);
    const video = files.find((f) => f.kind === 'video')!;
    assert.equal(video.video, 'chopper.mp4');
    const said = await readOwnFile(video);
    assert.equal(said[0].source, 'videos');
    assert.match(said[0].text, /^Right\. This Chopper/);
    assert.equal(said[0].app, 'Video captions');
    assert.equal(said[0].nativeId, `${video.path}#0`);
    const doc = await readOwnFile(files.find((f) => f.path.endsWith('studio voice.md'))!);
    assert.equal(doc[0].source, 'documents');
    assert.equal(doc[0].text, prose);
  }
);

test('own commits past the cap keep a share of every week, not only the newest', async (t) => {
  const git = await findGit();
  if (!git) return t.skip('git is not installed');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_CONFIG_GLOBAL;
  delete env.XDG_CONFIG_HOME;
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Pat Lee\n\temail = pat@example.com\n');
  const repo = join(home, 'Weeks', 'loom');
  mkdirSync(repo, { recursive: true });
  const sh = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync(git, args, { cwd: repo, env: { ...env, ...extra }, stdio: 'pipe' });
  sh(['init', '-q', '-b', 'main']);
  sh(['config', 'maintenance.auto', 'false']);
  sh(['config', 'gc.auto', '0']);
  const day = 86_400_000;
  const commit = (msg: string, daysAgo: number) => {
    const date = new Date(Date.now() - daysAgo * day).toISOString();
    writeFileSync(join(repo, 'f.txt'), msg);
    sh(['add', '-A']);
    sh(['commit', '-q', '-m', msg], {
      GIT_AUTHOR_NAME: 'Pat Lee',
      GIT_AUTHOR_EMAIL: 'pat@example.com',
      GIT_COMMITTER_NAME: 'Pat Lee',
      GIT_COMMITTER_EMAIL: 'pat@example.com',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date
    });
  };
  commit('Warp the first long scarf', 20);
  for (let i = 0; i < 6; i++) commit(`Weave row ${i + 1} of the blanket`, 1);
  const out = await ownCommits(home, [join(home, 'Weeks')], new Date(Date.now() - 21 * day), 3);
  assert.equal(out.length, 3);
  // The burst this week cannot push out the one three weeks back.
  assert.ok(
    out.some((c) => c.text === 'Warp the first long scarf'),
    String(out.map((c) => c.text))
  );
});
