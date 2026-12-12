// Windows desktop voices. Mac speech uses the bundled model.
import * as windows from './speech-windows.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

export interface SystemVoice {
  name: string;
  lang: string;
  quality: 'premium' | 'enhanced' | 'standard';
}

/** The system's voices in the user's language family, best first. */
export async function systemVoices(): Promise<SystemVoice[] | Unavailable> {
  const off = unavailable('system-voice');
  if (off) return off;
  return windows.systemVoices();
}

export async function speakToFile(speech: {
  voice: string;
  textFile: string;
  wavFile: string;
}): Promise<boolean | Unavailable> {
  const off = unavailable('system-voice');
  if (off) return off;
  return windows.speakToFile(speech);
}
