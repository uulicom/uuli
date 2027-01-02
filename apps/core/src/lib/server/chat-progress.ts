// What a chat shows while Uuli answers (2026-12-05, docs/decisions/2026-12-05_a-chat-shows-what-uuli-is-doing.md).
// Every step is something that really happened: Uuli read the question, looked through memory,
// asked the AI, and the AI's own stream said it thought, used a tool or wrote. Nothing here is
// guessed or timed to look busy. A step's words carry counts, plain dates, the names of the
// user's own services and, at most, the user's own words from their question: never what a tool
// gave back. A trusted native turn can show screened command details in the open chat.
// It only watches: nothing it does changes what is sent,
// and a stream it cannot read leaves the answer exactly as it would have been.
import { MONTHS, type AgentCli, type Guardrail } from '@uuli/contract';
import { contextLabels, type ContextCounts } from '../chats/context.ts';
import { cliResult, nativeInput, shellTool, outputTail } from './ai/native-progress.ts';
import { decideText } from '@uuli/funnel';
import {
  activityName,
  APPROVAL_RECEIPT,
  HANDOFF_RECEIPT,
  FILE_RECEIPT,
  MAC_CONTROL,
  WEB_LIMIT,
  WEB_TIMEOUT,
  type ChatActivity,
  type ChatUpdate,
  type DecisionReceipt,
  type FollowUp,
  type ProgressView,
  type Step,
  type Trail
} from '../chats/progress.ts';
import type { ParentActivity } from '../chats/workflow-activity.ts';
import { historyItems, parentStatus, teamComment } from './workflows/parent-activity.ts';
import { LIVE_SERVER, LOOKUP_SERVER } from './agent-tools.ts';
import type { ChangeSet } from './live/changes.ts';
import type { Recalled } from './recall/index.ts';
import { LIVE_TOOLS, type LiveTool } from './ai/purposes.ts';
import { TOOL_TAG } from './recall/used.ts';
import { SHAPED_TOOL, answerSoFar, turnSteps, turnText } from './ai/turn-text.ts';

const codexSteps = new Map([
  ['image_generation', ['Generating an image', 'Generated an image']],
  ['image_view', ['Viewing an image', 'Viewed an image']],
  ['sleep', ['Waiting', 'Waited']],
  ['sub_agent', ['Working with a helper agent', 'Helper agent finished']],
  ['plan', ['Drafting a plan', 'Drafted a plan']]
]);

/** How often the page hears of a change at most, so a fast stream is not one message per word. */
const EVERY_MS = 20;
const FILE_CHANGES = new Set([
  'edit_file',
  'write_file',
  'finish_file',
  'delete_file',
  'move_file',
  'make_document',
  'make_spreadsheet',
  'convert_image',
  'combine_pdf'
]);

/**
 * One answer's steps as they happen. `ask.ts` calls it at each of Uuli's own steps, and `line`
 * reads the AI app's stream (Claude's stream JSON or Codex's `--json` events). It never throws:
 * a step it cannot read is left out.
 */
export class AnswerProgress {
  contextReport?: Trail['contextReport'];
  reused() {
    if (this.contextReport) this.contextReport.reused = true;
  }
  /** The answer comes as a declared shape (`shaped`). */
  private shape = false;
  /** The current structured reply while Claude or Codex is writing it. */
  private shapeJson = '';
  /** The stream block that holds it. */
  private shapeBlock = -1;
  private steps: Step[] = [];
  private seq = 0;
  stamp() {
    return { at: Date.now(), seq: ++this.seq };
  }
  private decisions: DecisionReceipt[] = [];
  private blocked = false;
  private updates: ChatUpdate[] = [];
  private anchor?: string;
  steer?: import('./ai/steering.ts').Steer;
  workTurn = false;
  // A parent turn may start outside Team chat. Only bind it to a single observed run.
  leadRun?: string | null;
  workerRole?: { run: string; task: string; attempt: number };
  private actions: NonNullable<Trail['teamActions']> = [];
  private linked = new WeakMap<Step, { run: string; task?: string; attempt?: number }>();
  teamHistory(run: string, task?: string) {
    return historyItems(run, task, this.actions, this.updates);
  }
  onTeamReady?: () => void;
  lead(run: string) {
    if (this.leadRun !== undefined && this.leadRun !== run) this.leadRun = null;
    else this.leadRun = run;
    this.onTeamReady?.();
  }
  // The regular view contains drafts, native output and permission details.
  // Give Team chat a separate, narrowly projected view of the same turn.
  teamActivity(run: string): ParentActivity | undefined {
    if (this.leadRun !== run) return;
    const step = this.steps.findLast((s) => s.end === undefined);
    const tool = step && [...this.calls.values()].find((c) => c.step === step)?.teamStatus;
    const activity = this.activity();
    return {
      started: activity.started,
      at: activity.started + (step?.at ?? this.lastActivity),
      status:
        activity.review || activity.blocked
          ? 'Waiting for your input'
          : (tool ?? parentStatus(step?.kind)),
      updates: this.updates.flatMap((update) => teamComment(update, run))
    };
  }
  developer = false;
  // MCP and the provider use separate call IDs. Avoid guessing on concurrent duplicates.
  connectedOutput(command: string, tail: string) {
    if (!this.developer) return;
    const calls = [...this.calls].filter(
      ([, call]) =>
        call.connected && call.step.end === undefined && call.step.native?.command === command
    );
    if (calls.length === 1) this.nativeStep(calls[0][0], { output: outputTail(tail) });
  }
  nativeStep(id: string, detail: import('./ai/native-progress.ts').NativeDetail) {
    if (!this.developer) return;
    const call = this.calls.get(id);
    if (!call) return;
    const { step } = call;
    if (detail.cli) {
      call.connected = detail.cli === 'run_cli';
      const labels = {
        lookup_cli: ['Looking up a CLI', 'looked up a CLI'],
        connect_cli: ['Connecting a CLI', 'requested a CLI connection'],
        verify_cli: ['Checking a CLI login', 'checked a CLI login'],
        run_cli: ['Running a connected command', 'ran a connected command']
      };
      [step.text, step.done] = labels[detail.cli];
    }
    const native = (step.native ??= {});
    if (detail.command) native.command = detail.command;
    if (detail.paths?.length) native.paths = detail.paths;
    if ('output' in detail) native.output = detail.output;
    if (detail.exit !== undefined && Number.isSafeInteger(detail.exit)) native.exit = detail.exit;
    this.lastActivity = this.now();
    this.notify();
  }
  private checkout?: Trail['checkout'];
  checkoutSummary(summary: string, paths: string[], session?: string, parent?: string) {
    this.checkout = { summary, paths, session, parent };
  }
  private followUps: FollowUp[] = [];
  private pendingUpdates?: ChatUpdate[];

  // A provider can publish an update before it acknowledges the follow-up.
  // Keep the update's timestamp and publish it once its parent is known.
  beginFollowUp() {
    this.pendingUpdates = [];
  }

