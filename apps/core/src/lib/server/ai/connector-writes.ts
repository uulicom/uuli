import { record } from '../diagnostics.ts';
import { createHmac, randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { PermitCall } from './permits.ts';

type Fields = Record<string, unknown>;
const object = (v: unknown): Fields =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {};
const string = (v: unknown) => (typeof v === 'string' ? v : '');
// Slack prefixes even its read tools. Keep this list exact so similarly named changes
// (including sending a draft or requesting an upload URL) still need receipts.
const slackRead =
  /^slack_(?:search_(?:public|public_and_private|channels|users|emojis)|read_(?:channel|thread|canvas|user_profile|file|list)|list_(?:channel_members|user_channels|list_comments)|get_reactions)$/;
const read =
  /^(?:get|list|view|read|search|find|fetch|lookup|describe|count|check|query|extract|download)(?:_|$)/i;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(object(value)[k])])
    );
  return value;
}

// Delivery metadata can change for every attempt, even after a successful write.
const volatile =
  /^(?:request|idempotency|clientMutation|trace|span|correlation|retry)(?:Ids?|Key)$/i;
function deliveryKey(key: string) {
  return volatile.test(key.replaceAll('_', ''));
}

const scalarId = (v: unknown) =>
  (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isFinite(v));

const idName = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const container = /^(?:calendar|project|team|folder|list|board|database|channel|workspace)_id$/;

// A create can share a destination with other new items. Unknown IDs, including
// those inside a batch, keep the stricter protection for existing records.
function hasRecordId(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRecordId);
  return Object.entries(object(value)).some(([key, child]) => {
    if (deliveryKey(key)) return false;
    const name = idName(key);
    if (/(?:^|_)ids?$/.test(name) && !container.test(name) && child != null && child !== '')
      return true;
    return !!child && typeof child === 'object' && hasRecordId(child);
  });
}

function targetFields(args: Fields) {
  // Keep the six original slots (including the empty create target) byte-compatible
  // with saved receipts. Canonicalize additional identifier names before hashing.
  const issue = args.issueId ?? args.issue_id;
  const parent = args.parentId ?? args.parent_id;
  const fields: unknown[] = [issue, args.id, args.channel, args.to, parent, args.fileDigest];
  const ids: Fields = {};
  function collect(source: Fields, prefix = '') {
    for (const [key, value] of Object.entries(source)) {
      if (deliveryKey(key)) continue;
      const name = idName(key);
      if (!/(?:^|_)ids?$/.test(name)) continue;
      if (!prefix && ['id', 'issue_id', 'parent_id'].includes(name)) continue;
      if (scalarId(value)) ids[prefix + name] = value;
      else if (
        !prefix &&
        name.endsWith('ids') &&
        Array.isArray(value) &&
        value.length &&
        value.every(scalarId)
      )
        ids[name] = [...value].sort();
    }
  }
  collect(args);
  for (const wrapper of ['event', 'item', 'record']) collect(object(args[wrapper]), wrapper + '.');
  // digest() sorts object keys recursively. Never incorporate unrecognized body fields.
  const additional = Object.keys(ids).length > 0;
  if (additional) fields.push(ids);
  return { fields, hasId: additional || scalarId(issue) || scalarId(parent) || scalarId(args.id) };
}

export type Lookup = (tool: string, args: Fields) => Promise<unknown>;
type Receipt = {
  attempt: string;
  action: string;
  payload: string;
  target: string;
  prompt: string;
  at: number;
  confirmed?: true;
  ref?: string;
};
type Prior = { source: string; receipt: Receipt };
const uncertain =
  'Blocked as a possible duplicate. This change may already have gone through. I did not send it again. Check the destination before making another change.';

