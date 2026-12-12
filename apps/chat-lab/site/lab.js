const paths = {
  home: 'M4 11.2 12 4.5l8 6.7V19a1 1 0 0 1-1 1h-4.2v-5.2H9.2V20H5a1 1 0 0 1-1-1Z',
  list: 'M9.5 6.5H20M9.5 12H20M9.5 17.5H20M3.8 6.4l1.3 1.3 2.3-2.5M3.8 11.9l1.3 1.3 2.3-2.5M4.2 17.5h2.4',
  day: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2',
  chat: 'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-8L6 19.5V16h-.5A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5Z',
  plus: 'M12 5.5v13M5.5 12h13',
  organize:
    'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5V17A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17Z',
  folder:
    'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5V17A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17Z',
  'folder-plus':
    'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5V17A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17ZM12 10.8v5M9.5 13.3h5',
  archive: 'M4 5.5h16v4H4ZM5.5 9.5V18A1.5 1.5 0 0 0 7 19.5h10a1.5 1.5 0 0 0 1.5-1.5V9.5M10 13h4',
  people:
    'M9 12.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8M17 10.4A2.4 2.4 0 1 0 17 5.6M16.5 13.4c2.2.2 3.7 1.7 4.1 4.1',
  memory:
    'M6 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12 19.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM7.2 8.6l3.6 6.2M16.8 7.8l-3.6 7M8 6.8l8-.6',
  shield: 'M12 3.5 19 6v5.5c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6ZM9 12l2.2 2.2 4.3-4.2',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5.5v13l10.5-6.5Z',
  mic: 'M12 3.5a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3ZM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5',
  send: 'M12 19V5.5M6 11.5l6-6 6 6',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  x: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  menu: 'M4.5 7h15M4.5 12h15M4.5 17h15',
  'chevron-right': 'm9.5 6 6 6-6 6',
  'chevron-down': 'm6 9.5 6 6 6-6',
  'arrow-right': 'M5 12h14M13 6l6 6-6 6',
  calendar:
    'M5.5 5.5h13A1.5 1.5 0 0 1 20 7v11.5A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5ZM4 10h16M8.5 3.5v4M15.5 3.5v4',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2',
  message:
    'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-8L6 19.5V16h-.5A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5ZM8 9.5h8M8 12.5h5',
  app: 'M6 4.5h12A1.5 1.5 0 0 1 19.5 6v12a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V6A1.5 1.5 0 0 1 6 4.5ZM4.5 9h15',
  globe:
    'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM3.5 12h17M12 3.5c2.3 2.3 3.5 5.2 3.5 8.5s-1.2 6.2-3.5 8.5c-2.3-2.3-3.5-5.2-3.5-8.5s1.2-6.2 3.5-8.5Z',
  file: 'M7 3.5h6.5L18 8v11a1.5 1.5 0 0 1-1.5 1.5h-9.5A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5ZM13.5 3.5V8H18',
  trash:
    'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 11.6a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5.5M14 11v5.5',
  pencil: 'M4.5 19.5l.9-4L15.8 5.1a1.6 1.6 0 0 1 2.3 0l.8.8a1.6 1.6 0 0 1 0 2.3L8.5 18.6ZM14 7l3 3',
  speaker: 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3ZM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11',
  'speaker-off': 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3ZM16 9.5l4.5 5M20.5 9.5l-4.5 5',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20',
  alert: 'M12 4 21 19.5H3ZM12 10v4.5M12 17.2v.1',
  sparkle:
    'M12 3.5c.6 4.2 2.3 5.9 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.6 5.9-2.3 6.5-6.5ZM18.5 16c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5Z',
  undo: 'M8 5 4 9l4 4M4 9h10.5a5 5 0 0 1 0 10H9',
  bookmark: 'M7 4.5h10a1 1 0 0 1 1 1V20l-6-4-6 4V5.5a1 1 0 0 1 1-1Z',
  copy: 'M9.5 8.5h9A1.5 1.5 0 0 1 20 10v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 19v-9a1.5 1.5 0 0 1 1.5-1.5ZM16 8.5V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8',
  dots: 'M6 12h.1M12 12h.1M18 12h.1',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.4-5.5M19.5 4.5v4h-4',
  external:
    'M13 5h6v6M19 5l-8.5 8.5M10 6.5H6.5A1.5 1.5 0 0 0 5 8v9.5A1.5 1.5 0 0 0 6.5 19H16a1.5 1.5 0 0 0 1.5-1.5V14',
  image:
    'M5.5 4.5h13A1.5 1.5 0 0 1 20 6v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5ZM4 15.5l4.5-4.5 4 4 2.5-2.5 5 5M15 9.2v.1',
  film: 'M5.5 4.5h13A1.5 1.5 0 0 1 20 6v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5ZM8 4.5v15M16 4.5v15M4 9.5h4M4 14.5h4M16 9.5h4M16 14.5h4',
  box: 'M12 3.5 20 7.5v9l-8 4-8-4v-9ZM4 7.5l8 4 8-4M12 11.5v9',
  layers: 'M12 4 20.5 8.5 12 13 3.5 8.5ZM3.5 12.5 12 17l8.5-4.5M3.5 16.5 12 21l8.5-4.5',
  key: 'M8 10.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM10.5 11.5 19.5 4.5M15.5 7.5l2.5 2.5M18 5.5l2 2',
  wifi: 'M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M9.8 16.3a3.4 3.4 0 0 1 4.4 0M12 19.5v.1',
  lock: 'M7 10.5h10A1.5 1.5 0 0 1 18.5 12v6.5A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5V12A1.5 1.5 0 0 1 7 10.5ZM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5',
  heart: 'M12 20.5s-8-4.9-8-10.9A4.6 4.6 0 0 1 12 6.9a4.6 4.6 0 0 1 8 2.7c0 6-8 10.9-8 10.9Z',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 11v5.5M12 7.8v.1',
  briefcase:
    'M5 8h14a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V9.5A1.5 1.5 0 0 1 5 8ZM9 8V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v2M3.5 13h17',
  store:
    'M4.5 12v6.5a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1V12M3.5 9.5l2-5h13l2 5a2.83 2.83 0 0 1-5.66 0 2.83 2.83 0 0 1-5.67 0 2.83 2.83 0 0 1-5.67 0ZM10 19.5v-4.5h4v4.5',
  book: 'M12 6.5C10.2 5.2 7.8 4.6 4.5 4.8v13c3.3-.2 5.7.4 7.5 1.7 1.8-1.3 4.2-1.9 7.5-1.7v-13c-3.3-.2-5.7.4-7.5 1.7ZM12 6.5v13',
  mail: 'M5 5.5h14A1.5 1.5 0 0 1 20.5 7v10a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17V7A1.5 1.5 0 0 1 5 5.5ZM4 7.2l8 5.8 8-5.8',
  pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11ZM12 12.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8Z',
  money:
    'M4.5 7h15A1.5 1.5 0 0 1 21 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 15.5v-7A1.5 1.5 0 0 1 4.5 7ZM12 14.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM6.5 12h.1M17.5 12h.1',
  command:
    'M9 9h6v6H9ZM9 9V6.5A2.5 2.5 0 1 0 6.5 9H9ZM15 9V6.5A2.5 2.5 0 1 1 17.5 9H15ZM9 15v2.5A2.5 2.5 0 1 1 6.5 15H9ZM15 15v2.5a2.5 2.5 0 1 0 2.5-2.5H15Z'
};
const $ = (s) => document.querySelector(s),
  esc = (v) =>
    String(v)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
