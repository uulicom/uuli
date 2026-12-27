// A browser subscription never owns a worker. Progress messages are complete,
// replaceable views. Replaying one never appends the same token a second time.
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { lstat, mkdir, rename, writeFile, readFile, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { record } from '../diagnostics.ts';
import { uuliHome } from '@uuli/memory';

const maximum = 5000;
// A huge tool transcript must not multiply by 5000 in RAM. The newest
// snapshot always survives overflow, even if it exceeds the delta budget.
const maxBytes = 4 * 1024 * 1024;
const active = new Set<string>();
export const supervisedWork = () => active.size > 0;
type Undo = { prefix: number; suffix: number; old: string };
function difference(a: string, b: string): Undo {
  let prefix = 0,
    suffix = 0;
  const n = Math.min(a.length, b.length);
  while (prefix < n && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
  while (
    suffix < n - prefix &&
    a.charCodeAt(a.length - suffix - 1) === b.charCodeAt(b.length - suffix - 1)
  )
    suffix++;
  // Detach slices from long transcripts so V8 cannot retain 5,000 whole views.
  // Keep UTF-16 units intact even when the boundary splits a surrogate pair.
  const old = a.slice(prefix, a.length - suffix);
  return {
    prefix,
    suffix,
    old: old.length > 12 ? Buffer.from(old, 'utf16le').toString('utf16le') : old
  };
}
function reverse(value: string, event: Undo) {
  return value.slice(0, event.prefix) + event.old + value.slice(value.length - event.suffix);
}
let prepared: Promise<string> | undefined;
// Each run uses a fresh memory-only key. Remove orphaned, unreadable
// checkpoints from a previous core crash. Stay inside Uuli's data folder.
async function prepare(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw Error('Invalid checkpoint directory.');
  for (const file of await readdir(dir)) {
    if (/^[a-f0-9-]{36}\.(?:ring|tmp)$/.test(file)) await unlink(join(dir, file)).catch(() => {});
  }
  return dir;
}

export class SessionSupervisor<T> {
  readonly run = randomUUID();
  private readonly key = randomBytes(32);
  private seq = 0;
  private latest = '';
  private undo: Undo[] = [];
  private bytes = 0;
  private file?: string;
  private wrote = 0;
  private closed = false;
  private pending?: Promise<void>;
  private timer: ReturnType<typeof setInterval>;
  constructor() {
    active.add(this.run);
    this.timer = setInterval(() => void this.checkpoint(), 15000);
    this.timer.unref();
  }
  get cursor() {
    return this.run + '.' + this.seq;
  }
  get size() {
    return this.latest ? this.undo.length + 1 : 0;
  }
  publish(view: T) {
    if (this.closed) return this.cursor;
    const value = JSON.stringify(view);
    if (this.latest) {
      const change = difference(this.latest, value);
      this.undo.push(change);
      this.bytes += change.old.length * 2;
      while (this.undo.length >= maximum || this.bytes > maxBytes)
        this.bytes -= this.undo.shift()!.old.length * 2;
    }
    this.seq++;
    this.latest = value;
    return this.cursor;
  }
  // Coalesce long gaps to the latest complete view. A new document can have
  // the last event id but no rendered state and still needs this snapshot.
  replay(lastEventSeq?: string) {
    if (!this.latest) return [];
    const [run, n] = lastEventSeq?.split('.') ?? [];
    const last = Number(n);
    const gap = this.seq - last;
    const count =
      run === this.run &&
      Number.isSafeInteger(last) &&
      last > 0 &&
      gap > 0 &&
      gap <= this.size &&
      gap <= 12 &&
      gap * this.latest.length <= 256000
        ? gap
        : 1;
    const events: { cursor: string; view: T }[] = [];
    let value = this.latest;
    for (let i = 0; i < count; i++) {
      if (i) value = reverse(value, this.undo[this.undo.length - i]);
      events.push({ cursor: this.run + '.' + (this.seq - i), view: JSON.parse(value) as T });
    }
    return events.reverse();
  }
  async checkpoint() {
    if (this.closed || this.pending || this.wrote === this.seq) return this.pending;
    this.pending = this.save()
      .catch(() => {
        record('desktop.runtime', { event: 'checkpoint-failed' }, 'warn');
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private async save() {
    const dir = await (prepared ??= prepare(join(uuliHome(), 'active-runs')));
    if (this.closed) return;
    const seq = this.seq;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = cipher.update(JSON.stringify({ seq, latest: this.latest, undo: this.undo }));
    const tail = cipher.final();
    const temp = join(dir, this.run + '.tmp');
    const file = join(dir, this.run + '.ring');
    try {
      await writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), body, tail]), {
        mode: 0o600,
        flag: 'wx'
      });
      await rename(temp, file);
      this.file = file;
      this.wrote = seq;
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  // Only this live run can authenticate and read its checkpoint.
  async checkpointView(): Promise<T | undefined> {
    if (this.closed || !this.file) return;
    const data = await readFile(this.file);
    const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    const decoded = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    const saved = JSON.parse(decoded.toString());
    if (saved.seq === this.seq) return JSON.parse(saved.latest) as T;
  }
  async finish() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    active.delete(this.run);
    this.key.fill(0);
    this.latest = '';
    this.undo = [];
    await this.pending;
    if (this.file) await unlink(this.file).catch(() => {});
  }
}
