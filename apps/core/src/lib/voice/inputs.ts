import type { Os } from '@uuli/platform';

// A WebView2 window exposes Tauri just as WebKit does, but only the Mac
// shell has the native microphone picker. Use the Windows default device.
let nativePicker = true;
export function setVoicePlatform(os: Os) {
  nativePicker = os === 'darwin';
}

type Microphone = { uid: string; name: string };
export type Inputs = {
  inputs: (Microphone & { system: boolean })[];
  selected: Microphone | null;
  // Linux asks on the first press. Recording needs a new press after the dialog.
  permission?: 'denied' | 'ready' | 'allowed';
};

type Bridge = { invoke(command: string, args: { uid?: string }): Promise<Inputs> };
export function voiceInputs(uid?: string) {
  if (!nativePicker) return;
  const bridge = (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
  return bridge?.invoke('voice_inputs', uid === undefined ? {} : { uid });
}

export function selectedInput({ inputs, selected }: Inputs) {
  return selected ? inputs.find((d) => d.uid === selected.uid) : inputs.find((d) => d.system);
}

export class MicrophoneError extends Error {}

// WebKit supplies per-origin IDs. Match a unique name from the current Mac list,
// then ask for that exact WebKit device. Never feed an unmatched stream to the speech model.
export async function microphoneStream(audio: MediaTrackConstraints, cancelled: () => boolean) {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia)
    throw new MicrophoneError('This computer cannot open a microphone in Uuli.');
  const request = voiceInputs();
  if (!request) return media.getUserMedia({ audio });
  const devices = await request.catch(() => {
    throw new MicrophoneError(
      'Uuli could not list microphones. Reopen the microphone picker to retry.'
    );
  });
  if (cancelled()) return null;
  if (devices.permission === 'denied')
    throw new MicrophoneError('Microphone access was not allowed.');
  if (devices.permission === 'ready')
    throw new MicrophoneError('Press the microphone again to record.');
  if (!devices.selected) return media.getUserMedia({ audio });
  const selected = selectedInput(devices);
  if (!selected)
    throw new MicrophoneError(
      'Your microphone disconnected. Reconnect it or choose another input.'
    );
  const unavailable = () =>
    new MicrophoneError(
      'Uuli could not identify that microphone. Choose another input or System Default.'
    );
  if (devices.inputs.filter((d) => d.name === selected.name).length !== 1) throw unavailable();
  const list = async () => (await media.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  let inputs = await list();
  if (cancelled()) return null;
  // On first use WebKit can hide all labels until permission is granted.
  // Release the permission stream before creating a recorder.
  if (!inputs.some((d) => d.label)) {
    const grant = await media.getUserMedia({ audio: true });
    try {
      if (cancelled()) return null;
      inputs = await list();
    } finally {
      grant.getTracks().forEach((track) => track.stop());
    }
  }
  if (cancelled()) return null;
  const matches = inputs.filter(
    (d) => d.deviceId && d.deviceId !== 'default' && d.label === selected.name
  );
  if (matches.length !== 1) throw unavailable();
  const id = matches[0].deviceId;
  const stream = await media
    .getUserMedia({ audio: { ...audio, deviceId: { exact: id } } })
    .catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      throw new MicrophoneError(
        'Could not open the selected microphone. Reconnect it or choose another input.'
      );
    });
  const track = stream.getAudioTracks()[0];
  const actual = track?.getSettings().deviceId;
  if (!track || (actual ? actual !== id : track.label !== selected.name)) {
    stream.getTracks().forEach((t) => t.stop());
    throw unavailable();
  }
  return stream;
}
