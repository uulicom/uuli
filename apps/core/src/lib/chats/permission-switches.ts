import { send as defaultSend } from '../api.ts';
import type { Permission } from './permissions.ts';

export const scope: Record<Permission, string> = {
  switchToAsk:
    'Plan mode is read-only. Uuli will switch just this chat to Ask and continue your request.',
  liveReads:
    'Chats can read files in your home and chosen folders, repo history and web pages for a question. Personal sources have their own switches.',
  liveWrites:
    'Chats can create, edit, move and delete files in allowed folders. Your review settings still apply. Working in a repo needs separate approval.',
  liveInstalls:
    'Uuli can offer software installs and package downloads. Each still needs your approval.',
  calendar:
    'Read event titles, times and attendee counts. Your AI can see event titles. Requires Full Disk Access.',
  liveCalendar:
    'Add, move, rename or remove your events when you ask. Direct requests can take effect immediately with Undo. Your Mac may also ask for permission.',
  messages:
    'Keep messages and chat alerts on this computer. Your AI can read relevant text, including other people’s words. The first read covers two days.',
  mail: 'Read up to 90 days of Apple Mail, including senders, subjects, text and attachment names. Your AI can read relevant passages. Requires Full Disk Access.',
  mailAttachments:
    'Keep text from PDF and Office attachments in new mail. Your AI can read relevant passages.',
  browser: 'Include visited sites in future scans.',
  searches: 'Read page titles, web addresses and searches from browser history.',
  files: 'Include names and dates from the folders you picked in future scans.',
  documents: 'Read document text in your selected folders, including PDFs and scans.',
  agentTools:
    'Your AI can use its connected tools. Each tool asks for approval before its first use in a chat.',
  writingStudy:
    'Uuli keeps up to a year of sent messages from allowed sources on this computer and sends samples to your AI. Turning this off clears the examples and style guide.',
  noteDay:
    'Keep checking allowed sources and tracking the app in front until you pause or turn this off.',
  aiSort:
    'Your AI can read new messages and mail from allowed sources to find requests and promises.',
  learnChats:
    'Uuli can automatically save facts you share in future messages across chats. Saved notes can inform answers in connected AI apps.',
  aiSaves:
    'All connected AI profiles with “Allow changes” can save, update and forget thoughts in Uuli. You can undo each change for a week.',
  aiReadsText:
    'Allow your AI to use earlier chat messages, agent instructions and saved passages, including other people’s messages, for answers and background work. Each profile’s limits still apply.'
};

// Reuse the same operations as Settings. No URL, body or action is supplied by the model.
export function savePermission(
  id: Permission,
  on: boolean,
  send: (path: string, method: string, body: unknown) => Promise<unknown> = defaultSend
): Promise<unknown> {
  switch (id) {
    case 'switchToAsk':
      throw Error('Switching modes requires a reviewed chat.');
    case 'liveReads':
      return send('/api/live-reads', 'POST', { on });
    case 'liveWrites':
      return send('/api/live-writes', 'POST', { on });
    case 'liveInstalls':
      return send('/api/installs', 'POST', { on });
    case 'liveCalendar':
      return send('/api/calendar', 'POST', { on });
    case 'agentTools':
      return send('/api/agent-tools', 'POST', { on });
    case 'learnChats':
      return send('/api/learned', 'POST', { action: 'switch', on, removeAll: false });
    case 'aiSaves':
      return send('/api/ai-access', 'POST', { saves: on });
    case 'aiReadsText':
      return send('/api/ai-access', 'POST', { readsText: on });
    case 'writingStudy':
      return send('/api/writing', 'POST', { action: 'study', on });
    case 'noteDay':
      return send('/api/watch', 'POST', { action: on ? 'on' : 'off' });
    case 'aiSort':
      return send('/api/watch', 'POST', { aiSort: on });
    case 'calendar':
      return send('/api/watch', 'POST', { calendar: on });
    case 'mail':
      return send('/api/watch', 'POST', { mail: on });
    case 'messages':
      return send('/api/watch', 'POST', { messages: on });
    case 'mailAttachments':
      return send('/api/mail-attachments', 'POST', { on });
    case 'browser':
    case 'files':
      return send('/api/sources', 'PATCH', { source: id, on });
    case 'documents':
    case 'searches':
      return send('/api/sources', 'PATCH', { detail: id, on });
  }
}
