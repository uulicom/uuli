import type { Os } from '@uuli/platform';

// On Windows and Linux keep only the origin-scoped device ID in the local webview.
const inputKey = 'uuli.chat-microphone';
let voiceOS: Os = 'darwin';
export function setVoicePlatform(os: Os) {
  voiceOS = os;
}

type Microphone = { uid: string; name: string };
export type Inputs = {
  inputs: (Microphone & { system: boolean })[];
  selected: Microphone | null;
  needsAccess?: boolean;
  // Linux asks on the first press. Recording needs a new press after the dialog.
  permission?: 'denied' | 'ready' | 'allowed';
};

type Bridge = { invoke(command: string, args: { uid?: string }): Promise<Inputs> };
export function voiceInputs(uid?: string) {
  if (voiceOS !== 'darwin') return webInputs(uid);
  const bridge = (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
  return bridge?.invoke('voice_inputs', uid === undefined ? {} : { uid });
}

async function armLinuxInput() {
  const bridge = (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
  if (!bridge) return;
  const { permission } = await bridge.invoke('voice_inputs', {});
  if (permission === 'ready')
    throw new MicrophoneError('Press the button again to use the microphone.');
  if (permission !== 'allowed') throw new MicrophoneError('Microphone access was not allowed.');
}

function savedDevice() {
  return globalThis.localStorage?.getItem(inputKey) || '';
}

// Opening Settings never starts a microphone. Some webviews hide the device
// list until the user has granted permission and a track is active.
export async function webInputs(uid?: string, allow = false): Promise<Inputs> {
  const media = navigator.mediaDevices;
  if (allow && voiceOS === 'linux') await armLinuxInput();
  const grant = allow ? await media.getUserMedia({ audio: true }) : undefined;
  try {
    const list = (await media.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const inputs = list
      .filter((d) => d.deviceId && d.label && !['default', 'communications'].includes(d.deviceId))
      .map((d) => ({ uid: d.deviceId, name: d.label, system: false }));
    const id = uid ?? savedDevice();
    const chosen = inputs.find((d) => d.uid === id);
    if (uid !== undefined) {
      if (uid && !chosen) throw 'disconnected';
      if (uid) localStorage.setItem(inputKey, uid);
      else localStorage.removeItem(inputKey);
    }
    return {
      inputs,
      selected: chosen ?? (id ? { uid: id, name: 'Saved microphone' } : null),
      needsAccess: !inputs.length
    };
  } finally {
    grant?.getTracks().forEach((track) => track.stop());
  }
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
  if (voiceOS !== 'darwin') {
    if (voiceOS === 'linux') await armLinuxInput();
    if (cancelled()) return null;
    const id = savedDevice();
    if (!id) return media.getUserMedia({ audio });
    return exactStream(media, audio, id, cancelled);
  }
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
  return exactStream(media, audio, id, cancelled, selected.name);
}

async function exactStream(
  media: MediaDevices,
  audio: MediaTrackConstraints,
  id: string,
  cancelled: () => boolean,
  macName?: string
) {
  const stream = await media
    .getUserMedia({ audio: { ...audio, deviceId: { exact: id } } })
    .catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      throw new MicrophoneError(
        'Could not open the selected microphone. Reconnect it or choose another input.'
      );
    });
  if (cancelled()) {
    stream.getTracks().forEach((t) => t.stop());
    return null;
  }
  const track = stream.getAudioTracks()[0];
  const actual = track?.getSettings?.().deviceId;
  if (!track || (actual ? actual !== id : !macName || track.label !== macName)) {
    stream.getTracks().forEach((t) => t.stop());
    throw new MicrophoneError(
      'Could not identify that microphone. Choose another input or System Default.'
    );
  }
  return stream;
}
