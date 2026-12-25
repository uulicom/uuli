import { desktopBoxAvailable } from '#lib/server/live/desktop-box.ts';
// What works on this computer: the platform's capability table, so the page can
// hide or explain each feature that does not work here yet.
import { json } from '@sveltejs/kit';
import {
  interactiveSignIn,
  windowsSample,
  worktreeDesktop,
  installedLinux,
  macDesktop,
  voiceControl
} from '#lib/server/homes.ts';
import { capabilities } from '@uuli/platform';

export function GET() {
  const linuxDesktop = installedLinux();
  return json({
    ...capabilities(),
    ...(windowsSample() ? { sample: true } : {}),
    macDesktop: macDesktop(),
    worktreeDesktop: worktreeDesktop(),
    projectCommands: desktopBoxAvailable(),
    linuxDesktop,
    ...(linuxDesktop && process.env.UULI_NO_AUDIO_OUTPUT === '1' ? { audioOutput: false } : {}),
    voiceControl: voiceControl(),
    interactiveSignIn: interactiveSignIn()
  });
}