  finishFollowUp(line: string, delivery: FollowUp['delivery'] | 'queue') {
    if (delivery !== 'queue') {
      this.anchor = line;
      this.followUps.push({ line, delivery, ...this.stamp() });
    }
    for (const update of this.pendingUpdates ?? []) this.publish(update);
    this.pendingUpdates = undefined;
    this.notify();
  }
  private storePost?: (message: ChatUpdate & { id: string; after: string }) => Promise<void>;
  private writing = Promise.resolve();
  private stored = new Set<string>();
  private files = new Map<string, ChangeSet>();
  private workApproval?: ProgressView['workApproval'];
  waitingForWork(kind?: ProgressView['workApproval']) {
    this.workApproval = kind;
    this.notify();
  }
  private cardRevision = 0;

  cardChanged() {
    this.cardRevision++;
    this.notify();
  }

  private fileRevision = 0;

  fileChanged(set: ChangeSet) {
    this.files.set(set.id, set);
    this.fileRevision++;
    this.notify();
  }

  fileSets() {
    return [...this.files.values()].filter((set) => !set.message);
  }

  postAfter(line: string, store: NonNullable<AnswerProgress['storePost']>) {
    this.anchor = line;
    this.storePost = store;
  }

  async finishPosts(trail: Trail) {
    await this.writing;
    if (!this.stored.size) return;
    trail.postIds = [...this.stored];
    trail.updates = trail.updates?.filter((m) => !m.id || !this.stored.has(m.id));
    if (!trail.updates?.length) delete trail.updates;
  }
  private lastActivity = 0;
  private provider?: AgentCli;
  private acpName?: string;

  activity(): ChatActivity {
    const started = Math.round(performance.timeOrigin + this.started);
    const fileReviewIds = this.fileSets().flatMap((set) => {
      const waiting = set.items.filter((i) => i.state === 'waiting').length;
      const count =
        waiting && set.items.some((i) => i.state === 'waiting' && i.folder) ? 1 : waiting;
      return Array.from({ length: count }, () => set.id);
    });
    const fileReviews = fileReviewIds.length;
    return {
      started,
      last: started + this.lastActivity,
      updates: this.updates.length,
      ...(this.workApproval || fileReviews ? { review: true } : {}),
      ...(this.workApproval ? { workApproval: this.workApproval } : {}),
      ...(fileReviews ? { fileReviews, fileReviewIds, fileRevision: this.fileRevision } : {}),
      ...(this.blocked ? { blocked: true } : {}),
      provider: this.provider
    };
  }

