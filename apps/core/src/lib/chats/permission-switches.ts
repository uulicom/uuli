import { api, send } from '../api.ts';
import type { Permission } from './permissions.ts';

export const scope: Record<Permission, string> = {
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
    'Claude can use its connected tools. Each tool asks for approval before its first use in a chat.',
  writingStudy:
    'Keep examples of your writing locally, including up to a year of sent messages from allowed sources. Your AI gets samples to learn your style. Turning this off clears the collection and guide.',
  noteDay:
    'Keep checking allowed sources and tracking the app in front until you pause or turn this off.',
  aiSort:
    'Your AI can read new messages and mail from allowed sources to find requests and promises.',
  aiReadsText:
    'Allow your AI to use saved passages, including other people’s messages, for answers and background work. This applies across profiles within their individual limits.'
};

// Reuse the same operations as Settings. No URL, body or action is supplied by the model.
export function savePermission(id: Permission, on: boolean): Promise<unknown> {
  switch (id) {
    case 'liveReads':
      return send('/api/live-reads', 'POST', { on });
    case 'liveWrites':
      return send('/api/live-writes', 'POST', { on });
    case 'liveInstalls':
      return send('/api/installs', 'POST', { on });
    case 'liveCalendar':
      return send('/api/calendar', 'POST', { on });
    case 'agentTools':
      return api.setAgentTools(on);
    case 'aiReadsText':
      return send('/api/ai-access', 'POST', { readsText: on });
    case 'writingStudy':
      return api.setWritingStudy(on);
    case 'noteDay':
      return api.setWatch({ action: on ? 'on' : 'off' });
    case 'aiSort':
      return api.setWatch({ aiSort: on });
    case 'calendar':
      return api.setWatch({ calendar: on });
    case 'mail':
      return api.setWatch({ mail: on });
    case 'messages':
      return api.setWatch({ messages: on });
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
