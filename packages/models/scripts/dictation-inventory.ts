// An offline inventory for checking or mirroring the app’s pinned dictation files.
import { readFileSync } from 'node:fs';
import { dictationFiles } from '../src/dictation-files.ts';

const text = (path: string) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const licenses = {
  apache: text('LICENSE'),
  attribution: text('licenses/CC-BY-4.0.txt'),
  whisper: text('licenses/MIT-whisper.txt')
};

console.log(JSON.stringify({ models: dictationFiles, licenses }, null, 2));
