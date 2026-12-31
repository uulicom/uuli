import { randomUUID } from 'node:crypto';

export class DeliverySignInRequired extends Error {}

export interface Endpoint {
  id: string;
  label: string;
  stamp: string;
}
export type Decision = 'deny' | 'once' | 'ongoing' | 'stop' | 'revoke' | 'retry';
type State =
  | 'ready'
  | 'pending'
  | 'queued'
  | 'answering'
  | 'returning'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'denied';
export interface Exchange {
  at?: number;
  id: string;
  from: Endpoint;
  to: Endpoint;
  purpose: string;
  message: string;
  key: string;
  state: State;
  wake?: boolean;
  claimed?: boolean;
  progress?: string;
  signInChat?: string;
  reply?: string;
  update?: string;
  grant?: string;
  controller: AbortController;
}
export function matches(a: Endpoint, b: Endpoint) {
  return a.id === b.id && a.stamp === b.stamp;
}
export function related(x: Exchange, id: string) {
  return x.from.id === id || x.to.id === id;
}

export type Journal = { rows: Omit<Exchange, 'controller'>[]; grants: string[] };
// Persist the claim before provider entry. An interrupted claim requires a human retry.

export class Exchanges {
  rows: Exchange[] = [];
  grants = new Set<string>();
  busy = new Set<string>();
  deliver: (x: Exchange, returning: boolean) => Promise<string | null>;
  event: (state: State | 'revoked') => void;
  constructor(deliver: Exchanges['deliver'], event: Exchanges['event']) {
    this.deliver = deliver;
    this.event = event;
  }
  save?: (snapshot: Journal) => Promise<void>;
  flushed = Promise.resolve();
  persist() {
    if (!this.save) return this.flushed;
    const snapshot: Journal = {
      rows: this.rows.map(({ controller, ...row }) => row),
      grants: [...this.grants]
    };
    const save = this.save;
    this.flushed = this.flushed.catch(() => {}).then(() => save(snapshot));
    void this.flushed.catch(() => this.event('failed'));
    return this.flushed;
  }
  restore(j: Journal) {
    this.grants = new Set(j.grants);
    this.rows = j.rows.map((row) => {
      const x = { ...row, controller: new AbortController() };
      if (x.state === 'stopped') x.controller.abort();
      if (x.claimed || x.state === 'answering' || x.state === 'returning') {
        x.claimed = false;
        x.state = 'failed';
        x.progress = 'Interrupted. Check the last result before retrying.';
      }
      return x;
    });
    this.persist();
    this.schedule();
  }
  changed(x: Exchange) {
    this.event(x.state);
    this.persist();
  }
  request(from: Endpoint, to: Endpoint, purpose: string, message: string, key: string) {
    purpose = purpose.normalize('NFC').trim().replace(/ +/g, ' ');
    if (from.id === to.id || !purpose) return;
    const prior = this.rows.find((x) => x.from.id === from.id && x.key === key);
    if (prior)
      return matches(prior.from, from) &&
        matches(prior.to, to) &&
        prior.purpose === purpose &&
        prior.message === message
        ? prior
        : undefined;
    if (this.rows.length >= 500) {
      const index = this.rows.findIndex(
        (r) => !this.grants.has(r.id) && ['done', 'denied', 'stopped'].includes(r.state)
      );
      if (index < 0) return;
      this.rows.splice(index, 1);
    }
    if (
      this.rows.filter(
        (x) =>
          x.from.id === from.id &&
          ['pending', 'ready', 'queued', 'answering', 'returning'].includes(x.state)
      ).length >= 8
    )
      return;
    const grant = this.rows.find(
      (x) =>
        this.grants.has(x.id) && matches(x.from, from) && matches(x.to, to) && x.purpose === purpose
    )?.id;
    const x: Exchange = {
      id: randomUUID(),
      at: Date.now(),
      from,
      to,
      purpose,
      message,
      key,
      state: grant ? (message ? 'queued' : 'ready') : 'pending',
      controller: new AbortController(),
      grant
    };
    this.rows.push(x);
    this.changed(x);
    if (grant) this.schedule();
    return x;
  }
  decide(chat: string, x: Exchange, action: Decision) {
    if (!this.rows.includes(x) || !related(x, chat)) return false;
    if (action === 'revoke') {
      if (!x.grant || !this.grants.delete(x.grant)) return false;
      for (const item of this.rows) if (item.grant === x.grant) this.stop(item);
      this.event('revoked');
      this.persist();
      return true;
    }
    if (action === 'stop') return this.stop(x);
    if (action === 'retry') {
      if (chat !== x.from.id) return false;
      if (x.state !== 'failed' || x.controller.signal.aborted) return false;
    } else {
      if (x.from.id !== chat || x.state !== 'pending') return false;
      if (action === 'deny') {
        x.state = 'denied';
        this.changed(x);
        return true;
      }
      if (action === 'ongoing') {
        x.grant =
          this.rows.find(
            (r) =>
              this.grants.has(r.id) &&
              matches(r.from, x.from) &&
              matches(r.to, x.to) &&
              r.purpose === x.purpose
          )?.id ?? x.id;
        this.grants.add(x.grant);
      } else if (action !== 'once') return false;
    }
    x.signInChat = undefined;
    x.progress = undefined;
    x.claimed = false;
    x.wake = !x.message;
    x.state = x.message ? 'queued' : 'ready';
    this.changed(x);
    this.schedule();
    return true;
  }
  submit(x: Exchange, message: string) {
    if (!this.rows.includes(x) || x.controller.signal.aborted || !message) return false;
    if (x.message) return x.message === message && !['pending', 'denied'].includes(x.state);
    if (x.state !== 'ready') return false;
    x.claimed = false;
    x.wake = false;
    x.message = message;
    x.state = 'queued';
    this.changed(x);
    this.schedule();
    return true;
  }
  stop(x: Exchange, persist = true) {
    if (['done', 'denied', 'stopped'].includes(x.state)) return false;
    x.claimed = false;
    x.state = 'stopped';
    x.controller.abort();
    this.event(x.state);
    if (persist) this.persist();
    return true;
  }
  forget(id: string) {
    return this.forgetChats(new Set([id]));
  }
  forgetChats(ids?: Set<string>) {
    // Publish one complete snapshot, even when a global switch cancels many requests.
    const removed = new Set(
      this.rows.filter((x) => !ids || ids.has(x.from.id) || ids.has(x.to.id))
    );
    if (ids && !removed.size) return this.flushed;
    this.rows = this.rows.filter((x) => !removed.has(x));
    if (!ids) this.grants.clear();
    for (const x of removed) {
      this.grants.delete(x.id);
      this.stop(x, false);
    }
    return this.persist();
  }
  timer?: ReturnType<typeof setTimeout>;
  schedule() {
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.drain();
      }, 250);
  }
  occupied?: (id: string) => boolean;
  drain() {
    for (const x of this.rows) {
      const waking = x.state === 'ready' && x.wake;
      if (x.state !== 'queued' && !waking) continue;
      const returning = !!waking || x.reply !== undefined;
      const dest = returning ? x.from.id : x.to.id;
      if (this.busy.has(dest)) continue;
      if (this.occupied?.(dest)) {
        this.schedule();
        continue;
      }
      x.claimed = true;
      this.busy.add(dest);
      if (!waking) x.state = returning ? 'returning' : 'answering';
      void this.persist()
        .then(() =>
          x.controller.signal.aborted || (waking && !x.wake) ? null : this.deliver(x, returning)
        )
        .then((value) => {
          if (x.controller.signal.aborted) return;
          if (waking && !x.wake) return;
          x.claimed = false;
          if (waking) {
            if (value === null) {
              this.persist();
              return;
            }
            x.progress = undefined;
            x.wake = false;
            x.update = value;
          } else if (value === null) {
            x.state = 'queued';
            this.persist();
            return;
          } else if (returning) {
            x.progress = undefined;
            x.update = value;
            x.state = 'done';
          } else {
            x.reply = value;
            x.state = 'queued';
          }
          this.changed(x);
        })
        .catch((error) => {
          if (!x.controller.signal.aborted && (!waking || x.wake)) {
            x.claimed = false;
            x.signInChat = error instanceof DeliverySignInRequired ? dest : undefined;
            x.progress = x.signInChat
              ? 'Check your sign-in, then retry the failed step from the sending chat.'
              : 'Delivery stopped. Check the last result before retrying.';
            x.state = 'failed';
            this.changed(x);
          }
        })
        .finally(() => {
          this.busy.delete(dest);
          if (
            this.rows.some((row) => row.state === 'queued' || (row.state === 'ready' && row.wake))
          )
            this.schedule();
        });
    }
  }
}