function dataOf(value: unknown): unknown {
  const result = object(value);
  if (result.isError || result.is_error) return;
  if (result.structuredContent) return result.structuredContent;
  const content = result.content ?? value;
  const text = Array.isArray(content) ? object(content[0]).text : content;
  if (typeof text !== 'string') return content;
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

// Only an explicit MCP failure with evidence of rejection can release a receipt.
// Never infer failure from ordinary tool output or a transport error alone.
const rejectedCode =
  /^(?:-32602|400|401|403|404|405|413|415|422|INVALID_ARGUMENT|INVALID_PARAMS|VALIDATION_ERROR)$/;
const validation =
  /^(?:MCP error -32602:|invalid (?:params|parameters|arguments|input)\b|(?:input |schema |argument )?validation (?:error|failed)\b)/i;
const uncertainOutcome =
  /\b(?:408|5\d\d)\b|timeout|timed out|disconnect|connection (?:lost|reset)|partial|already (?:saved|created)|after (?:saving|creating)|stream (?:closed|ended)/i;

function rejected(result: Fields) {
  if (result.isError !== true && result.is_error !== true) return false;
  const content = result.content;
  if (Array.isArray(content) && content.length > 1) return false;
  const text = string(Array.isArray(content) ? object(content[0]).text : content).trim();
  if (text.length > 4096) return false;
  const data = object(result.structuredContent ?? dataOf({ content }));
  const error = object(data.error ?? result.error);
  const messages = [text, string(result.message), string(data.message), string(error.message)];
  if (messages.some((m) => m.length > 4096 || uncertainOutcome.test(m))) return false;
  const codes = [result, data, error].flatMap((part) =>
    [part.status, part.statusCode, part.code].filter(
      (v) =>
        typeof v === 'number' ||
        (typeof v === 'string' && (/^\d{3}$/.test(v) || rejectedCode.test(v)))
    )
  );
  if (codes.length) return codes.every((v) => rejectedCode.test(String(v)));
  return messages.some(
    (m) =>
      validation.test(m) || rejectedCode.test(/^HTTP(?: error)?[: ]+(\d{3})\b/i.exec(m)?.[1] ?? '')
  );
}

// Keep only Linear identifiers. Never store the tool response, titles, comment bodies or URLs.
function reference(tool: string, value: unknown) {
  const id = string(object(value).id);
  if (tool === 'save_issue' && /^[A-Z][A-Z0-9]{0,14}-[1-9]\d{0,9}$/.test(id)) return id;
  if (tool === 'save_comment' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    return id;
}

async function checkLinear(tool: string, args: Fields, prior: Receipt, lookup: Lookup) {
  const issue = string(args.issueId),
    title = string(args.title);
  const comment = tool === 'save_comment' && !args.id && !!issue && !!string(args.body);
  const create = tool === 'save_issue' && !args.id && !!title;
  if (!comment && !create) return;
  const query = comment
    ? { issueId: issue, limit: 100 }
    : {
        query: title,
        fields: ['id', 'title', 'createdAt', 'project', 'projectId', 'projectMilestone'],
        limit: 100,
        ...(args.team ? { team: args.team } : {}),
        ...(args.project ? { project: args.project } : {})
      };
  const data = dataOf(await lookup(comment ? 'list_comments' : 'list_issues', query));
  const rows = Array.isArray(data) ? data : object(data)[comment ? 'comments' : 'issues'];
  if (!Array.isArray(rows) || object(data).hasNextPage) return;
  const found = rows.filter((row) => {
    const value = object(row);
    if (!(Date.parse(string(value.createdAt)) >= prior.at - 5000)) return false;
    if (comment) return value.body === args.body;
    const milestone = object(value.projectMilestone);
    return (
      value.title === title &&
      (!args.project || args.project === value.project || args.project === value.projectId) &&
      (!args.milestone || args.milestone === milestone.name || args.milestone === milestone.id)
    );
  });
  return found.length === 1 ? reference(tool, found[0]) : undefined;
}

// Mixed outcomes need the service's confirmation alongside the duplicate notice.
// A free-form reply could say both changes went through.
export function writeReport() {
  const confirmed: string[] = [];
  const stopped = new Set<string>();
  return {
    confirmed: (text: string) => {
      confirmed.push(text);
    },
    blocked: (text: string) => {
      stopped.add(text);
    },
    summary: () => (stopped.size ? [...stopped, ...confirmed].join('\n\n') : '')
  };
}

// The receipt belongs to the user's line, which survives Try again and disappears with the chat.
// Serialize claims for the same chat, including overlapping calls from separate driver processes.
export function connectorWrites(call: PermitCall) {
  const chat = call.chat,
    line = call.line;
  if (!chat || !line || !call.once) return;
  const digest = (value: unknown) =>
    createHmac('sha256', chat)
      .update(JSON.stringify(canonical(value)))
      .digest('hex');
  const pending = new Map<string, { id: string; tool: string; linear: boolean; slack: boolean }>();
  const attempt = randomUUID();
  const prompt = digest(call.question ?? line);
  const notice = (text: string) => {
    call.decision?.(text);
    call.blocked?.(text);
    return false;
  };
  async function claim(
    entry: Receipt,
    operation: string,
    mutable: boolean,
    create: boolean | 'issue',
    samePayload: (receipt: Receipt) => boolean,
    reviewedSend = false
  ): Promise<Prior | undefined> {
    const db = (await memory()).db;
    return db.transaction(async (tx) => {
      await tx.query('select id from chats where id=$1 for update', [chat]);
      const { rows } = await tx.query<Prior>(
        `select m.id as source,w.value as receipt
        from chat_messages m cross join lateral jsonb_each(m.trail->'connectorWrites') w
        where m.chat_id=$1 and m.role='you' and w.value->>'action'=$2`,
        [chat, entry.action]
      );
      const exact = rows.find(
        ({ receipt: r }) =>
          samePayload(r) && (!r.confirmed || r.prompt === entry.prompt || !mutable)
      );
      if (exact) return exact;
      // A regenerated Linear request can reword a previously created issue.
      if (create !== true) {
        const matches = rows.filter(
          ({ receipt: r, source }) =>
            (create !== 'issue' || r.attempt !== entry.attempt) &&
            r.target === entry.target &&
            (r.prompt === entry.prompt || source === line) &&
            (r.attempt !== entry.attempt || !r.confirmed)
        );
        const blocked = matches.find(
          ({ receipt, source }) => !receipt.confirmed || source === line
        );
        if (blocked) return blocked;
        if (!reviewedSend && matches.length) return matches[0];
      }
      const saved = await tx.query(
        `update chat_messages set trail=jsonb_set(
        coalesce(trail,'{"steps":[],"summary":"","ms":0}'::jsonb),'{connectorWrites}',
        coalesce(trail->'connectorWrites','{}'::jsonb) || $3::jsonb)
        where id=$1 and chat_id=$2 and role='you' returning id`,
        [line, chat, JSON.stringify({ [operation]: entry })]
      );
      if (!saved.rows.length) throw Error('Missing chat line');
    });
  }
  async function begin(
    id: string,
    connection: string,
    tool: string,
    args: Fields,
    linear: boolean,
    lookup?: Lookup,
    slack = false,
    hosted = false,
    reviewSend?: () => Promise<boolean>
  ) {
    if (slack && slackRead.test(tool)) return true;
    // Codex apps may qualify a tool with a namespace. Classify the operation
    // only after approval. Keep the full identity for every write receipt.
    const match = hosted && /^[a-z0-9_-]+\.([a-z0-9_]+)$/i.exec(tool);
    const operationName = match ? match[1] : tool;
    const lookupName = hosted ? operationName.replace(/^batch_/, '') : operationName;
    if (hosted && (lookupName === 'whoami' || slackRead.test(operationName))) return true;
    if (
      read.test(lookupName) &&
      !/(?:^|_)(?:create|update|save|post|send|delete|remove|write|add)(?:_|$)/i.test(lookupName) &&
      !(
        hosted &&
        /_(?:and|or|edit|set|modify|upload|mark|archive|move|publish|generate|submit|execute|cancel|trash|forward|reply|invite|grant|revoke|insert|append|patch|put|restore|rename|upsert|trigger|assign|approve|reject|reset|rotate|clear|purge|apply|commit|push)(?:_|$)/i.test(
          lookupName
        )
      )
    )
      return true;
    const operation = randomUUID();
    const action = digest([connection, tool]);
    const { fields, hasId } = targetFields(args);
    const target = digest(fields);
    const metadata = Object.keys(args).filter(deliveryKey);
    const body = { ...args };
    for (const key of metadata) delete body[key];
    const payload = digest(body);
    // Older receipts hashed the complete request. Still catch exact replays
    // across an upgrade, without falling back to the old empty calendar target.
    const legacy = metadata.length ? digest(args) : undefined;
    const samePayload = (r: Receipt) =>
      r.payload === payload || (legacy !== undefined && r.payload === legacy);
    const entry = { attempt, action, target, payload, prompt, at: Date.now() };
    try {
      // A later edit can restore a previous value. A recipient or container ID
      // alone must not make a send or create operation safe to replay.
      const send =
        /^(?:[a-z0-9_-]+\.)?(?:gmail_|mail_|email_|slack_)?(?:send_(?:message|email|mail|draft)|reply|reply_to_(?:message|email)|forward_(?:message|email))$/i.test(
          tool
        );
      const mutable =
        (!send && !!args.id) ||
        /^(?:set|edit|update)_/.test(tool) ||
        (hasId &&
          /^(?:[a-z0-9_-]+\.)?(?:batch_)?(?:update|edit|set|patch|rsvp)(?:_|$)/i.test(tool));
      // Some servers expose one manage_* tool for several explicit actions.
      const verb = /^(?:[a-z0-9_-]+[._])?(?:batch_)?(create|add|insert|manage)_\w+$/i
        .exec(tool)?.[1]
        .toLowerCase();
      const create =
        tool === 'save_issue' && !hasRecordId(args) && !!string(args.title)
          ? 'issue'
          : !!verb &&
            (verb !== 'manage' || /^(?:create|add|insert)$/i.test(string(args.action))) &&
            !hasRecordId(args);
      let prior = await claim(entry, operation, mutable, create, samePayload);
      // A new "send it" can refer to a different email for the same person. Ask outside
      // the lock, then check again for exact copies, uncertain writes and same-line retries.
      if (
        send &&
        reviewSend &&
        prior?.receipt.confirmed &&
        prior.source !== line &&
        !samePayload(prior.receipt)
      ) {
        if (!(await reviewSend())) return notice('I did not send another message.');
        prior = await claim(entry, operation, mutable, create, samePayload, true);
      }
      if (prior) {
        const receipt = prior.receipt;
        if (receipt.confirmed) {
          const ref = receipt.ref ? ' (' + receipt.ref + ')' : '';
          const message = samePayload(receipt)
            ? 'This change was already confirmed'
            : 'A previous change for this request was confirmed';
          record(
            'connector.writeBlocked',
            { reason: samePayload(receipt) ? 'duplicate_payload' : 'duplicate_target' },
            'warn'
          );
          return notice('Blocked as a duplicate. ' + message + ref + '. I did not send it again.');
        }
        if (linear && lookup && samePayload(receipt)) {
          const ref = await checkLinear(tool, args, receipt, lookup).catch(() => undefined);
          if (ref) {
            record('connector.writeBlocked', { reason: 'duplicate_payload' }, 'warn');
            return notice(
              'Blocked as a duplicate. I found a matching ' +
                (tool === 'save_issue' ? 'issue' : 'comment') +
                ' in Linear (' +
                ref +
                '). I did not send another one.'
            );
          }
        }
        record('connector.writeBlocked', { reason: 'uncertain' }, 'warn');
        return notice(uncertain);
      }
      pending.set(id, { id: operation, tool, linear, slack });
      return true;
    } catch (error) {
      record(
        'connector.writeBlocked',
        {
          reason:
            error instanceof Error && error.message === 'Missing chat line'
              ? 'missing_line'
              : 'uncertain'
        },
        'warn'
      );
      return notice(
        'I couldn’t check for an earlier write, so I stopped before sending this change.'
      );
    }
  }
  // Release a claim only when we know the service could not have run the tool.
  // A timeout, an ordinary failure or a lost reply must still block a replay.
  async function cancel(id: string) {
    const op = pending.get(id);
    if (!op) return;
    pending.delete(id);
    try {
      await (
        await memory()
      ).db.query(
        "update chat_messages set trail=trail #- array['connectorWrites',$2::text] where id=$1 and trail->'connectorWrites' ? $2",
        [line, op.id]
      );
    } catch {
      // Keep the original claim if its removal couldn't be confirmed.
    }
  }
  async function complete(id: string, success: boolean, result: unknown) {
    const op = pending.get(id);
    if (!op) return;
    if (rejected(object(result))) return cancel(id);
    pending.delete(id);
    if (!success || object(result).isError || object(result).is_error) return;
    const ref = op.linear ? reference(op.tool, dataOf(result)) : undefined;
    const outcome = op.linear
      ? op.tool === 'upload'
        ? 'Linear received the file'
        : op.tool === 'save_comment'
          ? 'Linear confirmed the comment'
          : op.tool === 'save_issue'
            ? 'Linear confirmed the issue'
            : 'Linear confirmed a change'
      : op.slack && op.tool === 'slack_send_message'
        ? 'Slack confirmed the message'
        : 'A connected service confirmed a change';
    call.confirmed?.(outcome + (ref ? ' (' + ref + ')' : '') + '.');
    try {
      await (
        await memory()
      ).db.query(
        `update chat_messages set trail=jsonb_set(trail,array['connectorWrites',$2::text],
        (trail->'connectorWrites'->$2::text) || $3::jsonb) where id=$1 and trail->'connectorWrites' ? $2`,
        [line, op.id, JSON.stringify({ confirmed: true, ref })]
      );
    } catch {
      // The original claim stays uncertain. A retry still cannot dispatch another write.
    }
  }
  function finish() {
    if (pending.size)
      notice(
        'I couldn’t confirm whether a connected service saved the change. Check the destination before trying again.'
      );
  }
  return { begin, cancel, complete, finish };
}
export type ConnectorWrites = NonNullable<ReturnType<typeof connectorWrites>>;
