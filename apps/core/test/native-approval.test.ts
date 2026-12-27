import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandPrefix, nativeApproval } from '../src/lib/server/ai/native-approval.ts';

test('tool discovery, quoted searches and filtered output can be remembered exactly', () => {
  const scope = ['chat', 'project', 'profile', 'grant', 'command'];
  for (const command of [
    "which meadowctl lake npx 2>&1; ls node_modules/.bin 2>/dev/null | grep -iE 'meadowctl|^lake$'",
    'lake auth whoami 2>&1 | head -20',
    'lake cli search "list workers scripts in an account" 2>&1 | head -60',
    'lake workers --help 2>&1 | head -50',
    "git log --oneline | grep 'fix|update' | /usr/bin/head -5"
  ]) {
    const approval = nativeApproval(scope, command);
    assert.ok(approval, command);
    assert.equal(approval.choice.prefix, undefined);
    assert.equal(approval.allowed, false);
    approval.choice.selected = 'session';
    approval.remember();
    assert.equal(nativeApproval(scope, command)?.allowed, true);
    assert.equal(nativeApproval([...scope, 'different account'], command)?.allowed, false);
  }
});

test('changing quotes, arguments, spacing or redirection requires another approval', () => {
  const scope = ['exact'];
  const original = 'tool search "two words" 2>&1 | head -5';
  const approval = nativeApproval(scope, original)!;
  approval.choice.selected = 'session';
  approval.remember();
  for (const command of [
    "tool search 'two words' 2>&1 | head -5",
    'tool search "two  words" 2>&1 | head -5',
    'tool search "two words" 2>/dev/null | head -5',
    'tool search "two words" 2>&1 | head -6',
    'tool search "two words" 2>&1'
  ])
    assert.equal(nativeApproval(scope, command)?.allowed, false, command);
});

test('quoted and piped commands cannot inherit a prefix grant', () => {
  const scope = ['family'];
  const approval = nativeApproval(scope, 'git status')!;
  approval.choice.selected = 'prefix';
  approval.remember();
  assert.ok(nativeApproval(scope, 'git status -sb')?.allowed);
  for (const command of ['git status | head', 'git status 2>&1', 'git status "--short"']) {
    assert.equal(commandPrefix(command), undefined);
    const exact = nativeApproval(scope, command)!;
    assert.equal(exact.allowed, false);
    exact.choice.selected = 'prefix';
    exact.remember();
    assert.equal(nativeApproval(scope, command)?.allowed, false);
  }
});

test('dynamic, ambiguous and hidden syntax is never remembered', () => {
  for (const command of [
    'git status && pwd',
    'git status || pwd',
    'git status; npm test',
    'git status | sh',
    'git status |',
    'git status > result',
    'git status 2>/dev/null.other',
    'git status 2>&1 &',
    'git status | head "$count"',
    'tool "$(pwd)"',
    'tool `pwd`',
    'tool "unfinished',
    "tool 'unfinished",
    "bash -c 'run something'",
    "tool 'a\nb'",
    'tool "a\u202eb"',
    'tool "' + 'x'.repeat(4096) + '"'
  ])
    assert.equal(nativeApproval(['chat'], command), undefined, command);
});

test('a tip for a repeated Git inspection is exact, local to its scope, temporary and never a grant', () => {
  const scope = ['hints', 'session', 'checkout', 'profile', 'generation'];
  const command = 'git log --oneline';
  nativeApproval(scope, command)!.remember();
  const second = nativeApproval(scope, command)!;
  assert.equal(second.choice.suggestSession, undefined);
  second.remember();
  for (const other of [
    'git log -1',
    'git log',
    'git log --oneline | head',
    'git status',
    'git push',
    'cargo check'
  ]) {
    const first = nativeApproval(scope, other)!;
    assert.equal(first.choice.suggestSession, undefined);
    if (other === 'git push' || other === 'cargo check' || other.includes('|')) {
      first.remember();
      nativeApproval(scope, other)!.remember();
      assert.equal(nativeApproval(scope, other)!.choice.suggestSession, undefined);
    }
  }
  for (const i of scope.keys()) {
    const changed = scope.with(i, 'other');
    assert.equal(nativeApproval(changed, command)!.choice.suggestSession, undefined);
  }
  const third = nativeApproval(scope, command)!;
  assert.equal(third.choice.suggestSession, true);
  assert.equal(third.choice.selected, undefined);
  assert.equal(third.allowed, false);
  third.remember();
  const fourth = nativeApproval(scope, command)!;
  assert.equal(fourth.choice.suggestSession, undefined);
  assert.equal(fourth.allowed, false);
  fourth.choice.selected = 'session';
  fourth.remember();
  assert.equal(nativeApproval(scope, command)!.allowed, true);
  assert.equal(nativeApproval(scope, 'git log -1')!.allowed, false);
});