const I = (n, style = '') =>
  '<svg aria-hidden="true" style="' +
  style +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[n] +
  '"/></svg>';
const B = (a, t, c = '', ic) =>
  '<button data-act="' + a + '" class="' + c + '">' + (ic ? I(ic) : '') + esc(t) + '</button>';
const cases = [];
let group;
function add(id, icon, name, prompt, reply, title, sub, body, act, done, why, extra = {}) {
  cases.push({ id, icon, name, prompt, reply, title, sub, body, act, done, why, group, ...extra });
}
group = 'Files & documents';
const file = {
  old: 'Ready for your Apply: nothing on disk has changed yet',
  oldAct: 'Apply this change',
  cancel: 'Discard',
  warning: 'This chat used outside material. Review the file before saving.',
  after: ['Open', 'Show in Finder'],
  review: 'Preview file'
};
add(
  'save',
  'file',
  'Save a new file',
  'Write up our launch story and save it in Documents.',
  'I pulled the opening scene from your notes and kept the ending in your own words.',
  'Why I Built Uuli.md',
  'Documents · Markdown · 89 lines',
  'Why I Built Uuli\n\nI started with a small question. Why was I searching my messages for something I had already promised to do?\n\nThe first thing I wanted back was my time.',
  'Save file',
  'Saved in Documents',
  'The filename leads. Make the destination visible and name the outcome on the button. Keep the draft and the file approval together.',
  { ...file, open: true }
);
add(
  'pdf',
  'file',
  'Create a PDF',
  'Make this weekend itinerary a PDF.',
  'I put the maps and meeting times on the first page.',
  'Weekend in Portland.pdf',
  'Documents / Trips · 2 pages · 184 KB',
  'SATURDAY\n9:30   Coffee at the market\n11:00  Walk along the river\n\nSUNDAY\n10:00  Garden tour',
  'Save PDF',
  'PDF saved',
  'Give generated documents a readable preview, file size and page count.',
  { ...file, review: 'Preview document', warning: '' }
);
add(
  'edit',
  'pencil',
  'Edit a file',
  'Move the keynote to 11 in the agenda.',
  'The timing is ready for review.',
  'Agenda.md',
  'Documents / Summit · 1 line changed',
  '- 10:00   Opening keynote\n+ 11:00   Opening keynote',
  'Save edits',
  'Agenda updated',
  'Show the smallest useful diff by default. A replacement should never look like a brand new document.',
  { ...file, review: 'Review edits', open: true, warning: '' }
);
add(
  'replace',
  'copy',
  'Replace a file',
  'Replace the old checklist with this shorter version.',
  'There’s already a checklist with that name.',
  'Replace Checklist.md?',
  'Documents / Summit · Replaces the existing version',
  '- 42 lines in the old checklist\n+ 18 lines in the new checklist',
  'Replace file',
  'File replaced',
  'Make overwriting obvious and provide a path back to the original.',
  {
    ...file,
    warning: 'The existing contents will be replaced.',
    review: 'Compare versions',
    risk: true
  }
);
add(
  'move',
  'folder',
  'Move a file',
  'Put the venue receipt with the trip expenses.',
  'I found the receipt in Downloads.',
  'Venue receipt.pdf',
  'One file · PDF',
  'From   Downloads\nTo       Documents / Trips / Expenses',
  'Move file',
  'Moved to Expenses',
  'Show both locations before the move and offer to reveal the destination after it.',
  { ...file, open: true, warning: '' }
);
add(
  'delete',
  'trash',
  'Remove a file',
  'Delete the duplicate agenda.',
  'I found two matching copies.',
  'Remove Agenda copy.md?',
  'Documents / Summit',
  'Keeping Agenda.md in the same folder.',
  'Remove file',
  'Duplicate removed',
  'Describe exactly what will be removed and what will remain. Reserve pink for destructive choices.',
  { ...file, warning: 'This removes one file from Documents.', open: true, risk: true, after: [] }
);
add(
  'batch',
  'layers',
  'Multiple changes',
  'Clean up the launch folder and update the checklist.',
  'One document is saved. Two changes still need your review.',
  'Launch folder',
  '1 complete · 2 awaiting review',
  '✓ Saved Brief.md\n+ Create Schedule.md\n- Remove Checklist copy.md',
  'Apply 2 changes',
  'All three changes complete',
  'Separate completed changes from pending ones. Discarding pending work must leave the saved file intact.',
  {
    ...file,
    review: 'Review changes',
    open: true,
    warning: 'One duplicate will be removed.',
    old: '1 changed, 2 waiting for your Apply',
    oldAct: 'Apply 2 changes',
    after: [],
    cancel: 'Discard 2 changes'
  }
);
add(
  'folder',
  'folder-plus',
  'Allow a save location',
  'Save the agenda in the Summit folder.',
  'I need permission to save in this folder.',
  'Allow saves in Summit?',
  'Documents / Summit',
  'This adds Summit to the folders Uuli can change in future chats. You can remove it in Settings.',
  'Allow folder',
  'Summit added to write folders',
  'Separate permission to use a folder from approval to save a specific file. Try the second step.',
  {
    old: 'Waiting for your Yes: nothing on disk has changed yet',
    oldAct: 'Yes',
    follow: 'save',
    open: true,
    noUndo: true
  }
);
group = 'Drafts & responses';
add(
  'draft',
  'pencil',
  'Edit a draft',
  'Draft a quick note to Maya about Friday.',
  'Here’s a short version.',
  'Draft for Maya',
  'Messages · Draft only',
  'Hey Maya, Friday still good for the walk? I can meet you by the west entrance at 10.',
  'Edit draft',
  'Edit saved',
  'Keep editing and voice feedback next to the draft. Avoid implying a message was sent from chat.',
  { kind: 'draft', open: true, old: 'Draft', oldAct: 'Edit' }
);
add(
  'tone',
  'sparkle',
  'Writing feedback',
  'That last draft doesn’t sound like me.',
  'What should I do differently next time?',
  'Help me write like you',
  'Applies to future drafts',
  'Skip the formal greeting and use contractions.',
  'Save preference',
  'Writing preference saved',
  'Show how feedback will affect the next draft. Keep this separate from correcting a fact.',
  {
    kind: 'form',
    old: 'What should sound different next time?',
    oldAct: 'Save writing correction',
    cancel: 'Cancel'
  }
);
add(
  'answer',
  'message',
  'Answer actions',
  'What did we decide about the rehearsal?',
  'We’re rehearsing in Studio B on Thursday at 3. The sound check starts half an hour earlier.',
  'Rehearsal in Studio B',
  'From Messages · Tuesday',
  '“Thursday at 3 works. Sound check at 2:30?”',
  'Remember this',
  'Saved to What matters',
  'Keep low-risk actions quiet and adjacent to the answer. Let corrections reopen in place.',
  { kind: 'answer', old: 'Copy · Remember this · That’s wrong', open: true }
);
add(
  'correct',
  'pencil',
  'Correct an answer',
  'That’s wrong. We changed the room.',
  'What should I remember instead?',
  'Correct the rehearsal details',
  'Previous answer · Studio B',
  'We moved rehearsal to Studio A.',
  'Save correction',
  'Correction saved',
  'Keep the original claim visible when correcting it.',
  { kind: 'form', old: 'That’s wrong', cancel: 'Cancel' }
);
add(
  'mine',
  'bookmark',
  'Your own message',
  'I should ask Maya to bring the projector.',
  '',
  'Keep this for later',
  'Your message',
  'I should ask Maya to bring the projector.',
  'Add to list',
  'Added to Your list',
  'Separate a task from a permanent note. Keep Copy available without making three equally loud buttons.',
  { kind: 'mine', place: 'user', old: 'Copy · Add to list · Keep as a note' }
);
add(
  'queue',
  'send',
  'Queued message',
  'Add the room number too.',
  'I’m still drafting your reply.',
  'Waiting to send',
  'This will go to Uuli after the current answer.',
  'Add the room number too.',
  'Send now',
  'Added to this turn',
  'Show when queued text will be used. Send now interrupts the queue, not an outbound message.',
  { place: 'bar', cancel: 'Remove from queue', old: 'Sends after this answer', noUndo: true }
);
add(
  'retry',
  'refresh',
  'Interrupted answer',
  'Summarize the agenda.',
  '',
  'Your AI stopped responding',
  'Your message is still here.',
  'The connection ended while reading the agenda.',
  'Try again',
  'Answer received',
  'Put a recovery step next to the failed request. Leave the original message intact.',
  { old: 'Try again', kind: 'retry', noUndo: true, cancel: 'Dismiss' }
);
group = 'Calendar & commitments';
const cal = { place: 'user', old: 'Calendar', oldAct: 'Yes', open: true };
add(
  'calendar',
  'calendar',
  'Create an event',
  'Block Friday morning for writing.',
  'I found a free hour before lunch.',
  'Writing time',
  'Personal calendar · Only you',
  'Friday, June 12  ·  10:00 – 11:00 AM\nNo guests',
  'Add to calendar',
  'Added to Personal',
  'The date, calendar and audience should be obvious before approval.',
  cal
);
add(
  'reschedule',
  'clock',
  'Reschedule',
  'Move our design review to Thursday at 3.',
  'The review and your prep task are linked.',
  'Design review',
  'Team calendar · Visible to 5 people',
  '- Wed, June 10  ·  2:00 PM\n+ Thu, June 11  ·  3:00 PM',
  'Move event',
  'Moved to Thursday at 3 PM',
  'Use a before and after comparison. Let the user decide separately about related work.',
  { ...cal, follow: 'also' }
);
add(
  'also',
  'list',
  'Move a related task',
  'What else needs to change?',
  'The prep task is still on Wednesday.',
  'Move the prep task too?',
  'Your list · Prepare slides',
  'Wednesday at 1 PM  →  Thursday at 2 PM',
  'Move task',
  'Task moved to Thursday',
  'Make the dependency clear. Declining this keeps the calendar change.',
  { ...cal, old: 'Move this too?', oldAct: 'Move' }
);
add(
  'fix',
  'calendar',
  'Resolve a mismatch',
  'Which day is the design review?',
  'The event and the task have different dates.',
  'Align the task with the calendar?',
  'Your list · Prepare slides',
  'Task due Friday  ·  Review on Thursday',
  'Update task date',
  'Due date corrected',
  'Identify which record will be changed and which one stays the same.',
  { ...cal, oldAct: 'Fix' }
);
add(
  'cancel',
  'calendar',
  'Remove an event',
  'Cancel my solo practice on Friday.',
  'This is the only practice on your calendar.',
  'Remove solo practice?',
  'Personal calendar · Only you',
  'Friday, June 12  ·  4:00 – 5:00 PM',
  'Remove event',
  'Event removed',
  'Give removals explicit language and an Undo receipt.',
  { ...cal, risk: true }
);
add(
  'task',
  'list',
  'Task receipt',
  'Put the AV check on my list for Thursday.',
  'I’ll keep it on your list until it’s done.',
  'Check the AV setup',
  'Your list · Due Thursday',
  'You asked “Put the AV check on my list for Thursday.”',
  'Add task',
  'Added to Your list',
  'A completed task action can collapse to one line with Undo and a way to inspect it.',
  { ...cal, kind: 'receipt', old: 'Your list · Check the AV setup · Undo', after: ['View task'] }
);
add(
  'done',
  'check',
  'Mark done',
  'I already sent the invite.',
  'I found the matching commitment.',
  'Send the design review invite',
  'Your list · Due today',
  '',
  'Mark done',
  'Moved to History',
  'Show the exact task before closing it. Confirm where it went, with an immediate Undo.',
  { old: 'Mark done' }
);
add(
  'pick',
  'people',
  'Choose a match',
  'I sent the slides.',
  'I found two promises about slides.',
  'Which task is done?',
  'Choose one, or leave both open.',
  'Send slides to Maya|Send slides to Jo',
  'Mark done',
  'Marked done',
  'Acknowledge ambiguity with distinct choices and a safe way out.',
  { kind: 'pick', place: 'user', old: 'Which one?', cancel: 'Neither, keep it as I said it' }
);
group = 'Memory & boundaries';
add(
  'remember',
  'memory',
  'Suggested memory',
  'I prefer morning meetings.',
  '',
  'Remember this preference?',
  'Saved notes can inform future answers to connected AI apps.',
  'I prefer morning meetings.',
  'Save note',
  'Saved to What matters',
  'Preview the exact words. Skip should be as easy as saving. This example uses the Settings PR.',
  { ...cal, kind: 'note', old: 'Remember this preference?', oldAct: 'Save note', cancel: 'Skip' }
);
add(
  'noted',
  'memory',
  'Saved memory',
  'Remember that the east studio is our backup.',
  'I’ll keep that in mind.',
  'The east studio is our backup.',
  'What matters · Saved from this chat',
  '',
  'Save note',
  'Note saved',
  'Show a lightweight receipt with a way to undo an incorrect memory.',
  { kind: 'receipt', place: 'user', old: 'Noted · The east studio is our backup.' }
);
add(
  'forget',
  'undo',
  'Forgotten memory',
  'Forget the old studio preference.',
  'I removed that preference.',
  'The west studio is our backup.',
  'What matters · Previous preference',
  '',
  'Forget note',
  'Note forgotten',
  'Undo should say exactly which memory will return.',
  { kind: 'receipt', place: 'user', old: 'Forgot · The west studio is our backup.' }
);
add(
  'still',
  'refresh',
  'Verify a related fact',
  'We’re moving the studio next month.',
  'One older detail may need updating.',
  'Is this still right?',
  'Saved last month',
  'The west studio is the delivery address.',
  'Still right',
  'Confirmed',
  'Keep the related fact and its origin visible. Allow a specific correction or removal.',
  { ...cal, kind: 'still', old: 'Still right after what you said?', oldAct: 'Still right' }
);
for (const [id, name, t, a, d] of [
  ['rule', 'Create a rule', 'Keep the move private?', 'Save rule', 'Rule saved'],
  [
    'changeRule',
    'Change a rule',
    'Allow Maya to hear about the move?',
    'Update rule',
    'Rule updated'
  ],
  ['removeRule', 'Remove a rule', 'Remove the rule about the move?', 'Remove rule', 'Rule removed']
])
  add(
    id,
    'lock',
    name,
    name === 'Create a rule'
      ? 'Don’t mention our move to clients.'
      : id === 'changeRule'
        ? 'Maya can know about the move now.'
        : 'It’s public now. You can drop the rule.',
    'Here’s how that affects future drafts.',
    t,
    'Drafts for clients',
    id === 'removeRule'
      ? 'Uuli can mention the move in future client drafts.'
      : 'Leave out   The studio move\nAudience   Clients\nExceptions   ' +
          (id === 'rule' ? 'None' : 'Maya'),
    a,
    d,
    'Show the audience and exception before changing a rule. This limits drafts, not what the AI can read.',
    { risk: id === 'removeRule', open: true, old: t }
  );
