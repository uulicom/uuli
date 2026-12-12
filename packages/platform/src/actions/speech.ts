// The system's own voice: the voices it has and speech made into a file. On the
// Mac that is `say`; on Windows its desktop voices (`./speech-windows.ts`); on
// Linux both answer unavailable and the app is silent unless the user gave it
// their own ElevenLabs key.
import { os } from '../os.ts';
import { runAction } from './run.ts';
import * as windows from './speech-windows.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

export interface SystemVoice {
  /** The name the system knows it by: "Ava (Premium)" for `say -v`, "Microsoft Zira Desktop". */
  name: string;
  lang: string;
  quality: 'premium' | 'enhanced' | 'standard';
}

/** The system's voices in the user's language family, best first. */
export async function systemVoices(): Promise<SystemVoice[] | Unavailable> {
  const off = unavailable('system-voice');
  if (off) return off;
  if (os === 'win32') return windows.systemVoices();
  const r = await runAction('/usr/bin/say', ['-v', '?'], { timeoutMs: 20_000 });
  const lang = (Intl.DateTimeFormat().resolvedOptions().locale || 'en-US').slice(0, 2);
  const out: SystemVoice[] = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})\s+#/.exec(line);
    if (!m || !m[2].startsWith(lang)) continue;
    const name = m[1].trim();
    out.push({
      name,
      lang: m[2],
      quality: /premium/i.test(name) ? 'premium' : /enhanced/i.test(name) ? 'enhanced' : 'standard'
    });
  }
  const rank = { premium: 0, enhanced: 1, standard: 2 };
  return out.sort((a, b) => rank[a.quality] - rank[b.quality] || a.name.localeCompare(b.name));
}

/** Speaks the words in `textFile` with `voice` into `wavFile` (16-bit, 24 kHz). True when made. */
export async function speakToFile(speech: {
  voice: string;
  textFile: string;
  wavFile: string;
}): Promise<boolean | Unavailable> {
  const off = unavailable('system-voice');
  if (off) return off;
  if (os === 'win32') return windows.speakToFile(speech);
  const r = await runAction(
    '/usr/bin/say',
    [
      '-v',
      speech.voice,
      '-f',
      speech.textFile,
      '-o',
      speech.wavFile,
      '--file-format=WAVE',
      '--data-format=LEI16@24000'
    ],
    { timeoutMs: 20_000 }
  );
  return r.ok;
}
