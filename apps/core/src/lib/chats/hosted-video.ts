// Both the card and the server derive the destination from the saved message.
// Do not fetch anything to discover which links might be videos.
const videoFile = /\.(mp4|m4v|mov|webm)$/i;
const videoLabel = /\b(video|mp4|m4v|mov|webm)\b/i;
const webLink = /\[([^\]\n]{1,256})\]\((https:\/\/[^\s<>)]+)\)|(?:^|[\s(<])(https:\/\/[^\s<>]+)/gi;

function webAddress(raw: string) {
  if (raw.length > 8192 || !/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw)) return;
  const url = URL.parse(raw);
  if (
    !url ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname.length > 253 ||
    !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname) ||
    url.hostname
      .split('.')
      .some(
        (label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-')
      ) ||
    /\.(localhost|local|internal|lan|home|arpa)$/.test(url.hostname)
  )
    return;
  return url;
}

// A media viewer may carry a complete signed file address in its fragment.
// Treat it like a direct link and always show the actual destination.
function videoAddress(raw: string, label?: string) {
  let url = webAddress(raw);
  if (!url) return;
  if (url.pathname.endsWith('/media') && url.hash) {
    const payload = url.hash.slice(1);
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(payload)) return;
    try {
      url = webAddress(atob(payload.replaceAll('-', '+').replaceAll('_', '/')));
      if (!url || url.hash || !videoFile.test(url.pathname)) return;
    } catch {
      return;
    }
  }
  if (
    !videoFile.test(url.pathname) &&
    !(label && videoLabel.test(label) && !/\.[a-z0-9]+$/i.test(url.pathname))
  )
    return;
  url.hash = '';
  return url;
}

export function hostedVideos(text: string) {
  const found = new Map<string, { source: string; address: string }>();
  // Leave examples in code blocks and inline code alone.
  const prose = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\n\x60]*\x60/g, ' ');
  for (const [, label, link, bare] of prose.matchAll(webLink)) {
    const url = videoAddress(link ?? bare.replace(/[.,;:!?)\]]+$/, ''), label);
    if (!url) continue;
    found.set(url.href, { source: url.hostname, address: url.href });
    if (found.size === 4) break;
  }
  return [...found.values()];
}

export const playableVideoTypes = ['video/mp4', 'video/quicktime', 'video/webm'];

export type VideoSpace = {
  available: number;
  total: number | null;
  missing: number;
};
export type VideoUpdate =
  | { kind: 'progress'; received: number; total: number | null }
  | { kind: 'space'; space: VideoSpace }
  | { kind: 'ready'; ticket: string; type: string; size: number }
  | { kind: 'failed' };

export function videoBytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unit = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(n, 1)) / 3));
  return Number((n / 1000 ** unit).toFixed(2)) + ' ' + units[unit];
}
