// The installs a chat's AI asked for, as the page shows them (`/api/chats/<id>/installs`): each
// with its Install card under the answer that asked. One chat shows at a time.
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
  chat = $state('');
  list = $state<InstallCardView[]>([]);

  /** Reads the chat's installs again; a failed read keeps what it had. */
  async load(chat: string): Promise<void> {
    try {
      const r = await fetch(`/api/chats/${encodeURIComponent(chat)}/installs`);
      if (!r.ok) return;
      const v = (await r.json()) as { installs: InstallCardView[] };
      this.chat = chat;
      this.list = v.installs;
    } catch (e) {
      console.error('uuli: could not read the installs this chat asked for', e);
    }
  }

  /** The installs an answer asked for, but the ones the user dropped. */
  for(chat: string, message: string): InstallCardView[] {
    if (this.chat !== chat) return [];
    return this.list.filter((i) => i.message === message && i.state !== 'dismissed');
  }
}

export const installs = new Installs();