add(
  'safety',
  'shield',
  'Defender next steps',
  'Help me keep track of the follow-up.',
  'Here are the steps we discussed.',
  'Follow-up checklist',
  'Choose what belongs on Your list.',
  'Review the account activity|Contact the support team|Check back tomorrow',
  'Add',
  'Added to Your list',
  'Make each checklist action independent. An added step should expose Undo without moving the others.',
  { kind: 'steps', old: 'Do these today. Add each to your list:' }
);
group = 'Access & tools';
add(
  'read',
  'eye',
  'Allow file reading',
  'Look for my notes from the summit.',
  'I need file access to search the folders you picked.',
  'Open files when you ask?',
  'Changes a setting for future chats',
  'Uuli can open files, folder listings and repository history for your questions. Review access in Settings.',
  'Allow reading',
  'Reading enabled',
  'Make the lifetime of permission explicit. Opening and changing files are different decisions.',
  { place: 'bar', old: 'Let Uuli open files', open: true, noUndo: true }
);
add(
  'writes',
  'pencil',
  'Allow file changes',
  'Can you save a new copy?',
  'File changes are turned off.',
  'Allow file changes when you ask?',
  'Future chats · Approved folders only',
  'Requested changes can happen immediately. Other changes wait for review. Manage this in Settings.',
  'Allow changes',
  'Changes enabled',
  'Keep ongoing access distinct from a single save.',
  { place: 'bar', old: 'Let Uuli change files', open: true, noUndo: true }
);
add(
  'addRead',
  'folder-plus',
  'Add a folder',
  'Find the budget in the Summit folder.',
  'Summit is outside my current folders.',
  'Add Summit to readable folders?',
  'Documents / Summit',
  'Uuli will include this folder in future reads and retry your question.',
  'Add folder',
  'Folder added',
  'Show the retry as part of the action and label ongoing access.',
  { old: 'Let Uuli read Documents / Summit?', open: true, noUndo: true }
);
add(
  'titles',
  'folder',
  'Read file contents',
  'What’s in the agenda?',
  'This folder is set to titles and dates only.',
  'Read the files in Summit?',
  'Documents / Summit',
  'Changes this folder from titles and dates to full contents for future reads.',
  'Read files',
  'File contents allowed',
  'A broader permission needs an explicit description of the change.',
  { old: 'Let Uuli read the files in Summit?', open: true, noUndo: true }
);
add(
  'permit',
  'key',
  'Approve an AI tool',
  'Check the project board for open design tasks.',
  'I need to ask the project board for a list of tasks.',
  'Allow a project search?',
  'Claude Code · Team board · This chat',
  'Tool     search_tasks\nProject    Summit\nFilter     Status is open and owner is Design',
  'Allow search',
  'Search allowed',
  'Lead with the effect of the tool. Preserve the tool name, arguments, duration and refusal option.',
  {
    old: 'Your AI wants to use search_tasks on Team board',
    oldAct: 'Allow',
    warning: 'The tool will receive this request. Unanswered requests expire.',
    open: true,
    noUndo: true
  }
);
add(
  'install',
  'box',
  'Install a tool',
  'Make a PDF from this outline.',
  'The requested converter is missing.',
  'Install Pandoc?',
  'Homebrew · pandoc',
  'brew install pandoc',
  'Install Pandoc',
  'Pandoc installed',
  'Display the software source, exact command and reason. Uninstall is a distinct action.',
  {
    kind: 'install',
    old: 'Waiting for your Install',
    oldAct: 'Install',
    open: true,
    warning: 'Installation can run software on your Mac outside the project folder.'
  }
);
group = 'Project work';
add(
  'work',
  'briefcase',
  'Work session',
  'Work on the Summit website with me.',
  '',
  'Start a work session?',
  'Summit site · This chat · Up to 8 hours',
  'Uuli can edit files in this repo as it works. Commands run in a sandbox. Downloads and commits need separate permission.',
  'Start session',
  'Session active',
  'Keep time, project and scope in one persistent strip above the composer. Stop must remain visible.',
  {
    place: 'bar',
    kind: 'session',
    old: 'Let Uuli work in Summit site for this chat?',
    oldAct: 'Let Uuli work here',
    open: true,
    noUndo: true
  }
);
add(
  'command',
  'app',
  'Run a command',
  'Generate the site preview.',
  'I prepared the local build command.',
  'Build the site?',
  'Summit site · Local sandbox',
  'npm run build',
  'Run build',
  'Build finished',
  'Show the exact command before approval, followed by the exit status and output.',
  {
    ...file,
    oldAct: 'Apply this change',
    review: 'Command',
    warning: 'This command can change files inside the repository.',
    after: ['View output'],
    noUndo: true,
    open: true
  }
);
add(
  'check',
  'check',
  'Check results',
  'Check whether everything still passes.',
  'The checks finished.',
  'Website checks',
  'Summit site · 8 seconds',
  'npm test\n\n42 tests passed · 0 failed\nExit code 0',
  'Run checks',
  'All checks passed',
  'Summarize a successful check and tuck logs under a disclosure. Avoid an Undo that cannot reverse anything.',
  { kind: 'receipt', noUndo: true, after: ['View output'], old: 'What Uuli changed' }
);
add(
  'commit',
  'layers',
  'Local commit',
  'Commit just the agenda updates.',
  'Two files are ready to commit locally.',
  'Commit 2 files?',
  'Summit site · Local only',
  'Update the agenda and keynote time',
  'Commit locally',
  'Committed locally',
  'Show the file count and commit message. Say that this will not push to a remote.',
  {
    place: 'bar',
    kind: 'form',
    review: 'Files included',
    context: 'agenda.md\nindex.html',
    old: 'Commit 2 files',
    oldAct: 'Commit, no push',
    warning: 'No push. Both files stay local.',
    noUndo: true,
    cancel: 'Cancel'
  }
);
group = 'Progress & conversation';
add(
  'progress',
  'sparkle',
  'Live activity',
  'Compare the two versions and find changes.',
  '',
  'Comparing your documents',
  '3 activities · 8 operations',
  'Searched your files  ×3|Opened a file  ×4|Reading changes…',
  'Finish preview',
  'Finished in 18 seconds',
  'Keep the active step last. Completed work collapses to a short summary with counts.',
  { kind: 'progress', old: 'Reading changes…', noUndo: true }
);
add(
  'debug',
  'eye',
  'Turn details',
  'How did you get that answer?',
  'I used the agenda and our last conversation.',
  'What this turn saw',
  'Dev only · Local diagnostics',
  '2 sources · 4 tool calls\n\nRead Agenda.md\nLooked up the rehearsal conversation',
  'Show details',
  'Details open',
  'Keep debugging separate from normal activity. No private prompt content appears in this example.',
  { kind: 'debug', old: 'What this turn saw', noUndo: true }
);
add(
  'deleteChat',
  'trash',
  'Delete a chat',
  'Delete this conversation.',
  '',
  'Delete “Summit planning”?',
  'One conversation · 12 messages',
  'This removes the chat and its messages. Notes already saved to What matters remain.',
  'Delete chat',
  'Conversation deleted',
  'Put destructive chat management in a confirmation with the exact scope, separate from content actions.',
  { open: true, risk: true, noUndo: true, cancel: 'Cancel', old: 'Delete this chat?' }
);
add(
  'reaction',
  'heart',
  'Remove a reaction',
  'We got the venue!',
  '',
  '🎉  Uuli reacted to this message',
  'Tap to remove the reaction.',
  '',
  'Remove reaction',
  'Reaction removed',
  'Keep a small reaction attached to the user message. Removing one should feel immediate.',
  { place: 'user', old: 'Take it back', noUndo: true }
);
add(
  'readAloud',
  'speaker',
  'Read answers aloud',
  'Read your next answer to me.',
  'I can read new replies while we chat.',
  'Read new replies aloud?',
  'This conversation · Uuli voice',
  'This preview stays silent.',
  'Turn on reading',
  'Reading enabled',
  'Make voice state easy to spot in the chat header. This example plays no audio.',
  { old: 'Read aloud', open: true }
);
add(
  'dictation',
  'mic',
  'Dictate a question',
  'Use the microphone to ask Uuli.',
  '',
  'Review the transcript',
  'Sample transcript · Microphone off',
  'When should I leave for the summit?',
  'Use transcript',
  'Placed in the composer',
  'Let someone edit before sending. The preview never requests microphone access.',
  { kind: 'form', place: 'bar', old: 'Dictate', cancel: 'Cancel' }
);
add(
  'history',
  'clock',
  'Review activity',
  'Check the website against our agenda.',
  'The start times match.',
  '6 actions in 21 seconds',
  'Agenda.md · Summit website',
  'Searched your files ×2\nOpened Agenda.md\nRead summit.example from this Mac\nChecked your calendar\nCompared the times',
  'Review activity',
  'Activity visible',
  'Show a short summary first and reveal page details on demand. Keep this separate from approvals.',
  {
    kind: 'history',
    old: 'Searched your files, opened a file and checked a web page · 21 s',
    noUndo: true
  }
);
add(
  'outside',
  'key',
  'One-time permission',
  'Make a draft in the project board.',
  'The board needs your permission for this request.',
  'Create one card in Summit?',
  'Claude Code · Team board · This request only',
  'Title    Confirm the room\nList     Planning\nOwner    Maya',
  'Allow once',
  'Card created',
  'When an outside tool changes something, show the precise destination and how long approval lasts.',
  {
    old: 'Your AI wants to use create_card on Team board',
    warning: 'The card will be visible to project members.',
    open: true,
    noUndo: true
  }
);
add(
  'chain',
  'layers',
  'Several actions together',
  'Save the brief, put the review on my calendar and remind me to invite Maya.',
  'The reminder is on your list. Two decisions are still open.',
  'Summit follow-up',
  '2 approvals · 1 completed',
  '',
  'Review',
  'All actions reviewed',
  'Group related work under one answer. Keep each decision independent, and preserve the receipt as the remaining actions move up.',
  { kind: 'chain', old: 'What Uuli changed' }
);
const states = new Map();
let index = 0,
  modern = true,
  compact = false,
  timer;
