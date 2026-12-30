// The installs a chat's AI asked for, as the page shows them (`/api/chats/<id>/installs`): each
// with its Install card under the answer that asked.
// docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md

export interface InstallCardView {
  id: string;
  message: string | null;
  /** The manager in words: Homebrew, npm, pipx, pip or uv. */
  manager: string;
  name: string;
  kind: string;
  /** Where the package comes from: its registry, in words. */
  from: string;
  why: string;
  command: string;
  undoCommand: string;
  state:
    | 'waiting'
    | 'running'
    | 'installed'
    | 'there'
    | 'failed'
    | 'missing'
    | 'dismissed'
    | 'uninstalling'
    | 'uninstalled';
  at: string;
  by?: 'click' | 'word';
  size?: string;
  ran?: { code: number | null; timedOut: boolean; seconds: number; out: string };
  undo?: { code: number | null; seconds: number; out: string };
  installed?: string;
  /** What to tell the user when the manager is not on this Mac. */
  missing?: string;
  /** The one-time Install code, while it waits. */
  code?: string;
}

class Installs {
  lists = $state<Record<string, InstallCardView[]>>({});
  private reads = new Map<string, symbol>();
  release(chat: string) {
    this.reads.delete(chat);
    delete this.lists[chat];
  }

  /** Reads the chat's installs again; a failed read keeps what it had. */
  async load(chat: string): Promise<void> {
    const read = Symbol();
    this.reads.set(chat, read);
    try {
      const r = await fetch(`/api/chats/${encodeURIComponent(chat)}/installs`);
      if (!r.ok) return;
      const v = (await r.json()) as { installs: InstallCardView[] };
      if (this.reads.get(chat) === read) this.lists[chat] = v.installs;
    } catch (e) {
      console.error('uuli: could not read the installs this chat asked for', e);
    }
  }

  /** The installs an answer asked for, but the ones the user dropped. */
  for(chat: string, message: string): InstallCardView[] {
    return (this.lists[chat] ?? []).filter((i) => i.message === message && i.state !== 'dismissed');
  }
}

export const installs = new Installs();