  // Completed, user-facing messages only. Never promote reasoning or tool results.
  update(raw: string, blocked = false): boolean {
    if (
      !this.provider ||
      raw.length > 4000 ||
      this.updates.length + (this.pendingUpdates?.length ?? 0) >= 24
    )
      return false;
    const own = this.swap ? this.swap(raw) : raw;
    const text = shownDraft(own).trim();
    if (!text || text.startsWith('{') || text.length > 4000) return false;
    // Keep raw and partial arrays out, but allow commentary to open with a Markdown link.
    if (text.startsWith('[') && !/^\[[^\]"\r\n]+\]\(https?:\/\/[^\s)]+\)/i.test(text)) return false;
    if (!this.say || decideText({ text }, this.say).action !== 'keep') return false;
    if (
      this.updates.some((u) => u.text === text) ||
      this.pendingUpdates?.some((u) => u.text === text)
    )
      return true;
    this.blocked = blocked;
    this.lastActivity = this.now();
    const message = {
      id: crypto.randomUUID(),
      text,
      at: this.now(),
      sentAt: Date.now(),
      // Bind public updates at publication. Never backfill earlier commentary
      // or carry private details restored for the parent reader into Team chat.
      ...(this.leadRun && own === raw && { commentaryRun: this.leadRun }),
      ...(this.workerRole &&
        own === raw && {
          commentaryRun: this.workerRole.run,
          commentaryTask: this.workerRole.task,
          commentaryAttempt: this.workerRole.attempt
        }),
      seq: ++this.seq,
      ...(this.acpName ? { acpName: this.acpName } : {}),
      provider: this.provider
    };
    if (this.pendingUpdates) this.pendingUpdates.push(message);
    else this.publish(message);
    this.notify();
    return true;
  }

  private publish(message: ChatUpdate) {
    const store = this.storePost;
    const after = this.anchor;
    if (store && after && message.id) {
      const post = { ...message, id: message.id, after };
      this.updates.push(post);
      // Keep the arrival order. A missed write falls back to the answer's trail.
      this.writing = this.writing
        .then(async () => {
          await store(post);
          this.stored.add(post.id);
        })
        .catch(() => {});
    } else this.updates.push(message);
  }

  // Uuli's permission receipts stay separate from model text and the folded steps.
  decision(text: string) {
    this.decisions.push({ id: crypto.randomUUID(), text, ...this.stamp() });
    this.notify();
  }
  /**
   * The AI's stream so far: the text shown is the turn's (`turnText`), the same as the answer kept,
   * and only what `shownDraft` lets out of it.
   */
  private events: Record<string, unknown>[] = [];
  private started = performance.now();
  /** Tool calls by their id, with the arguments still arriving. */
  private calls = new Map<
    string,
    { step: Step; name: string; json: string; verb: Verb; connected?: boolean; teamStatus?: string }
  >();
  /** Which tool call each of Claude's content blocks is. */
  private blocks = new Map<number, string>();
  private memoryLines = 0;
  /** The AI's answer is in: its last sentence is finished too. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  private question: string;
  private say: Guardrail[] | null;
  /** Puts each held thing's words in for its stand-in as the answer streams (`gate/stand-ins.ts`). */
  private swap: ((text: string) => string) | null = null;
  private changed: () => void;

  /**
   * `say` is the never-say rules as they are now: a word from the question shown in a step must
   * pass them too, and with none (they could not be read) no word of it shows. `changed` hears of
   * batched changes at most once every 20 ms.
   */
  constructor(question: string, say: Guardrail[] | null, changed: () => void = () => {}) {
    this.question = question;
    this.say = say;
    this.changed = changed;
  }

  private images: NonNullable<ProgressView['images']> = [];
  addImage(image: NonNullable<ProgressView['images']>[number]) {
    // The same reference goes into history when this attempt finishes.
    image.position = this.stamp();
    this.images.push(image);
    this.notify();
  }

  /** The steps and the answer so far, for the page. */
  view(): ProgressView {
    // A shaped answer shows its answer field as it comes; else every text the AI has written.
    const raw =
      this.developer && this.provider === 'codex' && this.shapeJson
        ? this.shapeJson
        : this.shape && !this.developer
          ? this.shapedSoFar()
          : turnText(turnSteps(this.events));
    const draft = this.developer ? raw : shownDraft(raw);
    return {
      ...(this.images.length ? { images: [...this.images] } : {}),
      ...(this.contextReport ? { contextReport: this.contextReport } : {}),
      started: Math.round(performance.timeOrigin + this.started),
      ...(this.workApproval ? { workApproval: this.workApproval } : {}),
      ...(this.cardRevision ? { cardRevision: this.cardRevision } : {}),
      ...(this.fileRevision ? { fileRevision: this.fileRevision } : {}),
      ...(this.updates.length ? { updates: [...this.updates] } : {}),
      lastActivity: this.lastActivity,
      ...(this.followUps.length ? { followUps: [...this.followUps] } : {}),
      ...(this.decisions.length ? { decisions: [...this.decisions] } : {}),
      steps: this.steps.map((s) => ({ ...s })),
      draft: this.swap ? this.swap(draft) : draft,
      ms: this.now()
    };
  }

  /**
   * From now, the answer shows with each stand-in's words put in for the reader (the real words on
   * the user's own screen), and no stand-in shows half written.
   */
  swapping(swap: (text: string) => string): void {
    this.swap = swap;
  }

  /** The answer comes as a declared shape: only its answer field is shown (`ANSWER_SCHEMA`). */
  shaped(): void {
    this.shape = true;
  }

  /**
   * The answer field so far: Claude's from the structured answer's pieces, Codex's from its last
   * message, which is the shape's JSON.
   */
  private shapedSoFar(): string {
    if (this.shapeJson)
      return this.shapeJson.trimStart().startsWith('{') ? answerSoFar(this.shapeJson) : '';
    const texts = turnSteps(this.events).flatMap((s) => ('text' in s ? [s.text] : []));
    const last = texts.at(-1)?.trim() ?? '';
    return last.startsWith('{') ? answerSoFar(last) : '';
  }

  /** Before the question is read; the step ends when recall starts (`looking`). */
  reading(): void {
    this.safely(() => this.begin('read', 'Reading what you asked'));
  }

  /** Before recall. */
  looking(): void {
    this.safely(() => this.begin('memory', 'Looking through your memory'));
  }

  /** What recall found, as counts by kind. */
  found(r: Recalled): void {
    this.safely(() => {
      const step = this.last('memory');
      if (!step) return;
      const m = memoryWords(r);
      this.memoryLines = m.n;
      step.detail = m.words;
      this.close(step);
    });
  }

  /** A writing request: how many of their own passages it is read with. */
  voice(examples: number): void {
    this.safely(() => {
      const step = this.begin('voice', 'Reading how you write');
      if (examples)
        step.detail = `${examples} of your own ${examples === 1 ? 'passage' : 'passages'}`;
      this.close(step);
    });
  }

  /** Right before the AI is asked. */
  asking(cli: AgentCli, tools: boolean, model?: string, acpName?: string): void {
    this.safely(() => {
      this.provider = cli;
      this.acpName = cli === 'acp' ? acpName : undefined;
      const step = this.begin(
        'ask',
        `Asking ${activityName(cli, this.acpName)}${tools ? ', with your tools on' : ''}`
      );
      step.provider = cli;
      if (this.acpName) step.acpName = this.acpName;
      if (model) step.model = model;
    });
  }

  /** The AI gave no answer: the step it was on says so. */
  answered(ok: boolean): void {
    this.safely(() => {
      this.notify();
      if (ok) return;
      this.shapeJson = '';
      const step = this.steps.findLast((s) => s.end === undefined) ?? this.steps.at(-1);
      if (step) {
        step.failed = true;
        step.detail = 'no answer came back';
      }
    });
  }

  /** "Send now": the answer being made stops and starts again with what was added. */
  again(question: string, setup = false): void {
    this.safely(() => {
      this.blocked = false;
      this.images = [];
      if (!setup) {
        this.leadRun = undefined;
        this.workerRole = undefined;
      }
      this.developer = false;
      this.contextReport = undefined;
      this.question = question;
      this.endSteps(this.now());
      this.events = [];
      this.shapeJson = '';
      this.shapeBlock = -1;
      this.calls.clear();
      this.blocks.clear();
      this.close(
        this.begin(
          'read',
          setup ? 'Continuing with your new settings' : 'Starting again with what you added'
        )
      );
    });
  }

  /** One parsed line of the AI app's stream. */
  line(event: Record<string, unknown>): void {
    this.safely(() => {
      const type = typeof event.type === 'string' ? event.type : '';
      const report = this.contextReport;
      if (
        report &&
        (type === 'context.compacted' ||
          (type === 'system' && event.subtype === 'compact_boundary' && !event.parent_tool_use_id))
      ) {
        report.compacted = true;
        delete report.window;
        this.notify();
        return;
      }
      if (type === 'context.window') {
        const { used, limit } = event;
        if (
          report &&
          typeof used === 'number' &&
          Number.isSafeInteger(used) &&
          used >= 0 &&
          typeof limit === 'number' &&
          Number.isSafeInteger(limit) &&
          limit > 0
        ) {
          const window: NonNullable<typeof report.window> = { used, limit };
          // Only known numeric rows can enter a chat trail, even from an unexpected event.
          const rows = event.categories;
          if (rows && typeof rows === 'object') {
            const categories: ContextCounts = {};
            for (const key of Object.keys(contextLabels) as (keyof ContextCounts)[]) {
              const count = (rows as ContextCounts)[key];
              if (count && Number.isSafeInteger(count) && count > 0 && count <= limit)
                categories[key] = count;
            }
            if (Object.keys(categories).length) window.categories = categories;
          }
          const reserve = event.reserve;
          if (
            report.provider === 'claude' &&
            typeof reserve === 'number' &&
            Number.isSafeInteger(reserve) &&
            reserve > 0 &&
            reserve <= limit
          )
            window.reserve = reserve;
          report.window = window;
          this.notify();
        }
        return;
      }
      // Replace the preview with the completed message, even if the provider revised it.
      if (
        this.provider === 'codex' &&
        (type === 'turn.started' ||
          type === 'turn.completed' ||
          ((type === 'item.started' || type === 'item.completed') &&
            obj(event.item).type === 'agent_message'))
      )
        this.shapeJson = '';
      if (
        type === 'item.completed' &&
        obj(event.item).type === 'agent_message' &&
        obj(event.item).phase === 'commentary'
      ) {
        this.update(str(obj(event.item).text));
        return;
      }
      if (
        type === 'item.updated' &&
        ['agent_message', 'reasoning'].includes(str(obj(event.item).type))
      ) {
        this.lastActivity = this.now();
        if (obj(event.item).type === 'reasoning') this.thinking();
        else if (
          this.shape &&
          this.provider === 'codex' &&
          typeof event.delta === 'string' &&
          event.delta
        ) {
          this.shapeJson += event.delta;
          this.wrote();
        }
        return;
      }
      if (type === 'agy.stream') {
        const issue =
          event.reason === 'idle'
            ? 'Antigravity stream timed out'
            : 'Antigravity reported a stream error';
        this.begin('think', issue + (event.retrying ? ', retrying…' : ''));
        return;
      }
      // Thinking deltas are activity only. Never retain them in the transcript.
      if (type !== 'stream_event' || obj(obj(event.event).delta).type !== 'thinking_delta')
        this.events.push(event);
      if (type.startsWith('item.')) this.codex(type, event.item);
      else this.claude(type, event);
    });
  }

  /** Every step ended, and the line that sums them up. */
  finish(): Trail {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ms = this.now();
    this.endSteps(ms);
    return {
      ...(this.contextReport ? { contextReport: this.contextReport } : {}),
      ...(this.followUps.length ? { followUps: [...this.followUps] } : {}),
      ...(this.decisions.length ? { decisions: [...this.decisions] } : {}),
      ...(this.checkout ? { checkout: this.checkout } : {}),
      // Keep the exit status and path summary. Command text and output are live only.
      steps: this.steps.map((s) =>
        s.native ? { ...s, native: { paths: s.native.paths, exit: s.native.exit } } : { ...s }
      ),
      ms,
      ...(this.updates.length ? { updates: [...this.updates] } : {}),
      ...(this.blocked ? { blocked: true } : {}),
      ...(this.actions.length ? { teamActions: [...this.actions] } : {}),
      summary: this.summary()
    };
  }

  private endSteps(ms: number) {
    for (const { step } of this.calls.values()) {
      if (step.end !== undefined) continue;
      step.failed = true;
      step.detail ??= 'interrupted';
      delete step.done;
    }
    for (const step of this.steps) if (step.end === undefined) step.end = ms;
  }

  // Claude: `--output-format stream-json --verbose --include-partial-messages`.
  private claude(type: string, event: Record<string, unknown>): void {
    if (type === 'stream_event') {
      const ev = obj(event.event);
      const index = typeof ev.index === 'number' ? ev.index : -1;
      if (ev.type === 'message_start') {
        this.blocks.clear();
        this.shapeBlock = -1;
      } else if (ev.type === 'content_block_start') {
        const block = obj(ev.content_block);
        if (block.type === 'thinking' || block.type === 'redacted_thinking') this.thinking();
        else if (block.type === 'tool_use' && block.name === SHAPED_TOOL) {
          this.shapeBlock = index;
          this.wrote();
        } else if (block.type === 'tool_use' && typeof block.id === 'string') {
          this.blocks.set(index, block.id);
          this.toolStart(block.id, str(block.name), obj(block.input));
        }
      } else if (ev.type === 'content_block_delta') {
        const delta = obj(ev.delta);
        if (delta.type === 'thinking_delta' && str(delta.thinking)) {
          this.thinking();
          this.notify();
        } else if (delta.type === 'text_delta' && typeof delta.text === 'string') this.wrote();
        else if (
          delta.type === 'input_json_delta' &&
          typeof delta.partial_json === 'string' &&
          index === this.shapeBlock
        ) {
          this.shapeJson += delta.partial_json;
          this.wrote();
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const call = this.calls.get(this.blocks.get(index) ?? '');
          if (call) call.json += delta.partial_json;
        }
      } else if (ev.type === 'content_block_stop') {
        const call = this.calls.get(this.blocks.get(index) ?? '');
        if (call && call.json) {
          const input = parseJson(call.json);
          if (input) this.label(call, input);
        }
      }
      return;
    }
    const content = obj(event.message).content;
    if (!Array.isArray(content)) return;
    for (const c of content.map(obj)) {
      // A whole text block, when the stream gave no pieces of it.
      if (type === 'assistant' && c.type === 'text') this.wrote();
      // The whole tool call, arguments included, once its block is complete.
      // The whole structured answer, when the stream gave no pieces of it.
      if (type === 'assistant' && c.type === 'tool_use' && c.name === SHAPED_TOOL) {
        this.shapeJson = JSON.stringify(obj(c.input));
        this.wrote();
        continue;
      }
      if (type === 'assistant' && c.type === 'tool_use' && typeof c.id === 'string') {
        const call = this.calls.get(c.id);
        if (call) this.label(call, obj(c.input));
        else this.toolStart(c.id, str(c.name), obj(c.input));
      }
      if (type === 'user' && c.type === 'tool_result' && typeof c.tool_use_id === 'string')
        this.toolEnd(
          c.tool_use_id,
          c.content,
          c.is_error === true,
          obj(event.tool_use_result)._meta
        );
    }
  }

  // Codex item boundaries also work for clients that only send complete messages.
  private codex(type: string, value: unknown): void {
    const item = obj(value);
    const id = str(item.id);
    const activity = str(item.type);
    const labels = codexSteps.get(activity);
    if (labels) {
      const key = activity + ':' + id;
      let call = this.calls.get(key);
      if (!call) {
        const step = this.begin('tool', labels[0], false);
        call = { step, name: activity, json: '', verb: 'use' };
        this.calls.set(key, call);
      }
      if (type === 'item.completed' && call.step.end === undefined) {
        const failed = item.status === 'failed' || item.status === 'interrupted';
        const finished = failed
          ? activity === 'image_generation'
            ? 'Could not load the image'
            : 'Helper agent stopped'
          : labels[1];
        call.step.text = finished;
        if (!failed && activity !== 'sleep') call.step.done = finished.toLowerCase();
        this.toolEnd(key, undefined, failed);
      }
      return;
    }
    if (type === 'item.started' || type === 'item.updated') {
      if (item.type === 'reasoning') this.thinking();
      else if (item.type === 'mcp_tool_call' && !this.calls.has(id))
        this.toolStart(id, `mcp__${str(item.server)}__${str(item.tool)}`, obj(item.arguments));
      else if (item.type === 'web_search' && !this.calls.has(id)) this.search(id, item.query);
      else if (item.type === 'command_execution' && !this.calls.has(id)) this.command(id);
      else if (item.type === 'file_change' && !this.calls.has(id)) this.toolStart(id, 'Edit', {});
      return;
    }
    if (type !== 'item.completed') return;
    if (item.type === 'reasoning') this.thinking();
    else if (item.type === 'agent_message' && typeof item.text === 'string') this.wrote();
    else if (item.type === 'mcp_tool_call') {
      if (!this.calls.has(id))
        this.toolStart(id, `mcp__${str(item.server)}__${str(item.tool)}`, obj(item.arguments));
      const result = obj(item.result);
      this.toolEnd(
        id,
        result.content ?? result.structured_content,
        !!item.error ||
          item.status === 'failed' ||
          result.is_error === true ||
          result.isError === true,
        result._meta
      );
    } else if (item.type === 'web_search') {
      if (!this.calls.has(id)) this.search(id, item.query);
      this.toolEnd(id, undefined, !!item.error || item.status === 'failed');
    } else if (item.type === 'file_change') {
      if (!this.calls.has(id)) this.toolStart(id, 'Edit', {});
      this.toolEnd(id, undefined, item.status !== 'completed');
    } else if (item.type === 'command_execution') {
      if (!this.calls.has(id)) this.command(id);
      const code = item.exit_code;
      this.toolEnd(
        id,
        undefined,
        item.status === 'failed' || (typeof code === 'number' && code !== 0)
      );
    }
  }

  private thinking(): void {
    const last = this.steps.at(-1);
    if (last?.kind === 'think' && last.text === 'Thinking it over' && last.end === undefined)
      return;
    this.begin('think', 'Thinking it over');
  }

  /** The AI wrote: its text is read from the stream itself (`view`). */
  private wrote(): void {
    const last = this.steps.at(-1);
    if (last?.kind !== 'write' || last.end !== undefined) this.begin('write', 'Writing the answer');
    else this.notify();
  }

  private toolStart(id: string, name: string, input: Record<string, unknown>): void {
    const said = toolWords(name, input, this.quote);
    const step = this.begin(said.kind, said.text, false);
    step.done = said.done;
    this.calls.set(id, {
      step,
      name,
      json: '',
      verb: said.verb,
      teamStatus: parentStatus(step.kind, name, input.action)
    });
    if (this.developer) {
      const detail = nativeInput(name, input);
      if (detail) this.nativeStep(id, detail);
    }
  }

  private search(id: string, query: unknown): void {
    const q = typeof query === 'string' ? this.quote(query) : null;
    const step = this.begin(
      'search',
      q ? `Searching the web for “${q}”` : 'Searching the web',
      false
    );
    step.done = 'searched the web';
    this.calls.set(id, { step, name: 'web_search', json: '', verb: 'search' });
  }

  private command(id: string): void {
    const step = this.begin('command', 'Running a command', false);
    step.done = 'ran a command';
    this.calls.set(id, { step, name: 'command', json: '', verb: 'use' });
  }

  /** The tool call's words once its arguments are known. */
  private label(
    call: { step: Step; name: string; verb: Verb; teamStatus?: string },
    input: Record<string, unknown>
  ) {
    const said = toolWords(call.name, input, this.quote);
    call.step.text = said.text;
    call.step.done = said.done;
    call.verb = said.verb;
    call.teamStatus = parentStatus(call.step.kind, call.name, input.action);
    this.notify();
  }

  private toolEnd(id: string, content: unknown, failed: boolean, meta?: unknown): void {
    const call = this.calls.get(id);
    if (!call || call.step.end !== undefined) return;
    const binding = this.linked.get(call.step);
    if (binding && this.actions.length < 100) {
      const label = call.teamStatus ?? parentStatus(call.step.kind);
      const last = this.actions.at(-1);
      // A burst of similar commands is one activity, not dozens of posts.
      if (
        label !== 'Using a tool' &&
        (!last || last.label !== label || last.run !== binding.run || last.task !== binding.task)
      )
        this.actions.push({ ...binding, id: crypto.randomUUID(), at: Date.now(), label });
    }
    // Claude can flatten MCP content to text; Codex also gives the tool result's metadata.
    const prefix = `mcp__${LIVE_SERVER}__`;
    const name = call.name.startsWith(prefix) ? call.name.slice(prefix.length) : '';
    const tool = LIVE_TOOLS[name as LiveTool];
    const outcome = obj(meta)['uuli/outcome'];
    const receipt = Array.isArray(content) ? obj(content.at(-1)).text : content;
    if (this.developer && name === 'folder_settings' && call.connected) {
      const detail = cliResult(receipt);
      if (detail) this.nativeStep(id, detail);
    }
    if (this.developer && shellTool(call.name) && typeof receipt === 'string')
      this.nativeStep(id, { output: outputTail(receipt) });
    const hasReceipt = (text: string) =>
      receipt === text || (typeof receipt === 'string' && receipt.endsWith('\n' + text));
    const waiting =
      tool && tool.does !== 'read' && (outcome === 'waiting' || hasReceipt(APPROVAL_RECEIPT));
    const web = name === 'search_web';
    const reason = web ? obj(meta)['uuli/webFailure'] : undefined;
    const webDetail = !web
      ? undefined
      : reason === 'cancelled'
        ? 'search cancelled'
        : reason === 'unverified'
          ? 'no verified result'
          : reason === 'timeout' || receipt === WEB_TIMEOUT
            ? 'timed out'
            : reason === 'limit' || receipt === WEB_LIMIT
              ? 'search limit reached'
              : undefined;
    const unconfirmed =
      FILE_CHANGES.has(name) && outcome !== 'applied' && !hasReceipt(FILE_RECEIPT);
    if ((name === 'spawn_worker' || name === 'message_worker') && hasReceipt(HANDOFF_RECEIPT)) {
      call.step.text = 'Prepared team proposal';
      call.step.done = 'prepared team proposal';
    } else if (waiting) {
      call.step.text = FILE_CHANGES.has(name)
        ? 'Asked for your approval'
        : 'Waiting for your approval';
      call.step.done = 'asked for your approval';
    } else if (failed || (tool && outcome === 'failed') || webDetail || unconfirmed) {
      call.step.failed = true;
      call.step.detail =
        webDetail ?? (unconfirmed && !failed ? 'no file change confirmed' : 'did not work');
      if (unconfirmed) delete call.step.done;
    } else {
      const found = ['search', 'check', 'read'].includes(call.verb) ? countWords(content) : null;
      if (found) call.step.detail = found;
    }
    this.close(call.step);
  }

  /** The user's own words from their question, when every word is theirs and no rule holds them. */
  private quote = (text: string): string | null => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t || t.length > 60 || !this.say) return null;
    const words = t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length || words.length > 8) return null;
    const asked = new Set(this.question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    if (!words.every((w) => asked.has(w))) return null;
    return decideText({ text: t }, this.say).action === 'keep' ? t : null;
  };

