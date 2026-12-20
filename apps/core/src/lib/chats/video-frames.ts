import { SvelteMap } from 'svelte/reactivity';
import { insertFiles, type Attachment } from './attachments.ts';

export type Clip = { chat: string; source: string; url: string };
export const openClips = new SvelteMap<string, Clip>();

// Suggest the sole open clip only for a direct visual question. Other
// requests, including ambiguous choices, can select a clip in the composer.
export function asksForFrames(text: string) {
  const q = text.trim().toLowerCase();
  // Look for visual intent in the opening question. A later restriction on
  // new generation doesn't change it. Respect exclusions throughout.
  if (
    /\b(?:never|without|avoid|instead|another|other|next|new|link|url|filename|file name|file size|format|codec|duration|metadata|soundtrack|transcribe|upload|attach|send|share|ignore|exclude|skip|omit)\b/.test(
      q
    )
  )
    return false;
  if (
    /\b(?:don't|don’t|do not|no)\b(?!\s+(?:more\s+)?(?:generat(?:e|ion|ions)|regenerat(?:e|ion))\b)/.test(
      q
    )
  )
    return false;
  const question = q.split(/[!?]|\.(?!\d)/, 1)[0];
  const visual =
    /^(?:(?:can|could|would) you |please )?(?:what(?:'s|’s| is| happens| do you see| can you see| changes| happened| moves| does)|describe|analy[sz]e|inspect|watch|review|look at|reason about|tell me what)\b/;
  const reference =
    /\b(?:the|this|that|our|my|downloaded|generated)\s+(?:(?:short|downloaded|generated|last|open|newly|runway)\s+){0,3}(?:video|clip|footage|mp4)\b/;
  return (
    visual.test(question) &&
    reference.test(question) &&
    !/\b(?:generate|create|make|edit|save)\b/.test(question)
  );
}

export class FrameTimeError extends Error {}
const timeHint = 'Choose one time like 1:23 or a range like 1:20 to 1:25.';

type Focus =
  | { kind: 'clip' }
  | { kind: 'invalid' }
  | { kind: 'point'; start: number }
  | { kind: 'first' | 'last'; length: number }
  | { kind: 'range'; start: number; end: number };

function unitSeconds(value: string) {
  return /m/i.test(value) ? 60 : 1;
}

function seconds(value: string) {
  if (!value.includes(':')) return parseFloat(value) * unitSeconds(value);
  if (!/^\d{1,5}(?::[0-5]\d){1,2}(?:\.\d{1,3})?$/.test(value)) return NaN;
  return value.split(':').reduce((s, part) => s * 60 + Number(part), 0);
}

// Keep the number of images bounded. A bad timestamp must not widen a
// requested interval to the whole clip.
function focusOf(text: string): Focus {
  const stamps = text.matchAll(
    /\b(?:\d+(?::\d+)+(?:\.\d+)?|\d{1,6}(?:\.\d{1,3})?\s*(?:s|secs?|seconds?|mins?|minutes?))\b/gi
  );
  const first = stamps.next().value;
  if (!first) return { kind: 'clip' };
  const second = stamps.next().value;
  const start = seconds(first[0]);
  const before = text.slice(0, first.index);
  if (!Number.isFinite(start) || /(?:^|\s)[-−]$|\d\.$/.test(before)) return { kind: 'invalid' };
  if (!second) {
    if (/\bfirst\s+$/i.test(before)) return { kind: 'first', length: start };
    if (/\blast\s+$/i.test(before)) return { kind: 'last', length: start };
    if (!first[0].includes(':')) {
      const from =
        before.match(/\b(\d+(?:\.\d+)?)\s*(?:to|through|until|-|–)\s*$/i) ??
        before.match(/\bbetween\s+(\d+(?:\.\d+)?)\s+and\s+$/i);
      if (from) {
        const earlier = Number(from[1]) * unitSeconds(first[0]);
        return earlier < start
          ? { kind: 'range', start: earlier, end: start }
          : { kind: 'invalid' };
      }
      // "Describe the 30 second video" is an overview, not a seek.
      if (/^\s+(?:video|clip|footage)\b/i.test(text.slice(first.index + first[0].length)))
        return { kind: 'clip' };
    }
    return { kind: 'point', start };
  }
  const gap = text.slice(first.index + first[0].length, second.index).trim();
  const end = seconds(second[0]);
  if (
    stamps.next().value ||
    !Number.isFinite(end) ||
    end <= start ||
    !(
      /^(?:-|–|to|through|until)$/i.test(gap) ||
      (/\bbetween\s+$/i.test(before) && /^and$/i.test(gap))
    )
  )
    return { kind: 'invalid' };
  return { kind: 'range', start, end };
}

function clockTime(value: number) {
  const minutes = Math.floor(value / 60);
  const [s, decimals] = (value % 60).toFixed(3).split('.');
  return (
    minutes + ':' + s.padStart(2, '0') + (Number(decimals) ? '.' + decimals.replace(/0+$/, '') : '')
  );
}

export function frameLabel(text: string) {
  const focus = focusOf(text);
  switch (focus.kind) {
    case 'clip':
      return 'Include 6 video frames across the clip';
    case 'point':
      return 'Include 1 video frame at ' + clockTime(focus.start);
    case 'range':
      return (
        'Include 6 video frames from ' + clockTime(focus.start) + ' to ' + clockTime(focus.end)
      );
    case 'first':
    case 'last':
      return 'Include 6 video frames from the ' + focus.kind + ' ' + clockTime(focus.length);
    case 'invalid':
      return 'Include video frames · ' + timeHint;
  }
}

export function frameTimes(duration: number, text = '') {
  if (!Number.isFinite(duration) || duration <= 0) throw Error();
  const focus = focusOf(text);
  if (focus.kind === 'invalid') throw new FrameTimeError(timeHint);
  const start =
    'start' in focus ? focus.start : focus.kind === 'last' ? duration - focus.length : 0;
  const end = focus.kind === 'range' ? focus.end : focus.kind === 'first' ? focus.length : duration;
  if (start < 0 || start >= end || end > duration)
    throw new FrameTimeError(
      'Choose a time within this video (' + duration.toFixed(2) + ' seconds).'
    );
  if (focus.kind === 'point') return [start];
  // Keep the opening and closing shots even when a clip lasts hours.
  const inset = Math.min(0.25, (end - start) * 0.03);
  return Array.from({ length: 6 }, (_, i) => start + inset + ((end - start - 2 * inset) * i) / 5);
}

function ready(video: HTMLVideoElement, event: string, start: () => void) {
  return new Promise<void>((resolve, reject) => {
    const controller = new AbortController();
    const end = (ok: boolean) => {
      controller.abort();
      clearTimeout(timer);
      if (ok) resolve();
      else reject(Error());
    };
    const timer = setTimeout(() => end(false), 4000);
    video.addEventListener(event, () => end(true), { signal: controller.signal });
    video.addEventListener('error', () => end(false), { signal: controller.signal });
    try {
      start();
    } catch {
      end(false);
    }
  });
}

// Seek a second reader on the same local ticket. Never move the playhead,
// fetch the original address or expose either address to an attachment.
export async function includeFrames(clip: Clip, text: string, files: Attachment[]) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await ready(video, 'loadeddata', () => {
      video.src = clip.url;
    });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 768 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d')!;
    const samples: File[] = [];
    const stamps: string[] = [];
    for (const time of frameTimes(video.duration, text)) {
      if (openClips.get(clip.url) !== clip) throw Error();
      if (video.currentTime !== time)
        await ready(video, 'seeked', () => {
          video.currentTime = time;
        });
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png')
      );
      samples.push(new File([blob], 'frame.png', { type: 'image/png' }));
      stamps.push(video.currentTime.toFixed(2) + 's');
    }
    if (openClips.get(clip.url) !== clip) throw Error();
    const next = insertFiles(text, files, samples, text.length, text.length);
    const markers = next.files.slice(files.length).map((f, i) => stamps[i] + ' ' + f.marker);
    return {
      files: next.files,
      text:
        text +
        '\n\nVideo samples at approximate times (' +
        video.duration.toFixed(2) +
        's total, visuals only. These stills can miss brief events. Audio was not sampled. Do not infer sound or silence): ' +
        markers.join(', ')
    };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
