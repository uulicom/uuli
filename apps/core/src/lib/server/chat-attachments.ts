import { chatAccess } from './chat-context.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { SaxesParser } from 'saxes';
import { unzipSync } from 'fflate';
import { error, isHttpError } from '@sveltejs/kit';
import { extractText, readScan, readableKind } from '@uuli/funnel';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { attachmentLimits, fitsChat, type PictureSize } from './attachment-limits.ts';
import { MAX_BYTES, type AttachmentIssue } from '../chats/attachments.ts';
import { fullTextAllowed } from './mcp-grants.ts';
import { checkChatText, inputIssue, refuseInput } from './direct-input.ts';
import { record } from './diagnostics.ts';
import { openMatcher } from './gate/match.ts';

// Keep the exact checked bytes out of serialized history and never reopen a path for upload.
export type CheckedFile = {
  contentType: 'image/png' | 'text/plain' | 'text/markdown';
  extension: 'png' | 'txt' | 'md';
  data: Buffer;
};

export type ChatAttachment = {
  transfer?: () => CheckedFile | undefined;
  marker: string;
  text: string;
  picture?: PictureSize & { path: string };
};

// Send now can join messages that each start numbering at one. Qualify their
// references only in this request. The original messages stay as typed.
export function joinQuestions(messages: { text: string; attachments?: ChatAttachment[] }[]) {
  const multiple = messages.filter((m) => m.attachments?.length).length > 1;
  const attachments: ChatAttachment[] = [];
  const questions = messages.map(({ text, attachments: files }, index) => {
    if (!files?.length) return text;
    if (!multiple) {
      attachments.push(...files);
      return text;
    }
    const labels = new Map<string, string>();
    for (const file of files) {
      const marker = file.marker.slice(0, -1) + ' in message ' + (index + 1) + ']';
      labels.set(file.marker, marker);
      attachments.push({ ...file, marker });
    }
    return text.replace(/\[#(?:Image|File) \d+\]/g, (label) => labels.get(label) ?? label);
  });
  return { question: questions.join('\n\n'), attachments };
}

function slideText(data: Buffer) {
  let total = 0;
  const slides = unzipSync(data, {
    filter(entry) {
      if (!/^ppt\/slides\/slide\d+\.xml$/.test(entry.name)) return false;
      total += entry.originalSize;
      if (total > 12 * 1024 * 1024) error(413);
      return true;
    }
  });
  return Object.keys(slides)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((name) => {
      const words: string[] = [];
      const parser = new SaxesParser();
      let read = false;
      parser.on('doctype', () => {
        error(415);
      });
      parser.on('opentag', (tag) => {
        read = tag.name === 'a:t';
      });
      parser.on('text', (value) => {
        if (read) words.push(value);
      });
      parser.on('closetag', () => {
        read = false;
      });
      parser.write(new TextDecoder('utf-8', { fatal: true }).decode(slides[name])).close();
      return words.join(' ');
    })
    .join('\n');
}

async function documentText(data: Buffer, ext: string, path: string, maxChars: number) {
  if (ext === 'pptx') return slideText(data);
  const kind = readableKind(ext);
  if (!kind || kind === 'text' || kind === 'markdown') {
    if (data.includes(0)) error(415);
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  }
  await writeFile(path, data, { mode: 0o600 });
  // Scanned pages normally use a persistent OCR cache. Only read the embedded text here.
  const doc = await extractText(path, ext, { scans: false, maxChars: maxChars + 2 });
  if (!doc) error(415);
  if (doc.text.length > maxChars || doc.truncated) error(413);
  return doc.text;
}

async function picture(
  data: Buffer,
  path: string,
  dir: string,
  agent: NonNullable<AccessChoice['agent']>
) {
  if (
    data.length < 33 ||
    data.toString('ascii', 12, 16) !== 'IHDR' ||
    data.readUInt32BE(8) !== 13 ||
    data.readUInt32BE(16) > 2048 ||
    data.readUInt32BE(20) > 2048 ||
    data[24] !== 8 ||
    data[28] !== 0
  )
    error(415);
  // Only decoded pixels may leave. Drop metadata and anything following the image.
  const png = PNG.sync.read(data, { checkCRC: true });
  const { width, height } = png;
  if (agent.cli === 'grok' && (Math.min(width, height) < 8 || width * height < 512)) return null;
  const clean = PNG.sync.write(png);
  if (clean.length > attachmentLimits(agent).imageBytes) error(413);
  await writeFile(path, clean, { mode: 0o600 });
  const scan = await readScan(path, { env: { ...process.env, UULI_HOME: dir } });
  if (scan?.kind !== 'image' || scan.stopped || scan.pages.length !== 1) error(424);
  return { text: scan.pages[0].text, picture: { path, bytes: clean.length, width, height }, clean };
}

// Accept uploaded bytes only. Never use a supplied name as a path or log file content.
export async function withAttachments<T>(
  request: Request,
  chat: string,
  run: (text: string, now: boolean, files: ChatAttachment[], reviewed: boolean) => Promise<T>
) {
  if (Number(request.headers.get('content-length')) > MAX_BYTES + 1024 * 1024) error(413);
  const form = await request.formData().catch(() => error(400));
  const text = form.get('text');
  if (typeof text !== 'string' || !text.trim()) error(400);
  const reviewed = checkChatText(chat, text, request);
  const access = chatAccess(await (await memory()).getSetting<AccessChoice>('access'));
  if (!access?.agent || !(await fullTextAllowed(access))) error(403);
  const limit = attachmentLimits(access.agent);
  let images = 0;
  const markers = new Set<string>();
  for (const key of form.keys()) {
    if (key.startsWith('[#Image ')) images++;
    if (markers.has(key)) error(400);
    markers.add(key);
  }
  if (images > limit.images || !fitsChat(access.agent, Buffer.byteLength(text), [])) error(413);
  const dir = await mkdtemp(join(tmpdir(), 'uuli-files-'));
  const files: ChatAttachment[] = [];
  const checked = new Map<string, CheckedFile>();
  const issues: AttachmentIssue[] = [];
  try {
    let bytes = 0,
      cleanBytes = 0,
      textBytes = Buffer.byteLength(text);
    const pictures: PictureSize[] = [];
    for (const [marker, file] of form.entries()) {
      if (marker === 'text' || marker === 'now') continue;
      if (
        typeof file === 'string' ||
        !/^\[#(File|Image) [1-9]\d{0,4}\]$/.test(marker) ||
        !text.includes(marker)
      )
        error(400);
      bytes += file.size;
      if (bytes > MAX_BYTES) error(413);
      const image = marker.startsWith('[#Image ');
      const ext = /^item\.([a-z0-9]{1,12})$/.exec(file.name)?.[1];
      if (!file.size) {
        issues.push({ marker, reason: 'empty' });
        continue;
      }
      let part: ChatAttachment;
      try {
        if (!ext || (image && ext !== 'png')) error(415);
        const path = join(dir, String(files.length + issues.length) + '.' + ext);
        const data = Buffer.from(await file.arrayBuffer());
        if (image) {
          const read = await picture(data, path, dir, access.agent);
          if (!read) {
            issues.push({ marker, reason: 'small' });
            continue;
          }
          const { clean, ...image } = read;
          part = { marker, ...image };
          checked.set(marker, { data: clean, contentType: 'image/png', extension: 'png' });
        } else {
          part = {
            marker,
            text: await documentText(data, ext, path, limit.context * 3 - textBytes)
          };
          if (!part.text.trim()) error(415);
          // Extracted document text cannot vouch for an Office file or PDF's other contents.
          if ((ext === 'md' || ext === 'txt') && data.equals(Buffer.from(part.text)))
            checked.set(marker, {
              data,
              contentType: ext === 'md' ? 'text/markdown' : 'text/plain',
              extension: ext
            });
        }
      } catch (e) {
        if (isHttpError(e) && e.status !== 415 && e.status !== 424) throw e;
        const reason = isHttpError(e, 424)
          ? 'scan'
          : image
            ? 'image'
            : ext === 'pdf'
              ? 'pdf'
              : 'document';
        issues.push({ marker, reason });
        continue;
      }
      cleanBytes += part.picture?.bytes ?? file.size;
      if (cleanBytes > MAX_BYTES) error(413);
      if (part.picture) pictures.push(part.picture);
      textBytes += 128 + (part.picture ? 0 : Buffer.byteLength(part.text));
      if (!fitsChat(access.agent, textBytes, pictures)) error(413);
      const hint = inputIssue('attachment', part.text);
      if (hint) refuseInput({ ...hint, attachment: marker });
      files.push(part);
    }
    // Show all unreadable files together. Never send a partial batch.
    if (issues.length)
      error(
        issues.every((issue) => issue.reason === 'scan') ? 424 : 415,
        'Unreadable attachments',
        { issues }
      );
    if (!files.length) error(400);
    const all = files.map((f) => f.text).join('\n');
    if (inputIssue('attachment', all)) error(422);
    const matcher = await openMatcher();
    if (
      (await matcher.judge([all, ...all.split(/\r?\n/)].map((text) => ({ text })))).some(
        (v) => v !== null
      )
    )
      error(422);
    for (const file of files) {
      const marker = file.marker;
      if (checked.has(marker)) file.transfer = () => checked.get(marker);
    }
    record('chat.attachments', {
      files: files.length,
      images: files.filter((f) => f.picture).length
    });
    return await run(text.trim(), form.get('now') === 'true', files, reviewed);
  } finally {
    checked.clear();
    await rm(dir, { recursive: true, force: true });
  }
}