  /** A new step. Uuli's own steps and the AI's thinking and writing end when the next begins. */
  private begin(kind: Step['kind'], text: string, endsOthers = true): Step {
    const at = this.now();
    if (endsOthers)
      for (const s of this.steps) if (s.end === undefined && !this.isOpenCall(s)) s.end = at;
    if (!endsOthers)
      for (const s of this.steps)
        if (s.end === undefined && ['ask', 'think', 'write'].includes(s.kind)) s.end = at;
    const step: Step = { kind, text, at };
    const binding = this.workerRole ?? (this.leadRun && { run: this.leadRun });
    if (binding && !endsOthers) this.linked.set(step, binding);
    this.steps.push(step);
    this.notify();
    return step;
  }

  private isOpenCall(s: Step): boolean {
    for (const c of this.calls.values()) if (c.step === s) return true;
    return false;
  }

  private close(step: Step): void {
    if (step.end === undefined) step.end = this.now();
    this.notify();
  }

  private last(kind: Step['kind']): Step | undefined {
    return this.steps.findLast((s) => s.kind === kind);
  }

  private summary(): string {
    const parts: string[] = [];
    for (const s of this.steps)
      if (s.done && !s.failed && !parts.includes(s.done)) parts.push(s.done);
    if (this.memoryLines)
      parts.push(
        `read ${this.memoryLines} ${this.memoryLines === 1 ? 'thing' : 'things'} in memory`
      );
    if (!parts.length) return 'Answered';
    const said =
      parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
    return said[0].toUpperCase() + said.slice(1);
  }

