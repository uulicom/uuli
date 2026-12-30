import type { AgentDefinition } from '@uuli/contract';
import { get, send, Refused } from '#lib/api.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { chats, loadChats } from './store.svelte.ts';
import { pendingQuestion, refresh } from './thread.ts';
import { inactiveStarter, type TeamLibrary } from './team.ts';
import type { Trail } from './progress.ts';

type Guest = NonNullable<Trail['guest']>;

export type GuestRoute = { key: string; guests: boolean };

// A draft shown twice must have the same destination and sharing choice in both slots.
// Let these choices expire with the last open view, independently of the saved draft.
class Address {
  selected = $state('');
  busy = $state('');
  recent = $state(true);
  routing = $state<GuestRoute>();
}
const destinations = new WeakMap<object, Map<string, Address>>();

function destination(owner: object, chat: string, folder: string, context: string) {
  const slots = destinations.get(owner) ?? new Map<string, Address>();
  const key = JSON.stringify([chat, folder, context]);
  const address = slots.get(key) ?? new Address();
  slots.set(key, address);
  destinations.set(owner, slots);
  return address;
}

// Identity belongs to the open conversation, independent of the composer and its menus.
export class Participants {
  chat: string;
  folder: string;
  hostId: string;
  library = $state.raw<TeamLibrary>();
  unavailable = $state(false);
  editing = $state.raw<AgentDefinition>();
  private address: Address;

  get selected() {
    return this.address.selected;
  }
  set selected(value: string) {
    this.address.selected = value;
  }
  get busy() {
    return this.address.busy;
  }
  set busy(value: string) {
    this.address.busy = value;
  }
  get recent() {
    return this.address.recent;
  }
  set recent(value: boolean) {
    this.address.recent = value;
  }
  get routing() {
    return this.address.routing;
  }
  set routing(value: GuestRoute | undefined) {
    this.address.routing = value;
  }
  issue = $state('');
  generation = 0;

  constructor(chat: string, folder: string, context: string, owner?: object) {
    this.address = owner ? destination(owner, chat, folder, context) : new Address();
    this.chat = chat;
    this.folder = folder;
    this.hostId = context.slice(6);
  }
  async load() {
    const gen = ++this.generation;
    try {
      const roster = await get<TeamLibrary>(
        '/api/agents?library&folder=' + encodeURIComponent(this.folder)
      );
      if (gen !== this.generation) return;
      this.library = roster;
      this.unavailable = !this.host;
    } catch {
      if (gen === this.generation) this.unavailable = true;
    }
  }
  get lines() {
    return chats.lines[this.chat] ?? [];
  }
  get last() {
    return this.lines.at(-1);
  }
  get inactive() {
    return inactiveStarter(this.hostId, this.library);
  }
  get retired() {
    return this.library?.removed?.find((a) => a.id === this.hostId);
  }
  get host() {
    return this.library?.agents.find((a) => a.id === this.hostId);
  }
  get members() {
    const ids = new Set([this.hostId]);
    for (const line of this.lines) {
      const g = line.trail?.guest;
      if (g && g.folder === this.folder) ids.add(g.id);
    }
    return Array.from(ids).flatMap((id) => this.library?.agents.filter((a) => a.id === id) ?? []);
  }
  get grants() {
    return this.members
      .filter((a) =>
        this.lines.some((l) => {
          const g = l.trail?.guest;
          return (
            g?.id === a.id &&
            g.always &&
            g.folder === this.folder &&
            g.revision === this.library?.teamRevision
          );
        })
      )
      .map((a) => ({ from: this.hostId, to: a.id }));
  }
  get invitation() {
    const last = this.last;
    const proposal = last?.trail?.invitation;
    if (!proposal) return;
    const matches = this.library?.agents.filter((a) => a.slug === proposal.slug);
    if (matches?.length === 1 && matches[0].id !== this.hostId)
      return { to: matches[0], brief: proposal.brief };
  }
  async askAgain(guests: Guest[]) {
    const first = guests[0];
    if (!first || this.busy || chats.thinking[this.chat]) return;
    const after = this.last?.id;
    if (!this.library) await this.load();
    if (
      chats.open !== this.chat ||
      after !== this.last?.id ||
      !this.library ||
      guests.some(
        (g) =>
          !g.direct ||
          g.brief !== first.brief ||
          g.folder !== this.folder ||
          g.revision !== this.library?.teamRevision ||
          !this.library?.agents.some((a) => a.id === g.id)
      )
    ) {
      toast('The chat or team changed. Review the recipients before asking again.');
      return;
    }
    // Retry only the original question. Newer messages are outside its sharing choice.
    await this.request(
      'mention',
      first.id,
      first.brief,
      undefined,
      guests.map((g) => g.id),
      false
    );
  }
  async request(
    action: 'mention' | 'invite' | 'message' | 'revoke' | 'decline',
    to: string,
    brief?: string,
    always?: boolean,
    recipients?: string[],
    recent = this.recent
  ) {
    if (this.busy || chats.thinking[this.chat]) return false;
    this.busy = recipients?.join('|') || to || action;
    this.issue = '';
    const after = this.last?.id ?? null;
    const direct = action === 'mention' || action === 'message';
    const clear = direct && brief ? pendingQuestion(chats, this.chat, brief) : undefined;
    let accepted = false;
    try {
      const path = '/api/chats/' + encodeURIComponent(this.chat) + '/participants';
      if (action === 'revoke' || action === 'decline') {
        await send(path, 'POST', action === 'revoke' ? { action, to } : { action, after });
      } else {
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
          body: JSON.stringify({
            action,
            ...(action === 'mention' ? { recipients } : { to }),
            after,
            folder: this.folder,
            revision: this.library?.teamRevision,
            brief,
            always,
            recent: direct ? recent : undefined
          })
        });
        if (!res.ok || !res.body) throw new Refused(path, res.status);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += chunk.value;
          const lines = buffer.split('\n');
          buffer = lines.pop()!;
          for (const line of lines) {
            const event = JSON.parse(line);
            if (event.error) throw new Refused(path, event.error);
            if (!event.saved) continue;
            accepted = true;
            await refresh(chats, this.chat);
            if (event.guest)
              this.busy =
                this.busy
                  .split('|')
                  .filter((id) => id !== event.guest)
                  .join('|') || 'finishing';
          }
        }
      }
      await refresh(chats, this.chat);
      void loadChats();
      if (chats.open !== this.chat) chats.unread[this.chat] = true;
      return true;
    } catch (e) {
      const status = e instanceof Refused ? e.status : 0;
      const msg =
        status === 422
          ? 'This question or agent profile couldn’t be shared. Review both before trying again.'
          : status === 409
            ? 'The chat or team changed. Review the participants before sending again.'
            : status === 403
              ? 'Guests need a non-private chat and an AI profile with full text access.'
              : 'Couldn’t reach this agent. Check the connection and try again.';
      if (status === 409) {
        clear?.();
        await this.load();
        await refresh(chats, this.chat);
      }
      if (action === 'invite') this.issue = msg;
      else toast(msg);
      return accepted;
    } finally {
      clear?.();

      this.busy = '';
    }
  }
}
