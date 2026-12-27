import { inlineVersions } from '../inline-creations.ts';
import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { PhoneMedia } from '@uuli/remote-protocol';
import type { GeneratedImage } from '../../chats/progress.ts';
import type { ChatMessage } from '../chats.ts';
import { readChatImage } from '../chat-media.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { getSet, mediaView, setsOf, type ChangeSet, type Item } from '../live/changes.ts';
import { hashOf, KEEP_DAYS } from '../live/journal.ts';
import { mediaOf } from '../live/media.ts';
import { ANY_MAX_BYTES } from '../live/write-scope.ts';
import { assertActive } from './ledger.ts';

const CHUNK = 72 * 1024;
const types = new Map(
  Object.entries({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    htm: 'text/html',
    html: 'text/html',
    pdf: 'application/pdf',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    wav: 'audio/wav'
  })
);

type Line = { images: GeneratedImage[] | null; source: string | null };
type Attachment = { chat: string; line: string; mime: string } & (
  | { kind: 'change'; set: string; item: string; revision: string }
  | { kind: 'image'; image: string }
  | { kind: 'inline'; index: number; revision: string }
);
type Preview = { bytes: Buffer; pages?: number };

// Only handles issued from a visible answer are accepted. No file paths travel in either direction.
const attachments = new Map<string, Attachment>();
function describe(ref: Attachment, name: string): PhoneMedia {
  const id = createHash('sha256').update(JSON.stringify(ref)).digest('base64url');
  attachments.delete(id);
  attachments.set(id, ref);
  if (attachments.size > 4096) attachments.delete(attachments.keys().next().value!);
  return { id, name, mime: ref.mime };
}

async function visible(chat: string) {
  await assertActive(() => true);
  const { db } = await memory();
  const { rows } = await db.query<{ id: string; title_private: boolean | null }>(
    'select id,title_private from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!rows.length || (await markedPrivate(rows, db)).has(chat)) throw Error();
}

function current(set: ChangeSet, item: Item) {
  if (!(Date.parse(set.at) >= Date.now() - KEEP_DAYS * 86_400_000)) return;
  const view = mediaView(item);
  if (!view) return;
  const name = item.path
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/[\p{Cc}\p{Cf}]/gu, '')
    .slice(-128);
  const mime = name && types.get(name.split('.').at(-1)!.toLowerCase());
  if (name && mime) return { name, mime, revision: view.revision };
}