const current = () => cases[index];
function initial(c) {
  return {
    status: c.kind === 'receipt' ? 'done' : 'ready',
    text: c.body,
    flags: [],
    draft: '',
    downloads: false,
    commits: false
  };
}
function state() {
  if (!states.has(index)) states.set(index, initial(current()));
  return states.get(index);
}
function flash(t) {
  const el = $('.toast');
  el.textContent = t;
  el.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (el.hidden = true), 2400);
}
function list() {
  const q = $('#search').value.trim().toLowerCase();
  let title = '',
    html = '';
  cases.forEach((c, i) => {
    if (
      q &&
      ![c.group, c.name, c.title, c.act, c.prompt, c.sub].join(' ').toLowerCase().includes(q)
    )
      return;
    if (c.group !== title) {
      title = c.group;
      html += '<h3>' + title + '</h3>';
    }
    html +=
      '<button data-i="' +
      i +
      '" ' +
      (i === index ? 'aria-current="page"' : '') +
      '>' +
      I(c.icon) +
      esc(c.name) +
      '<span class="count">' +
      (states.get(i)?.status === 'done' && c.kind !== 'receipt'
        ? '✓'
        : String(i + 1).padStart(2, '0')) +
      '</span></button>';
  });
  $('nav').innerHTML = html || '<p class="safe">No examples found. Try “files” or “task”.</p>';
}
function detail(t) {
  return (
    '<div class="detail">' +
    esc(t)
      .split('\n')
      .map((s) =>
        s.startsWith('+') || s.startsWith('✓')
          ? '<span class="plus">' + s + '</span>'
          : s.startsWith('- ')
            ? '<span class="minus">' + s + '</span>'
            : s
      )
      .join('\n') +
    '</div>'
  );
}
function more(label, t) {
  return '<details><summary>' + esc(label) + '</summary>' + detail(t) + '</details>';
}
function identity(c, heading, sub, mode = '') {
  if (!modern)
    return (
      '<h3>' +
      esc(mode ? heading : c.old || heading) +
      '</h3><p class="description">' +
      esc(sub) +
      '</p>'
    );
  return (
    '<div class="identity"><div class="badge ' +
    (c.risk && mode === '' ? 'danger' : '') +
    '">' +
    I(mode === 'Done' ? 'check' : mode === 'Needs attention' ? 'alert' : c.icon) +
    '</div><div class="heading"><div class="label ' +
    (c.risk && !mode ? 'danger' : '') +
    '">' +
    esc(
      mode ||
        (c.kind === 'draft'
          ? 'Ready to review'
          : c.kind === 'steps'
            ? 'Suggested actions'
            : c.kind === 'progress'
              ? 'Working'
              : c.kind === 'answer'
                ? 'Source'
                : c.kind === 'mine'
                  ? 'Message'
                  : c.id === 'queue'
                    ? 'Queued'
                    : c.kind === 'debug'
                      ? 'Details'
                      : c.group === 'Access & tools'
                        ? 'Permission requested'
                        : c.kind === 'note'
                          ? 'Suggested note'
                          : 'Your review')
    ) +
    '</div><h2>' +
    esc(heading) +
    '</h2><p class="description">' +
    esc(sub) +
    '</p></div></div>'
  );
}
function warning(c) {
  return c.warning ? '<p class="notice">' + I('info') + esc(c.warning) + '</p>' : '';
}
function buttons(h) {
  return '<div class="actions foot">' + h + '</div>';
}
function card(c, s) {
  let h = '',
    kind = c.kind,
    body = s.text;
  const cancel = B('skip', c.cancel || 'Not now');
  const submit = B(
    'accept',
    modern ? c.act : c.oldAct || c.act,
    'primary' + (c.risk ? ' destructive' : '')
  );
  const primary = (a, t) => B(a, t, 'primary');
  const undo = c.noUndo ? '' : B('undo', kind === 'install' ? 'Uninstall' : 'Undo', 'link', 'undo');
  let status = s.status;
  if (status === 'skip' || status === 'undo') {
    const what =
      status === 'skip'
        ? c.id === 'batch'
          ? 'Two changes discarded. Brief.md is still saved.'
          : c.cancel === 'Discard'
            ? 'Draft discarded. Nothing saved.'
            : 'No action taken.'
        : kind === 'install'
          ? 'Pandoc uninstalled'
          : kind === 'session'
            ? 'Session stopped'
            : 'Change undone';
    return (
      '<div class="summary">' +
      I(status === 'skip' ? 'x' : 'undo') +
      '<span>' +
      esc(what) +
      '</span>' +
      B('reset', 'Try again', 'link') +
      '</div>'
    );
  }
  if (status === 'error')
    return (
      '<div class="card error">' +
      identity(c, 'Couldn’t finish this action', c.title, 'Needs attention') +
      '<p class="notice">The request stopped before it completed. ' +
      (c.id === 'permit' ? 'This permission has expired.' : 'Your original content is unchanged.') +
      '</p>' +
      buttons(primary('reset', 'Review again') + B('skip', 'Dismiss')) +
      '</div>'
    );
  if (kind === 'chain' && status === 'ready') {
    const actions = [
      ['Project brief.pdf', 'Documents / Summit', 'Save PDF', 'Saved'],
      ['Design review', 'Thursday · 3 PM · Team calendar', 'Add event', 'Added'],
      ['Invite Maya', 'Your list · Due tomorrow', 'Add task', 'Added']
    ];
    return (
      '<div class="card ' +
      (modern ? '' : 'legacy') +
      '"><h3>' +
      esc(c.title) +
      '</h3>' +
      actions
        .map((v, i) => {
          const done = i === 2 ? !s.flags.includes(i) : s.flags.includes(i);
          return (
            '<div class="row spread"><div><b>' +
            v[0] +
            '</b><div class="meta">' +
            v[1] +
            '</div></div><div class="actions">' +
            (done
              ? '<span class="done">' +
                I('check') +
                ' ' +
                v[3] +
                '</span>' +
                B('step:' + i, 'Undo', 'link')
              : B('step:' + i, v[2], 'outline')) +
            '</div></div>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  if (status === 'done') {
    if (kind === 'session') {
      h = identity(
        c,
        'Working in Summit site',
        'This chat · 7 hr 58 min left · ' +
          (s.downloads ? 'Downloads allowed' : 'No network access'),
        'Session active'
      );
      h += buttons(
        B('downloads', s.downloads ? 'Stop downloads' : 'Allow downloads', 'outline') +
          B('commits', s.commits ? 'Ask before commits' : 'Allow commits', 'outline') +
          B('goto:commit', 'Commit 2 files', 'link') +
          B('undo', 'Stop', 'danger')
      );
    } else {
      let msg = s.receipt || c.done;
      if (kind === 'steps') msg = 'All steps added';
      const after = (c.after || []).map((t) => B('peek:' + t, t, 'link')).join('');
      if (
        kind === 'receipt' ||
        kind === 'note' ||
        kind === 'pick' ||
        c.place === 'user' ||
        kind === 'mine' ||
        kind === 'answer' ||
        kind === 'progress'
      ) {
        h =
          '<div class="summary">' +
          I('check', 'color:var(--ok)') +
          '<span><b>' +
          esc(msg) +
          '</b> · ' +
          esc(
            s.chosen ||
              (kind === 'note' || kind === 'still' || kind === 'progress'
                ? kind === 'progress'
                  ? c.title
                  : s.text
                : c.title)
          ) +
          '</span>' +
          after +
          undo +
          '</div>';
        if (kind === 'progress')
          h += more(
            '8 operations · 18 seconds',
            'Searched your files ×3\nOpened a file ×4\nRead changes ×1'
          );
        if (c.follow) h += buttons(primary('goto:' + c.follow, 'Review related task'));
        return h;
      }
      h = identity(
        c,
        msg,
        c.title +
          ' · ' +
          (kind === 'install'
            ? 'Installed with Homebrew'
            : kind === 'draft'
              ? 'Draft only'
              : c.id === 'command'
                ? 'Exit code 0'
                : c.id === 'batch'
                  ? '3 files'
                  : c.sub),
        'Done'
      );
      if (kind === 'form' || kind === 'draft') h += detail(s.text);
      if (c.id === 'batch')
        h += ['Brief.md', 'Schedule.md', 'Checklist copy.md']
          .map(
            (t, i) =>
              '<div class="row spread">' +
              esc(t) +
              (s.flags.includes(i)
                ? '<span class="meta">Undone</span>'
                : B('step:' + i, 'Undo', 'link')) +
              '</div>'
          )
          .join('');
      h += buttons(
        (c.follow ? primary('goto:' + c.follow, 'Review file') : '') +
          after +
          undo +
          (kind === 'draft' ? B('resetEd', 'Edit again', 'outline') : '') +
          (c.noUndo && !after && !c.follow ? B('reset', 'Replay example', 'link') : '')
      );
    }
  } else if (s.editing || kind === 'form') {
    h =
      identity(c, c.title, c.sub) +
      (c.context ? more(c.review, c.context) : '') +
      '<label><textarea id="field" rows="3" aria-label="Edit content" maxlength="600">' +
      esc(s.editing ? s.draft : s.text) +
      '</textarea></label>' +
      warning(c);
    h += buttons(
      s.editing
        ? primary('saveEdit', kind === 'draft' ? 'Save edit' : 'Keep edit') +
            B('cancelEdit', 'Cancel')
        : submit + cancel
    );
  } else {
    h = identity(c, c.title, c.sub);
    if (kind === 'steps' || kind === 'pick') {
      h += body
        .split('|')
        .map(
          (v, i) =>
            '<div class="row spread"><span>' +
            esc(v) +
            '</span>' +
            B(
              (kind === 'pick' ? 'pick:' : 'step:') + i,
              kind === 'pick' ? 'Mark done' : s.flags.includes(i) ? 'Undo' : 'Add',
              'outline',
              kind === 'pick' ? 'check' : s.flags.includes(i) ? 'undo' : 'plus'
            ) +
            '</div>'
        )
        .join('');
      if (kind === 'pick') h += cancel;
    } else if (kind === 'progress') {
      h +=
        body
          .split('|')
          .map(
            (v, i) =>
              '<div class="row flex ' +
              (i === 2 ? 'tone' : 'meta') +
              '">' +
              I(i === 2 ? 'refresh' : 'check') +
              esc(v) +
              '</div>'
          )
          .join('') + buttons(B('accept', 'Finish preview', 'outline'));
    } else if (kind === 'debug') h += more('Review turn', body);
    else if (kind === 'history')
      h +=
        more('Show all steps', body) + more('Page details', 'summit.example · Read from this Mac');
    else {
      if (body && kind !== 'mine')
        h += c.open ? detail(body) : more(c.review || 'Show details', body);
      h += warning(c);
      if (kind === 'draft')
        h +=
          buttons(
            primary('edit', modern ? 'Edit draft' : 'Edit') +
              B('copy', 'Copy', 'outline', 'copy') +
              B('goto:tone', 'Not like me')
          ) +
          '<div class="new">' +
          ['Shorter', 'Warmer', 'More direct'].map((t) => B('tone:' + t, t)).join('') +
          '</div>';
      else if (kind === 'mine')
        h += buttons(submit + B('remember', 'Keep as a note', 'outline') + B('copy', 'Copy'));
      else if (kind === 'answer')
        h += buttons(
          B('copy', 'Copy', 'outline', 'copy') + submit + B('goto:correct', 'That’s wrong')
        );
      else if (kind === 'still')
        h += buttons(submit + B('edit', 'Correct', 'outline') + B('forget', 'Forget'));
      else h += buttons(submit + (kind === 'note' ? B('edit', 'Edit', 'outline') : '') + cancel);
    }
  }
  return (
    '<section class="card ' +
    (status === 'done' ? 'success ' : '') +
    (modern ? '' : 'legacy') +
    '">' +
    h +
    '</section>'
  );
}
function exampleLink() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = current().id;
  return url.href;
}
function render(scroll = false) {
  const issue = new URL('https://github.com/uulicom/uuli/issues/new');
  const example = current();
  const view = [
    modern ? 'Current' : 'Previous',
    compact ? 'Compact' : 'Full width',
    state().status
  ].join(' · ');
  const ref = location.hostname.endsWith('.pages.github.io')
    ? exampleLink()
    : 'Chat lab #' + example.id;
  issue.searchParams.set('title', 'Chat actions · ' + example.name);
  issue.searchParams.set(
    'body',
    [
      ref,
      view,
      '',
      'What could be clearer?',
      '',
      'What would you change?',
      '',
      'Please use fictional examples only.'
    ].join('\n')
  );
  $('#proposal').href = issue.href;

  const c = current(),
    s = state();
  $('#heading').innerHTML =
    '<div class="eyebrow">' + esc(c.group) + '</div><h1>' + esc(c.name) + '</h1>';
  $('#index').textContent = index + 1 + ' / ' + cases.length;
  $('#mobile').value = index;
  $('#why').textContent = modern
    ? c.why
    : 'Approximation of the existing card with fictional content. Switch to Proposed to compare.';
  $('#state').innerHTML = [
    ['ready', c.kind === 'receipt' ? 'Before' : 'Initial'],
    ['done', 'Completed'],
    ['skip', 'Declined'],
    ['error', 'Failed'],
    ...(!c.noUndo || c.kind === 'session' ? [['undo', 'Undone']] : [])
  ]
    .map(([v, n]) => '<option value="' + v + '">' + n + '</option>')
    .join('');
  $('#state').value = s.status;
  $('[data-act="new"]').setAttribute('aria-pressed', modern);
  $('[data-act="old"]').setAttribute('aria-pressed', !modern);
  $('#width').textContent = compact ? 'Full width' : 'Compact';
  document.body.classList.toggle('narrow', compact);
  const copy =
    '<div class="tools">' +
    B('copy', 'Copy', '', 'copy') +
    B('goto:answer', 'Answer actions') +
    B(
      c.id === 'history' ? 'goto:progress' : 'goto:history',
      c.id === 'history' ? 'Live activity' : 'View activity'
    ) +
    '</div>';
  const waiting =
    c.kind === 'chain'
      ? 2 - s.flags.filter((i) => i !== 2).length + Number(s.flags.includes(2))
      : 0;
  let reply =
    c.kind === 'chain' && s.status === 'ready'
      ? '<div class="reply">' +
        (waiting
          ? waiting + (waiting === 1 ? ' action needs' : ' actions need') + ' your review.'
          : 'All three actions are complete.') +
        '</div>'
      : c.reply
        ? '<div class="reply">' + esc(c.reply) + '</div>'
        : '';
  let panel = card(c, s);
  const composer =
    '<div class="compose" aria-hidden="true"><span>' +
    (c.id === 'dictation' && s.status === 'done' ? esc(s.text) : 'Message Uuli') +
    '</span>' +
    I('mic') +
    '<div class="send">' +
    I('arrow-right', 'transform:rotate(-90deg)') +
    '</div></div>';
  $('#scene').innerHTML =
    '<div class="' +
    (c.place === 'user' ? 'user' : '') +
    '"><div class="turn">' +
    esc(c.prompt) +
    '</div>' +
    (c.place === 'user' ? panel + reply : c.place === 'bar' ? reply + panel : reply + panel) +
    '</div>' +
    (!c.place && !['draft', 'answer'].includes(c.kind) ? copy : '') +
    composer;
  if ($('#field')) {
    const field = $('#field');
    const update = () => {
      const x = $('#scene .primary');
      if (x) x.disabled = !field.value.trim();
      if (s.editing) s.draft = field.value;
      else s.text = field.value;
    };
    field.oninput = update;
    update();
    if (s.editing) field.focus();
  }
  list();
  if (scroll) {
    $('nav [aria-current]')?.scrollIntoView({ block: 'nearest' });
    $('.thread').scrollTop = 0;
  }
}
let navTimer;
function jump(i) {
  index = (i + cases.length) % cases.length;
  clearTimeout(navTimer);
  navTimer = setTimeout(() => history.replaceState(null, '', '#' + cases[index].id), 180);
  $('#search').value = '';
  render(true);
}
function act(a) {
  if (a === 'link') {
    const url = exampleLink();
    const fallback = () => window.prompt('Copy this example link', url);
    if (!navigator.clipboard) return fallback();
    return navigator.clipboard.writeText(url).then(() => flash('Example link copied'), fallback);
  }

  const c = current(),
    s = state();
  if (a.startsWith('goto:')) return jump(cases.findIndex((v) => v.id === a.slice(5)));
  if (a.startsWith('peek:')) {
    const t = a.slice(5);
    const v =
      t === 'View output'
        ? c.id === 'command'
          ? 'Build complete · 0 errors'
          : c.body
        : t === 'Show in Finder'
          ? 'Documents / ' + c.title
          : t === 'View task'
            ? c.title + ' · Thursday'
            : c.body;
    $('#scene .ghost')?.remove();
    const div = document.createElement('div');
    div.className = 'ghost';
    div.innerHTML = detail(v);
    $('#scene .compose').before(div);
    return;
  }
  if (a.startsWith('tone:')) {
    s.text = {
      Shorter: 'Friday at 10 by the west entrance?',
      Warmer:
        'Hey Maya! Looking forward to our walk. Does Friday at 10 by the west entrance still work?',
      'More direct': 'Maya, let’s meet at the west entrance on Friday at 10.'
    }[a.slice(5)];
    return render();
  }
  if (a.startsWith('step:')) {
    const n = Number(a.slice(5));
    if (c.id === 'batch' && s.flags.includes(n)) return flash('This change is already undone.');
    s.flags = s.flags.includes(n) ? s.flags.filter((x) => x !== n) : [...s.flags, n];
    return render();
  }
  if (a.startsWith('pick:')) {
    s.status = 'done';
    s.chosen = c.body.split('|')[Number(a.slice(5))];
    return render();
  }
  switch (a) {
    case 'old':
      modern = false;
      break;
    case 'new':
      modern = true;
      break;
    case 'width':
      compact = !compact;
      break;
    case 'reset':
      states.delete(index);
      break;
    case 'edit':
      s.editing = true;
      s.draft = s.text;
      break;
    case 'cancelEdit':
      s.editing = false;
      break;
    case 'saveEdit':
      s.text = s.draft.trim();
      s.editing = false;
      if (c.kind === 'draft' || c.kind === 'still') {
        s.status = 'done';
        if (c.kind === 'still') s.receipt = 'Correction saved';
      }
      break;
    case 'skip':
      s.status = 'skip';
      break;
    case 'accept':
      s.status = 'done';
      break;
    case 'remember':
      s.status = 'done';
      s.receipt = 'Saved as a note';
      break;
    case 'forget':
      s.status = 'done';
      s.receipt = 'Forgotten';
      break;
    case 'undo':
      s.status = 'undo';
      break;
    case 'copy':
      return flash('Copy preview · Clipboard unchanged');
    case 'next':
      return jump(index + 1);
    case 'prev':
      return jump(index - 1);
    case 'downloads':
      s.downloads = !s.downloads;
      break;
    case 'commits':
      s.commits = !s.commits;
      break;
    case 'resetEd':
      s.status = 'ready';
      s.draft = s.text;
      s.editing = true;
      break;
  }
  render();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.i !== undefined) return jump(+b.dataset.i);
  act(b.dataset.act);
});
document.addEventListener('keydown', (e) => {
  if (
    ['SELECT', 'TEXTAREA', 'INPUT'].includes(e.target.tagName) ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey
  )
    return;
  if (e.key === 'ArrowRight') jump(index + 1);
  if (e.key === 'ArrowLeft') jump(index - 1);
  if (e.key === '/') {
    e.preventDefault();
    $('#search').focus();
  }
});
$('#glass').innerHTML = I('search');
$('#prev').innerHTML = I('chevron-right', 'transform:rotate(180deg)');
$('#next').innerHTML = I('chevron-right');
$('#reset').innerHTML = I('refresh') + 'Reset';
$('#search').oninput = list;
$('#search').onkeydown = (e) => {
  if (e.key === 'Enter') $('nav button')?.click();
};
$('#state').onchange = (e) => {
  const s = state();
  s.status = e.target.value;
  s.editing = false;
  s.receipt = '';
  render();
};
$('#mobile').innerHTML = cases
  .map((c, i) => '<option value="' + i + '">' + (i + 1) + ' · ' + esc(c.name) + '</option>')
  .join('');
$('#mobile').onchange = (e) => jump(+e.target.value);
function fromHash() {
  clearTimeout(navTimer);
  index = Math.max(
    0,
    cases.findIndex((c) => c.id === location.hash.slice(1))
  );
  $('#search').value = '';
}
window.addEventListener('hashchange', () => {
  fromHash();
  render(true);
});
fromHash();
render(true);
