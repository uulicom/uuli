// The Windows voice: the desktop voices System.Speech knows, and speech made
// into a WAV file with one of them. Nothing is played (hard rule 4).
import type { SystemVoice } from './speech.ts';
import { powershell } from '../powershell.ts';

const VOICES = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  foreach ($v in $s.GetInstalledVoices()) {
    if ($v.Enabled) { [Console]::Out.WriteLine($v.VoiceInfo.Name + "\`t" + $v.VoiceInfo.Culture.Name) }
  }
} finally { $s.Dispose() }
`;

// 16-bit mono at 24 kHz, as the Mac's file is.
const SPEAK = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $s.SelectVoice($in.voice)
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $s.SetOutputToWaveFile($in.wavFile, $format)
  $s.Speak([IO.File]::ReadAllText($in.textFile, [Text.Encoding]::UTF8))
} finally { $s.Dispose() }
`;

/** The voices in the user's language family, by name, as the Mac's list is. */
export async function systemVoices(): Promise<SystemVoice[]> {
  const r = await powershell(VOICES, { timeoutMs: 20_000 });
  const lang = (Intl.DateTimeFormat().resolvedOptions().locale || 'en-US').slice(0, 2);
  const out: SystemVoice[] = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    const [name, culture] = line.split('\t');
    if (!name?.trim() || !culture?.startsWith(lang)) continue;
    // The same "en_US" form the Mac's list gives; Windows has no premium or enhanced voices.
    out.push({ name: name.trim(), lang: culture.trim().replace('-', '_'), quality: 'standard' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function speakToFile(speech: {
  voice: string;
  textFile: string;
  wavFile: string;
}): Promise<boolean> {
  return (await powershell(SPEAK, { input: speech, timeoutMs: 20_000 })).ok;
}
