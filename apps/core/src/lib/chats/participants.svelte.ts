import type { AgentDefinition } from '@uuli/contract';
import { get, send, Refused } from '#lib/api.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { chats, loadChats } from './store.svelte.ts';
import { refresh } from './thread.ts';
import type { TeamLibrary } from './team.ts';

// Identity belongs to the open conversation, independent of the composer and its menus.
export class Participants {
  chat: string;
  folder: string;
  hostId: string;
  library = $state.raw<TeamLibrary>();
  unavailable = $state(false);
  editing = $state.raw<AgentDefinition>();
  selected = $state('');
  manual = $state<{ to: string; brief: string; after: string | null }>();
  busy = $state('');
  issue = $state('');
  generation = 0;

  constructor(chat: string, folder: string, context: string) {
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
    const manual = this.manual;
    if (manual && manual.after === (last?.id ?? null)) {
      const to = this.library?.agents.find((a) => a.id === manual.to);
      if (to) return { to, brief: manual.brief, manual: true };
    }
    const proposal = last?.trail?.invitation;
    if (!proposal) return;
    const matches = this.library?.agents.filter((a) => a.slug === proposal.slug);
    if (matches?.length === 1 && matches[0].id !== this.hostId)
      return { to: matches[0], brief: proposal.brief, manual: false };
  }
  propose(to: string, brief: string) {
    this.issue = '';
    this.manual = { to, brief, after: this.last?.id ?? null };
  }
  async request(
    action: 'mention' | 'invite' | 'message' | 'revoke' | 'decline',
    to: string,
    brief?: string,
    always?: boolean,
    recipients?: string[]
  ) {
    if (this.busy || chats.thinking[this.chat]) return false;
    this.busy = recipients?.join('|') || to || action;
    this.issue = '';
    const after = this.last?.id ?? null;
    try {
      await send(
        '/api/chats/' + encodeURIComponent(this.chat) + '/participants',
        'POST',
        action === 'decline'
          ? { action, after }
          : action === 'revoke'
            ? { action, to }
            : {
                action,
                ...(action === 'mention' ? { recipients } : { to }),
                after,
                folder: this.folder,
                revision: this.library?.teamRevision,
                brief,
                always
              }
      );
      this.manual = undefined;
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
              ? 'Check the chat privacy settings and AI access.'
              : 'Couldn’t reach this agent. Check the connection and try again.';
      if (status === 409) {
        await this.load();
        await refresh(chats, this.chat);
      }
      if (action === 'invite') this.issue = msg;
      else toast(msg);
      return false;
    } finally {
      this.busy = '';
    }
  }
}
