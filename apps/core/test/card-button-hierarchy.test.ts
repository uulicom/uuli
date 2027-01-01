import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from 'svelte/compiler';
function card(name: string) {
  const filename = 'src/lib/' + (name.includes('/') ? name : 'chats/' + name) + '.svelte';
  const text = readFileSync(filename, 'utf8');
  compile(text, { filename, generate: 'client' });
  return text;
}
for (const [name, first, last] of [
  ['permits/HandoffCard', 'reply(true)', 'reply(false)'],
  ['LiveReadsAsk', 'answer(true)', 'answer(false)'],
  ['LiveWritesAsk', 'answer(true)', 'answer(false)'],
  ['CommandApproval', 'commandsFine: true', 'skipCommands: true'],
  ['WorkStart', 'start(true)', 'onclick={cancel}'],
  ['WorkSession', '...allow, continue: true', 'dismissGrant: grant.answerId'],
  ['ChatInvitation', 'onclick={() => approve', 'onclick={decline}'],
  ['permits/PermitCard', 'Apply change', 'Keep plan'],
  ['permits/CliSetup', 'save(false, true)', 'onclick={cancel}'],
  ['settings/CredentialForm', 'onclick={submit}', 'onclick={cancel}'],
  ['RuleMade', 'r.effect?.people', "'Save rule'"]
])
  test(name + ' shows the main action or rule effect first', () => {
    const source = card(name).split('</script>').at(-1)!;
    assert.ok(source.includes(first) && source.indexOf(first) < source.indexOf(last), name);
  });
for (const [name, label] of [
  ['PermissionCard', 'Allow only'],
  ['ReadAskCard', 'Allow only'],
  ['WorkSession', 'Allow only'],
  ['InstallCard', 'Install only'],
  ['WorkStart', 'Start only'],
  ['ChangeCard', 'Allow folder access']
])
  test(name + ' styles the alternate grant as secondary', () => {
    const buttons = card(name).match(/<Button\b[\s\S]*?<\/Button>/g) ?? [];
    const button = buttons.find((markup) => markup.includes(label));
    assert.ok(button, `Missing ${label} button in ${name}`);
    assert.match(button, /variant=[^\n]*secondary/);
  });
