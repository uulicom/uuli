// Local Dev smoke check. Never starts an app, asks for audio or needs an account.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import { choices, decisionDir, question, voiceTokenizer } from '../src/decima.ts';
import { decideLaunch, decisionPressure, prepareDecision } from '../src/decision.ts';
import { launchRequest, launchDecision } from '../../../apps/core/src/lib/screen/launch.ts';

const source = process.argv[2] || join(decisionDir, '../source');
const input = (file) => JSON.parse(readFileSync(join(source, file), 'utf8'));
const original = new Tokenizer(input('tokenizer.json'), input('tokenizer_config.json'));
const compact = voiceTokenizer(decisionDir);
const compare = (line) => assert.deepEqual(compact(line), original.encode(line).ids, line);
for (const c of choices) compare(question + ' ' + c);

const commands = [
  'Open',
  'Please open',
  'Launch',
  'Open up',
  'Bring up',
  'Switch to',
  'Take me to',
  'Go to',
  'Activate',
  'Can you pull up',
  'Could you start',
  'Hey Uuli, please open',
  'Uuli, launch',
  'I want you to open'
];
const names = [
  'Slack',
  'Spotify',
  'VS Code',
  'Safari',
  'Mail',
  'Microsoft Edge',
  'Messages',
  'Visual Studio Code',
  'Calendar',
  'Notes',
  'Finder',
  'Photos',
  'Terminal',
  'Settings',
  'Google Chrome',
  'System Settings',
  'Music',
  'FaceTime',
  '1Password',
  'Notion',
  'WhatsApp',
  'Zoom',
  'Xcode',
  'Calculator',
  'Preview',
  'Claude',
  'ChatGPT',
  'Arc',
  'Warp',
  'Apple TV',
  'Reminders',
  'Brave Browser',
  'Café',
  'TextEdit',
  'Maps',
  'Contacts',
  'Pages',
  'Numbers',
  'Keynote',
  'Excel',
  'Word',
  'Discord'
];
const intents = new Set();
for (const name of names) {
  for (const verb of commands) {
    const line = verb + ' ' + name;
    compare(question + '\n' + line);
    const request = launchRequest(line);
    assert.equal(request?.name, name, line);
    intents.add(request.intent);
  }
  for (const verb of [
    'How do I open',
    'Don’t open',
    'Never launch',
    'What happens if I open',
    'I just closed',
    'Do you know how to launch',
    'Tell me about',
    'What is',
    'If I open',
    'Please don’t switch to',
    'Do not open',
    'Can you explain how to open'
  ]) {
    const line = verb + ' ' + name;
    compare(question + '\n' + line);
    assert.equal(launchRequest(line), null, line);
  }
  for (const tail of [
    ' and send a message',
    ' or Calendar',
    ' then open Mail',
    ' if it is closed',
    ' instead of Mail',
    ' in the morning',
    ' without starting music',
    ' but wait',
    ' unless it is already open',
    ' from this link',
    ' for a new message',
    '; open Safari'
  ]) {
    assert.equal(launchRequest('Open ' + name + tail), null, tail);
  }
}
try {
  assert.ok(prepareDecision());
  for (const intent of intents) {
    compare(question + '\n' + intent);
    const score = await decideLaunch(intent);
    assert.equal(launchDecision(score), 'open', intent + ' ' + score);
  }
  assert.equal(launchDecision(await decideLaunch('Do not open the app')), 'uncertain');
  decisionPressure(true);
  assert.equal(await decideLaunch('Open the app'), null);
  decisionPressure(false);
  assert.equal(launchDecision(await decideLaunch('Open the app')), 'open');
  console.log(
    'Passed local launch routing with',
    names.length,
    'names and',
    intents.size,
    'requests per name.'
  );
} finally {
  decisionPressure(true);
}
