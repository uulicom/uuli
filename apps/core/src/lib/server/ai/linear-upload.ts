import { createHash } from 'node:crypto';
import type { AgentChoice } from '@uuli/contract';
import type { CheckedFile } from '../chat-attachments.ts';
import { openGate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import { scopedPermission, connectedTurn } from './chat-driver.ts';
import { recorded } from './ledger.ts';
import { askUpload, type PermitCall } from './permits.ts';

export type Transfer = { marker: string; transfer: () => CheckedFile | undefined; text: string };
type Preparation = { filename: string; contentType: string; size: number };
type Prepare = (params: Preparation, signal: AbortSignal) => Promise<unknown>;

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// Only a reply to our own prepare_file_upload request can supply the signed address.
// Nothing from the model, a tool argument or the chat can choose the host or headers.
function destination(reply: unknown, file: Preparation) {
  const result = object(reply);
  if (result.isError) return;
  const content = Array.isArray(result.content) ? object(result.content[0]) : {};
  const data = object(
    result.structuredContent ?? (typeof content.text === 'string' ? JSON.parse(content.text) : null)
  );
  const request = object(data.uploadRequest);
  const asset = data.assetUrl;
  if (
    typeof asset !== 'string' ||
    !/^https:\/\/uploads\.linear\.app(?:\/[a-f0-9-]{36}){3}$/.test(asset) ||
    request.method !== 'PUT' ||
    typeof request.url !== 'string'
  )
    return;
  const url = new URL(request.url);
  if (
    url.origin !== 'https://storage.googleapis.com' ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/linear-uploads-[a-z0-9-]+(?:\/[a-f0-9-]{36}){3}$/.test(url.pathname) ||
    !url.pathname.endsWith(new URL(asset).pathname) ||
    !url.searchParams.get('X-Goog-Signature')
  )
    return;
  const headers = object(request.headers);
  if (
    Object.keys(headers).length !== 4 ||
    headers['content-type'] !== file.contentType ||
    headers['x-goog-content-length-range'] !== file.size + ',' + file.size ||
    headers['cache-control'] !== 'public, max-age=31536000' ||
    headers['Content-Disposition'] !== 'attachment; filename="' + file.filename + '"'
  )
    return;
  return { asset, url, headers: headers as Record<string, string> };
}

export function linearUploads(
  call: PermitCall,
  agent: AgentChoice,
  servers: Record<string, unknown>,
  files: Transfer[]
) {
  const matches = Object.keys(servers).filter(
    (name) => object(servers[name]).url === 'https://mcp.linear.app/mcp'
  );
  if (
    (agent.cli !== 'codex' && agent.cli !== 'claude') ||
    !call.chat ||
    !call.once ||
    matches.length !== 1 ||
    !files.length
  )
    return;
  const server = matches[0];
  const chat = call.chat;
  const used = new Set<string>();
  const notApproved = new Set<string>();
  const assets = new Map<string, string>();
  const spec = {
    type: 'function',
    name: 'upload_to_linear',
    description:
      'Upload a checked chat attachment for a Linear issue comment, only at the user’s request. Uuli checks upload permission and transfers the bytes. Use this instead of prepare_file_upload. Read issueId and markdown from result.structuredContent (parse JSON if the result is a string). Pass issueId and the body containing that exact markdown to save_comment. Never retry a failed upload or post a substitute comment.',
    inputSchema: {
      type: 'object',
      properties: {
        attachment: { type: 'string', enum: files.map((f) => f.marker) },
        issueId: { type: 'string', description: 'The issue identifier, for example TASK-123.' }
      },
      required: ['attachment', 'issueId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        issueId: { type: 'string' },
        markdown: { type: 'string' },
        posted: { type: 'boolean', const: false }
      },
      required: ['issueId', 'markdown', 'posted'],
      additionalProperties: false
    }
  };
  async function upload(args: Record<string, unknown>, signal: AbortSignal, prepare: Prepare) {
    const { attachment, issueId } = args;
    const source = files.find((f) => f.marker === attachment);
    const file = source?.transfer();
    if (
      !source ||
      !file ||
      Object.keys(args).length !== 2 ||
      typeof issueId !== 'string' ||
      !/^[A-Z][A-Z0-9]{0,14}-[1-9]\d{0,9}$/.test(issueId) ||
      used.has(source.marker)
    )
      return;
    used.add(source.marker);
    const active = async () =>
      source.transfer() === file && (await connectedTurn(call, agent, signal));
    const permission = scopedPermission(
      agent,
      chat,
      ['linear-upload', server, issueId],
      'Uploads to Linear · ' + issueId,
      active
    );
    // Without a specific issue and an explicit sharing request, always show the transfer.
    const request = call.question ?? '';
    const explicit = request
      .replace(source.marker, '')
      .trim()
      .match(
        /^(?:please\s+)?(?:attach|upload|post|share|send|add)\s+(?:(?:this|the|my|attached)\s+)*(?:image|file|attachment|photo|flyer|screenshot)?\s*(?:as a comment\s+)?(?:to|on)\s+(?:linear\s+)?(?:issue\s+)?([A-Z][A-Z0-9]{0,14}-[1-9]\d{0,9})[.!]?$/i
      );
    let remembered =
      files.length === 1 &&
      request.includes(source.marker) &&
      explicit?.[1].toUpperCase() === issueId &&
      (await permission.allowed());
    const current = async () => (await active()) && (!remembered || (await permission.allowed()));
    const size = file.data.length;
    if (!(await current())) return;
    if (
      !remembered &&
      !(await askUpload(
        call,
        {
          marker: source.marker,
          issue: issueId,
          format: file.extension.toUpperCase(),
          bytes: size,
          remember: true
        },
        signal,
        async (pending) => {
          remembered = await permission.save(pending, false);
          if (remembered)
            call.decision?.(
              'You chose to always allow requested attachment uploads to Linear for ' +
                issueId +
                ' with this profile.'
            );
          return remembered;
        }
      ))
    ) {
      notApproved.add(source.marker);
      return;
    }
    if (!(await current())) return;
    const gate = await openGate('connector-upload');
    const matcher = await openMatcher();
    if (
      !gate.fullText ||
      (
        await matcher.judge([source.text, ...source.text.split(/\r?\n/)].map((text) => ({ text })))
      ).some((v) => v !== null)
    )
      return;
    const filename =
      (file.extension === 'png' ? 'image-' : 'file-') +
      (source.marker.match(/\d+/)?.[0] ?? files.indexOf(source) + 1) +
      '.' +
      file.extension;
    const params = { filename, contentType: file.contentType, size };
    const row = await recorded(
      { gate, to: 'Linear', profile: null, model: null, tools: false, bytes: size, pieces: 0 },
      async () => {
        const failed = { ok: false, tokens: null, asset: null };
        if (!(await current())) return failed;
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(55_000)]);
        const target = destination(await prepare(params, deadline), params);
        if (!target || !(await current()) || deadline.aborted) return failed;
        const operation = 'upload:' + source.marker;
        if (call.writes) {
          const fileDigest = createHash('sha256').update(file.data).digest('hex');
          const identity = JSON.stringify([
            agent.cli,
            agent.profileDir,
            server,
            'https://mcp.linear.app/mcp'
          ]);
          if (
            !(await call.writes.begin(operation, identity, 'upload', { issueId, fileDigest }, true))
          )
            return failed;
          if (!(await current()) || deadline.aborted) {
            await call.writes.cancel(operation);
            return failed;
          }
        }
        const response = await fetch(target.url, {
          method: 'PUT',
          headers: target.headers,
          body: new Uint8Array(file.data),
          redirect: 'error',
          credentials: 'omit',
          signal: deadline
        });
        await response.body?.cancel();
        await call.writes?.complete(operation, response.ok, null);
        if (!response.ok) return failed;
        return { ok: true, tokens: null, asset: target.asset };
      }
    );
    if (!row.ledgerId || !row.out.asset) return;
    const asset = row.out.asset;
    assets.set(asset, issueId);
    call.decision?.(source.marker + ' uploaded to Linear for ' + issueId + '.');
    const markdown = (file.extension === 'png' ? '!' : '') + '[' + filename + '](' + asset + ')';
    return { issueId, markdown, posted: false as const };
  }
  return {
    spec,
    server,
    assets,
    upload,
    failure(attachment: unknown) {
      return typeof attachment === 'string' && notApproved.has(attachment)
        ? 'The upload was not approved. Nothing was sent. Do not retry or post a comment.'
        : 'No upload confirmed. Do not retry or post a comment. Tell the user.';
    },
    get attempted() {
      return used.size > 0;
    }
  };
}
export type LinearUploads = NonNullable<ReturnType<typeof linearUploads>>;