  private now(): number {
    return Math.round(performance.now() - this.started);
  }

  private notify(): void {
    this.lastActivity = this.now();
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.changed();
      } catch (e) {
        console.error('uuli: a chat could not show its progress', e);
      }
    }, EVERY_MS);
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.error('uuli: a chat step could not be read', e);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The answer as it is written

/** What of the AI's text so far shows: all of it, as the answer is kept, but a bracketed tool name. */
export function shownDraft(raw: string): string {
  return tidy(raw);
}

/** Without tool names, and no run of blank lines. */
const tidy = (text: string) =>
  text
    .replace(TOOL_TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();

// ---------------------------------------------------------------------------------------------
// What recall found, as counts

const KINDS: [test: (cite: string, text: string) => boolean, one: string, many: string][] = [
  [(c) => /^(ahead:keeper|keeper|list):/.test(c), 'list item', 'list items'],
  [(c, t) => isPassage(c) && /^\[?(Message|Chat alert)\b/.test(t), 'message', 'messages'],
  [(c, t) => isPassage(c) && /^\[?Calendar\b/.test(t), 'calendar event', 'calendar events'],
  [(c, t) => isPassage(c) && /^\[?Document\b/.test(t), 'document', 'documents'],
  [(c, t) => isPassage(c) && /^\[?(Page|Search)\b/.test(t), 'page or search', 'pages and searches'],
  [(c, t) => isPassage(c) && /^\[?Commit\b/.test(t), 'commit', 'commits'],
  [(c, t) => isPassage(c) && /^\[?AI prompt\b/.test(t), 'AI prompt', 'AI prompts'],
  [(c, t) => isPassage(c) && /^\[?Saved thought\b/.test(t), 'saved thought', 'saved thoughts'],
  [(c) => isPassage(c), 'passage', 'passages'],
  [(c) => c.startsWith('cares:'), 'thing that matters to you', 'things that matter to you'],
  [
    (c) => c.startsWith('bucket:') && !c.endsWith(':address'),
    'part of your life',
    'parts of your life'
  ],
  [(c) => c.startsWith('person:'), 'person', 'people'],
  [(c) => c === 'day' || c.startsWith('moment:'), 'line from your day', 'lines from your day'],
  [(c) => c === 'apps', 'line of app time', 'lines of app time'],
  [(c) => c.startsWith('topic:'), 'topic', 'topics'],
  [(c) => /^(thing|node):/.test(c), 'related memory', 'related memories']
];

const isPassage = (c: string) => c.startsWith('passage:') || c.startsWith('ahead:passage:');

/** What recall found for the question, as counts by kind: "3 list items, 2 messages and 1 calendar event". */
export function memoryWords(r: Recalled): { n: number; words?: string } {
  const counts = new Map<string, { one: string; many: string; n: number }>();
  const add = (one: string, many: string) => {
    const c = counts.get(one) ?? { one, many, n: 0 };
    c.n++;
    counts.set(one, c);
  };
  let n = 0;
  for (const e of r.evidence) {
    if (e.cite.startsWith('told:') || e.cite.startsWith('claim:')) {
      n++;
      if (e.cite.startsWith('told:')) add('thing you told Uuli', 'things you told Uuli');
      else add('thing Uuli believes', 'things Uuli believes');
      continue;
    }
    const kind = KINDS.find(([test]) => test(e.cite, e.text));
    if (!kind) continue;
    n++;
    add(kind[1], kind[2]);
  }
  const all = [...counts.values()].sort((a, b) => b.n - a.n);
  if (!all.length) return { n: 0 };
  const shown = all.slice(0, 4).map((c) => `${c.n} ${c.n === 1 ? c.one : c.many}`);
  const rest = all.slice(4).reduce((s, c) => s + c.n, 0);
  if (rest) shown.push(`${rest} more`);
  const words =
    shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
  return { n, words };
}

// ---------------------------------------------------------------------------------------------
// A tool call in plain words

type Verb = 'search' | 'check' | 'read' | 'add' | 'draft' | 'send' | 'remove' | 'change' | 'use';

const VERBS: [Verb, RegExp][] = [
  ['search', /^(search|find|query|lookup)$/],
  ['read', /^(read|open|download|fetch)$/],
  ['check', /^(list|get|view|show|check|describe|count|stats|status|freebusy)$/],
  ['add', /^(create|add|insert|new|schedule|import|append|capture|upload|copy)$/],
  ['draft', /^(draft|compose)$/],
  ['send', /^(send|reply|forward|post|share|publish)$/],
  ['remove', /^(delete|remove|trash|archive|cancel|forget)$/],
  ['change', /^(update|edit|modify|manage|set|move|rename|patch|batch|mark|complete|close)$/]
];

const SERVICES: Record<string, string> = {
  gmail: 'Gmail',
  github: 'GitHub',
  gcal: 'Google Calendar',
  'google calendar': 'Google Calendar',
  'google drive': 'Google Drive',
  'google docs': 'Google Docs',
  slack: 'Slack',
  todoist: 'Todoist',
  notion: 'Notion',
  linear: 'Linear'
};

/** What a tool's name says it works on, when its server holds several things. */
const AREAS: [RegExp, string, RegExp][] = [
  [/calendar|event|freebusy|focus_time|out_of_office/i, 'calendar', /calendar/i],
  [/gmail|e?mail|inbox/i, 'email', /mail/i],
  [/drive/i, 'Drive', /drive/i],
  [/spreadsheet|sheet/i, 'Sheets', /sheet/i],
  [/slides|presentation/i, 'Slides', /slides/i]
];

/** The service's own name, from the MCP server's name in the user's settings. */
function serviceName(server: string): string {
  const s = server
    .replace(/^claude_ai_/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  const known = SERVICES[s.toLowerCase()];
  if (known) return known;
  return s === s.toLowerCase() ? s.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : s;
}

const DATE_KEY =
  /^(time_?min|time_?max|start|end|start_?time|end_?time|start_?date|end_?date|date|day|from|to|after|before|since|until|due|due_?date|datetime|date_?time)$/i;
const TITLE_KEY = /^(title|summary|subject|name|content)$/i;
const QUERY_KEY = /^(query|q|search|keywords|text)$/i;

/** The plain dates a tool was given ("Dec 5 to 7"), never anything else it was given. */
function datesIn(input: Record<string, unknown>): string | null {
  const days: Date[] = [];
  const walk = (v: Record<string, unknown>, depth: number, inDate: boolean) => {
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && (inDate || DATE_KEY.test(k))) {
        const m = /^(\d{4})-(\d{2})-(\d{2})(T00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d\d:?\d\d)?$)?/.exec(
          x
        );
        if (!m) continue;
        const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        // An end at midnight is the day before it, as calendars mean it.
        if (m[4] && /max|end|before|until|to/i.test(k)) d.setDate(d.getDate() - 1);
        days.push(d);
      } else if (x && typeof x === 'object' && !Array.isArray(x) && depth < 2)
        walk(x as Record<string, unknown>, depth + 1, DATE_KEY.test(k));
    }
  };
  walk(input, 0, false);
  if (!days.length) return null;
  days.sort((a, b) => a.getTime() - b.getTime());
  const [first, last] = [days[0], days.at(-1)!];
  const day = (d: Date) => `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  if (last <= first) return day(first);
  if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear())
    return `${day(first)} to ${last.getDate()}`;
  return `${day(first)} to ${day(last)}`;
}

const stringAt = (input: Record<string, unknown>, key: RegExp): string | null => {
  for (const [k, v] of Object.entries(input)) if (key.test(k) && typeof v === 'string') return v;
  return null;
};

/**
 * One of Uuli's own read tools in plain words (`live/server.ts`). A file or folder is named only by
 * its last part, and only when the user's own question names it; a search's words likewise.
 */
function liveWords(
  tool: string,
  input: Record<string, unknown>,
  quote: (text: string) => string | null
): { kind: Step['kind']; text: string; done: string; verb: Verb } {
  const kind: Step['kind'] = 'tool';
  const path = typeof input.path === 'string' ? input.path : null;
  const last = path ? path.replace(/\/+$/, '').split('/').at(-1) || null : null;
  const named = last ? quote(last) : null;
  const words = stringAt(input, /^(query|words)$/i);
  const asked = words ? quote(words) : null;
  const dates = datesIn(input);
  switch (tool) {
    case 'folder_settings':
      return {
        kind,
        text: 'Checking folder settings',
        done: 'checked folder settings',
        verb: 'use'
      };
    case 'archive_chat':
      return {
        kind,
        text: 'Requesting chat archiving',
        done: 'requested chat archiving',
        verb: 'use'
      };
    case 'delete_chat':
      return {
        kind,
        text: 'Requesting chat deletion',
        done: 'requested chat deletion',
        verb: 'use'
      };
    case 'start_chats':
      return { kind, text: 'Preparing chats', done: 'requested separate chats', verb: 'use' };
    case 'open_application':
      return { kind, text: 'Opening an app', done: 'requested an app', verb: 'use' };
    case 'request_permission':
      return {
        kind,
        text: 'Preparing a permission button',
        done: 'suggested a permission',
        verb: 'use'
      };
    case 'ask_question':
      return { kind, text: 'Asking a question', done: 'asked a question', verb: 'use' };
    case 'show_image':
      return { kind, text: 'Adding an image', done: 'added an image', verb: 'use' };
    case 'share_update':
      return { kind, text: 'Sharing an update', done: 'shared an update', verb: 'use' };
    case 'list_folder':
      return {
        kind,
        verb: 'check',
        text: `Listing ${named ? `“${named}”` : 'a folder'}`,
        done: 'listed a folder'
      };
    case 'read_file':
      return {
        kind,
        verb: 'read',
        text: `Opening ${named ? `“${named}”` : 'a file'}`,
        done: 'opened a file'
      };
    case 'list_skills':
      return { kind, text: 'Finding your skills', done: 'listed your skills', verb: 'check' };
    case 'inspect_window':
      return { kind, text: 'Reading a Mac window', done: 'read a Mac window', verb: 'read' };
    case 'use_control':
      return { kind, text: MAC_CONTROL, done: 'used a Mac control', verb: 'use' };
    case 'run_skill':
      return { kind, text: 'Running a skill script', done: 'ran a skill script', verb: 'use' };
    case 'use_skill':
      return { kind, text: 'Reading a skill', done: 'read a skill', verb: 'read' };
    case 'search_files':
      return {
        kind,
        verb: 'search',
        text: `Searching your files${asked ? ` for “${asked}”` : ''}`,
        done: 'searched your files'
      };
    case 'repo_history':
      return {
        kind,
        verb: 'check',
        text: `Reading ${named ? `“${named}”'s` : "a repo's"} history`,
        done: "read a repo's history"
      };
    case 'list_ai_sessions':
      return {
        kind,
        verb: 'check',
        text: 'Listing your AI sessions',
        done: 'listed your AI sessions'
      };
    case 'search_ai_sessions':
      return {
        kind,
        verb: 'search',
        text: `Searching your AI sessions${asked ? ` for “${asked}”` : ''}`,
        done: 'searched your AI sessions'
      };
    case 'read_ai_session':
      return { kind, verb: 'read', text: 'Reading an AI session', done: 'read an AI session' };
    case 'read_calendar':
      return {
        kind,
        verb: 'check',
        text: `Reading your calendar${dates ? `, ${dates}` : ''}`,
        done: 'read your calendar'
      };
    case 'search_messages':
      return {
        kind,
        verb: 'search',
        text: `Searching your messages${asked ? ` for “${asked}”` : ''}`,
        done: 'searched your messages'
      };
    case 'search_mail':
      return {
        kind,
        verb: 'search',
        text: `Searching your mail${asked ? ` for “${asked}”` : ''}`,
        done: 'searched your mail'
      };
    case 'read_text':
      return {
        kind,
        verb: 'read',
        text: 'Reading one whole text Uuli keeps',
        done: 'read one whole text'
      };
    // docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md
    case 'search_web':
      return { kind, verb: 'search', text: 'Searching the web', done: 'searched the web' };
    case 'read_page':
      return { kind, verb: 'read', text: 'Checking a web page', done: 'checked a web page' };
    // docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md
    case 'search_history':
      return {
        kind,
        verb: 'search',
        text: `Searching your browser history${asked ? ` for “${asked}”` : ''}`,
        done: 'searched your browser history'
      };
    // The write tools (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md).
    case 'edit_file':
    case 'write_file':
      return {
        kind,
        verb: 'change',
        text: `Changing ${named ? `“${named}”` : 'a file'}`,
        done: 'changed a file'
      };
    case 'delete_file':
      return {
        kind,
        verb: 'remove',
        text: `Deleting ${named ? `“${named}”` : 'a file'}`,
        done: 'deleted a file'
      };
    case 'move_file':
      return { kind, verb: 'change', text: 'Moving a file', done: 'moved a file' };
    case 'design_file':
      return {
        kind,
        verb: 'draft',
        text: 'Designing and checking a file',
        done: 'checked a file design'
      };
    case 'finish_file':
      return {
        kind,
        verb: 'draft',
        text: named ? `Making “${named}”` : 'Making a file',
        done: 'made a file'
      };
    case 'make_document':
      return {
        kind,
        verb: 'draft',
        text: `Making ${named ? `“${named}”` : 'a document'}`,
        done: 'made a document'
      };
    case 'make_spreadsheet':
      return {
        kind,
        verb: 'draft',
        text: `Making ${named ? `“${named}”` : 'a spreadsheet'}`,
        done: 'made a spreadsheet'
      };
    case 'convert_image':
      return { kind, verb: 'change', text: 'Changing an image', done: 'changed an image' };
    case 'combine_pdf':
      return {
        kind,
        verb: 'draft',
        text: 'Putting PDF pages together',
        done: 'made a PDF from pages'
      };
    case 'work_session':
    case 'offer_work_session':
      return {
        kind,
        verb: 'check',
        text: 'Checking work session access',
        done: 'checked work session access'
      };
    case 'list_checks':
      return {
        kind,
        verb: 'check',
        text: "Looking at the repo's checks",
        done: 'looked at the checks'
      };
    case 'load_uuli_tools':
      return { kind, verb: 'use', text: 'Finding the right tool', done: 'found the right tool' };
    case 'connection_tools':
      return {
        kind,
        verb: 'check',
        text: 'Looking up tools in a connected app',
        done: 'looked up tools in a connected app'
      };
    case 'connection_call':
      return {
        kind,
        verb: 'use',
        text: 'Using a connected app',
        done: 'used a connected app'
      };
    case 'read_service':
      return {
        kind,
        verb: 'use',
        text: 'Reading a connected service',
        done: 'checked a connected service'
      };
    case 'dev_server':
      if (input.action === 'lease')
        return {
          kind,
          verb: 'use',
          text: 'Reserving a local preview port',
          done: 'reserved a local preview port'
        };
      if (input.action === 'inspect')
        return {
          kind,
          verb: 'use',
          text: 'Inspecting the local preview',
          done: 'inspected the local preview'
        };
      return {
        kind,
        verb: 'use',
        text: 'Managing the local preview',
        done: 'checked the local preview'
      };
    case 'pull_request':
      if (input.action === 'plan')
        return {
          kind,
          verb: 'use',
          text: 'Updating the pull request plan',
          done: 'updated the pull request plan'
        };
      if (input.action === 'fetch')
        return {
          kind,
          verb: 'use',
          text: 'Fetching a GitHub revision',
          done: 'fetched a GitHub revision'
        };
      if (['branches', 'remote_status', 'open_pulls', 'resolve'].includes(String(input.action)))
        return {
          kind,
          verb: 'use',
          text: 'Checking the GitHub repository',
          done: 'checked the GitHub repository'
        };
      return {
        kind,
        verb: 'use',
        text: 'Checking the GitHub pull request',
        done: 'checked the pull request'
      };
    case 'request_mac_command':
      return {
        kind,
        verb: 'use',
        text: 'Requesting one Mac command',
        done: 'requested one Mac command'
      };
    case 'inspect_git':
      return { kind, verb: 'use', text: 'Inspecting Git', done: 'inspected Git' };
    case 'run_check':
    case 'run_command':
      return {
        kind,
        verb: 'use',
        text:
          tool === 'run_check' ? 'Running a check, in the box' : 'Running a command, in the box',
        done: tool === 'run_check' ? 'ran a check' : 'ran a command'
      };
    case 'commit':
      return { kind, verb: 'change', text: 'Committing, no push', done: 'made a commit' };
    // The calendar tools (docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md).
    case 'add_event':
      return {
        kind,
        verb: 'change',
        text: 'Adding to your calendar',
        done: 'added to your calendar'
      };
    case 'move_event':
      return { kind, verb: 'change', text: 'Moving an event', done: 'moved an event' };
    case 'rename_event':
      return { kind, verb: 'change', text: 'Renaming an event', done: 'renamed an event' };
    case 'remove_event':
      return {
        kind,
        verb: 'remove',
        text: 'Taking an event off your calendar',
        done: 'took an event off your calendar'
      };
    default:
      return {
        kind,
        verb: 'search',
        text: 'Searching what Uuli knows',
        done: 'searched what Uuli knows'
      };
  }
}

/**
 * A tool call in plain words, from its name and the arguments the AI gave it. Only plain dates
 * show from the arguments, and a title or a search only when `quote` finds it in the user's own
 * question. A tool Uuli cannot read is named by its service and its own name.
 */
export function toolWords(
  name: string,
  input: Record<string, unknown>,
  quote: (text: string) => string | null
): { kind: Step['kind']; text: string; done: string; verb: Verb } {
  if (name === 'Edit' || name === 'Write')
    return {
      kind: 'write',
      text: 'Editing project files',
      done: 'edited project files',
      verb: 'use'
    };
  if (shellTool(name))
    return { kind: 'command', text: 'Running a command', done: 'ran a command', verb: 'use' };
  if (name === 'Read' || name === 'Glob' || name === 'Grep')
    return {
      kind: 'tool',
      text: 'Checking project files',
      done: 'checked project files',
      verb: 'read'
    };
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  const server = m ? m[1] : '';
  const tool = m ? m[2] : name;
  if (name === 'mcp__uuli-transfer__upload_to_linear')
    return { kind: 'tool', verb: 'send', text: 'Uploading to Linear', done: 'uploaded to Linear' };
  if (server === LIVE_SERVER || server === LOOKUP_SERVER) return liveWords(tool, input, quote);
  const own = server ? serviceName(server) : '';
  const area = AREAS.find(([t, , has]) => t.test(tool) && !has.test(own));
  const what = area ? `your ${area[1]}` : own ? `your ${own}` : 'a tool';
  const tokens = tool
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  const action = stringAt(input, /^(action|operation|mode)$/i)?.toLowerCase();
  const verbOf = (w: string) => VERBS.find(([, re]) => re.test(w))?.[0];
  const verb: Verb = (action && verbOf(action)) || tokens.map(verbOf).find(Boolean) || 'use';
  const dates = datesIn(input);
  const titleText = stringAt(input, TITLE_KEY);
  const title = titleText ? quote(titleText) : null;
  const queryText = stringAt(input, QUERY_KEY);
  const query = queryText ? quote(queryText) : null;
  const kind: Step['kind'] = 'tool';
  switch (verb) {
    case 'search':
      return {
        kind,
        verb,
        text: `Searching ${what}${query ? ` for “${query}”` : dates ? ` for ${dates}` : ''}`,
        done: `searched ${what}`
      };
    case 'check':
      return {
        kind,
        verb,
        text: `Checking ${what}${dates ? ` for ${dates}` : ''}`,
        done: `checked ${what}`
      };
    case 'read':
      return { kind, verb, text: `Reading from ${what}`, done: `read from ${what}` };
    case 'add':
      return {
        kind,
        verb,
        text: `Adding ${title ? `“${title}”` : 'something'} to ${what}${dates ? ` on ${dates}` : ''}`,
        done: `added to ${what}`
      };
    case 'draft':
      return { kind, verb, text: `Writing a draft in ${what}`, done: `wrote a draft in ${what}` };
    case 'send':
      return { kind, verb, text: `Sending through ${what}`, done: `sent through ${what}` };
    case 'remove':
      return {
        kind,
        verb,
        text: `Removing ${title ? `“${title}”` : 'something'} from ${what}`,
        done: `removed something from ${what}`
      };
    case 'change':
      return {
        kind,
        verb,
        text: `Changing ${title ? `“${title}”` : 'something'} in ${what}${dates ? ` for ${dates}` : ''}`,
        done: `changed something in ${what}`
      };
    default:
      return {
        kind,
        verb,
        text: `Using ${own || 'a tool'}: ${tokens.join(' ') || 'a tool'}`,
        done: `used ${own || 'a tool'}`
      };
  }
}

const NOUNS = new Set([
  'events',
  'items',
  'messages',
  'threads',
  'emails',
  'files',
  'tasks',
  'results',
  'recordings',
  'documents',
  'pages',
  'issues',
  'comments',
  'contacts',
  'calendars',
  'labels',
  'rows',
  'records',
  'notes',
  'projects',
  'channels'
]);

/**
 * How many things a tool gave back, counted, never read: "6 events", "nothing found". Null when
 * its answer is not a list Uuli can count.
 */
export function countWords(content: unknown): string | null {
  const texts =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((b) => {
            const block = obj(b);
            return block.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
          })
        : [];
  const value: unknown =
    texts.length === 1
      ? parseJson(texts[0], true)
      : content && typeof content === 'object' && !Array.isArray(content)
        ? content
        : null;
  let n: number | null = null;
  let noun = 'results';
  if (Array.isArray(value)) n = value.length;
  else if (value && typeof value === 'object') {
    const lists = Object.entries(value).filter(([, v]) => Array.isArray(v)) as [
      string,
      unknown[]
    ][];
    const named = lists.find(([k]) => NOUNS.has(k.toLowerCase()));
    const pick = named ?? (lists.length === 1 ? lists[0] : null);
    if (pick) {
      n = pick[1].length;
      if (NOUNS.has(pick[0].toLowerCase())) noun = pick[0].toLowerCase();
    }
  }
  if (n === null) return null;
  if (n === 0) return 'nothing found';
  return `${n} ${n === 1 ? noun.replace(/s$/, '') : noun}`;
}

// ---------------------------------------------------------------------------------------------

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseJson(text: string, any: true): unknown;
function parseJson(text: string): Record<string, unknown> | null;
function parseJson(text: string, any = false): unknown {
  try {
    const v: unknown = JSON.parse(text);
    return any ? v : v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