// Identify complete, standalone fenced pages and drawings without highlighting code or creating
// DOM on the server. The page gets only a handle until its owner asks to view the file.
function inlineSources(text: string) {
  const parts: { text: string; ext: 'svg' | 'html' }[] = [];
  if (text.length > 2_100_000 || !/<(?:svg|html)\b/i.test(text)) return parts;
  let opening: { fence: string; lang: string; start: number } | undefined;
  for (const match of text.matchAll(/^[ \t]*(```|~~~)[ \t]*([^\r\n]*)/gm)) {
    if (!opening) {
      opening = {
        fence: match[1],
        lang: match[2].trim().toLowerCase(),
        start: match.index + match[0].length
      };
      continue;
    }
    if (opening.fence !== match[1]) continue;
    const { lang, start } = opening;
    opening = undefined;
    if (match[2].trim()) continue;
    const source = text.slice(start, match.index).replace(/^\r?\n|\r?\n$/g, '');
    if (
      /^(svg|xml|image\/svg\+xml|html|)$/.test(lang) &&
      source.length <= 1_000_000 &&
      /^\s*(?:<\?xml[^>]*>\s*)?<svg\b[\s\S]*<\/svg>\s*$/i.test(source)
    )
      parts.push({ text: source, ext: 'svg' });
    else if (
      /^(html|htm|text\/html|)$/.test(lang) &&
      source.length <= 2 * 1024 * 1024 &&
      /^\s*(?:<!doctype\s+html\s*>\s*)?<html(?:\s[^>]*)?>[\s\S]*<\/html>\s*$/i.test(source)
    )
      parts.push({ text: source, ext: 'html' });
    if (parts.length >= 32) break;
  }
  return parts;
}

export async function mediaForChat(chat: string, messages: ChatMessage[]) {
  const result = new Map<string, PhoneMedia[]>();
  const answers = messages
    .slice(-100)
    .filter(
      (m) =>
        m.chat_id === chat &&
        m.role === 'uuli' &&
        !m.trail?.internalPrompt &&
        !m.trail?.blocked &&
        !m.failed
    );
  if (!answers.length) return result;
  // Index the journal once. Ignore attachments outside this slice of the conversation.
  const sets = new Map(answers.map((m) => [m.id, [] as ChangeSet[]]));
  for (const set of setsOf(chat)) if (set.message) sets.get(set.message)?.push(set);
  let remaining = 256;
  for (const { id: line, trail, text } of answers.reverse()) {
    if (!remaining) break;
    const limit = Math.min(remaining, 32);
    const list: PhoneMedia[] = [];
    for (const image of trail?.images?.slice(0, Math.min(limit, 8)) ?? []) {
      const { id, mime } = image;
      if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') continue;
      list.push(
        describe(
          { chat, line, kind: 'image', image: id, mime },
          'Image ' + (list.length + 1) + '.' + mime.slice(6)
        )
      );
    }
    for (const set of sets.get(line)!) {
      if (list.length >= limit) break;
      for (const item of set.items) {
        if (list.length >= limit) break;
        const card = current(set, item);
        if (card)
          list.push(
            describe(
              {
                chat,
                line,
                kind: 'change',
                set: set.id,
                item: item.id,
                mime: card.mime,
                revision: card.revision
              },
              card.name
            )
          );
      }
    }
    const parts = list.length < limit ? inlineSources(text) : [];
    if (parts.length) {
      const revision = hashOf(text);
      const versions = inlineVersions(chat, { id: line, text });
      for (const [index, part] of parts.entries()) {
        if (list.length >= limit) break;
        const mime = types.get(part.ext)!;
        const version = versions[index];
        list.push({
          ...(version?.source === part.text && part.ext === 'html'
            ? { artifact: { line, index: version.index, id: version.id } }
            : {}),
          ...describe(
            { chat, line, kind: 'inline', mime, index, revision },
            (part.ext === 'svg' ? 'Drawing ' : 'Page ') + (index + 1) + '.' + part.ext
          )
        });
      }
    }
    if (list.length) {
      remaining -= list.length;
      result.set(line, list);
    }
  }
  if (result.size) await visible(chat);
  return result;
}

function snapshot(ref: Extract<Attachment, { kind: 'change' }>) {
  const set = getSet(ref.set);
  if (!set || set.chat !== ref.chat || set.message !== ref.line) throw Error();
  const item = set.items.find((i) => i.id === ref.item);
  const card = item && current(set, item);
  if (!item || !card || card.revision !== ref.revision || card.mime !== ref.mime) throw Error();
  return { set, item };
}

async function authorize(ref: Attachment) {
  await visible(ref.chat);
  const {
    rows: [line]
  } = await (
    await memory()
  ).db.query<Line>(
    `select case when $3::boolean then trail->'images' end as images,
       case when $4::boolean and length(text)<=2100000 then text end as source
     from chat_messages where chat_id=$1 and id=$2 and role='uuli' and not failed
       and not coalesce(trail @> '{"internalPrompt":true}'::jsonb,false)
       and not coalesce(trail @> '{"blocked":true}'::jsonb,false)`,
    [ref.chat, ref.line, ref.kind === 'image', ref.kind === 'inline']
  );
  if (!line) throw Error();
  if (ref.kind === 'change') snapshot(ref);
  if (ref.kind === 'image' && !line.images?.some((i) => i.id === ref.image && i.mime === ref.mime))
    throw Error();
  if (ref.kind === 'inline' && (!line.source || hashOf(line.source) !== ref.revision))
    throw Error();
  return line;
}

async function render(ref: Attachment, page: number, line: Line): Promise<Preview> {
  if (ref.kind === 'image') {
    const image = await readChatImage(ref.chat, ref.image);
    if (!image || image.mime !== ref.mime) throw Error();
    return { bytes: image.bytes };
  }
  if (ref.kind === 'inline') {
    const part = inlineSources(line.source!)[ref.index];
    if (!part || types.get(part.ext) !== ref.mime) throw Error();
    return { bytes: Buffer.from(part.text) };
  }
  const { set, item } = snapshot(ref);
  const file = await mediaOf(set, item.id, ref.revision, page);
  if (!file) throw Error();
  if (ref.mime === 'application/pdf') {
    if (
      !('pages' in file) ||
      typeof file.pages !== 'number' ||
      !Number.isSafeInteger(file.pages) ||
      file.pages < page ||
      file.type !== 'image/png'
    )
      throw Error();
    return { bytes: file.bytes, pages: file.pages };
  }
  // HTML and SVG remain inert data. The phone only shows them in its restricted preview.
  const text = ref.mime === 'text/html' || ref.mime === 'image/svg+xml';
  if (file.type !== (text ? 'text/plain;charset=utf-8' : ref.mime)) throw Error();
  const hash = item.state === 'waiting' ? item.blob : item.last;
  if (hash && hashOf(file.bytes) !== hash) throw Error();
  return { bytes: file.bytes };
}

// Hold a rendered page or video once during a download. Recheck the chat and card even on a hit.
const downloads = new Map<string, { preview: Preview; timer: ReturnType<typeof setTimeout> }>();
function release(key: string) {
  clearTimeout(downloads.get(key)?.timer);
  downloads.delete(key);
}
function retain(key: string, preview: Preview) {
  release(key);
  let total = preview.bytes.length;
  for (const { preview: p } of downloads.values()) total += p.bytes.length;
  for (const [k, { preview: p }] of downloads) {
    if (total <= ANY_MAX_BYTES && downloads.size < 16) break;
    total -= p.bytes.length;
    release(k);
  }
  const timer = setTimeout(() => release(key), 30_000);
  timer.unref();
  downloads.set(key, { preview, timer });
}

export async function mediaChunk(chat: string, mediaId: string, offset: number, page = 1) {
  const ref = attachments.get(mediaId);
  if (
    !ref ||
    ref.chat !== chat ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= ANY_MAX_BYTES ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1000 ||
    (page !== 1 && ref.mime !== 'application/pdf')
  )
    throw Error();
  const key = mediaId + ':' + page;
  const line = await authorize(ref);
  let preview = downloads.get(key)?.preview;
  if (!preview) {
    if (offset !== 0) throw Error();
    preview = await render(ref, page, line);
    await authorize(ref);
  }
  const { bytes, pages } = preview;
  if (offset >= bytes.length || bytes.length > ANY_MAX_BYTES) throw Error();
  const end = Math.min(offset + CHUNK, bytes.length);
  if (end === bytes.length) release(key);
  else retain(key, preview);
  return {
    chunk: bytes.toString('base64', offset, end),
    size: bytes.length,
    ...(pages ? { pages } : {})
  };
}
