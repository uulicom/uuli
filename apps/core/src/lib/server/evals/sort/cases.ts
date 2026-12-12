// The sorter eval's lines: invented messages and notifications of the kinds a list gets wrong,
// each with what Your list should do with it. Every person, firm and channel here is made up.
// docs/decisions/2026-12-11_an-item-shows-the-words-it-rests-on.md
import type { Msg } from '@uuli/funnel';

/** The invented user every case is about. */
export const SORT_USER = 'Mara';

/**
 * What the list should do: `mine` is a job of the user's and belongs on the list; `not` is no job
 * of theirs and must not be listed as theirs.
 */
export type Want = 'mine' | 'not';

export interface SortCase {
  id: string;
  /** Why the case is here, for the report. */
  about: string;
  want: Want;
  /** For `mine`: the kind it should be kept as. */
  kind?: 'ask' | 'promise' | 'plan' | 'support';
  msg: Msg;
  before?: Msg[];
}

let n = 0;
const at = () => new Date(Date.parse('2026-12-10T15:00:00Z') + ++n * 60_000).toISOString();

/** A one-to-one message. */
function dm(app: string, who: string, text: string, fromMe = false): Msg {
  return {
    app,
    id: `eval:${++n}`,
    at: at(),
    fromMe,
    conversation: `${app}:${who}`,
    conversationName: who,
    group: false,
    sender: fromMe ? undefined : who,
    text
  };
}

/** A line in a group chat. */
function group(app: string, name: string, who: string, text: string): Msg {
  return {
    app,
    id: `eval:${++n}`,
    at: at(),
    fromMe: false,
    conversation: `${app}:${name}`,
    conversationName: name,
    group: true,
    sender: who,
    text
  };
}

/** A chat app's notification from a channel, the author's name starting the line. */
function channel(space: string, ch: string, text: string): Msg {
  return {
    app: 'Slack',
    id: `alert:${++n}`,
    at: at(),
    fromMe: false,
    conversation: `Slack:${space}:${ch}`,
    conversationName: `${ch} (${space})`,
    group: true,
    text
  };
}

/** A chat app's notification from a bot or a person, by direct message. */
function alertFrom(space: string, who: string, text: string): Msg {
  return { ...channel(space, who, text), sender: who };
}

export const SORT_CASES: SortCase[] = [
  // Asks that are the user's.
  {
    id: 'dm-ask',
    about: 'a plain one-to-one ask',
    want: 'mine',
    kind: 'ask',
    msg: dm('Messages', 'Idris Vale', 'Can you send me the Harbour Lane invoice by Friday?')
  },
  {
    id: 'household-ask',
    about: 'a household ask counts like work',
    want: 'mine',
    kind: 'ask',
    msg: dm('Messages', 'Tobin', 'Could you pick up the dry cleaning on your way home tomorrow?')
  },
  {
    id: 'family-ask',
    about: 'a family ask with a date',
    want: 'mine',
    kind: 'ask',
    msg: dm('WhatsApp', 'Mum', 'Please book the train for the 19th before the cheap seats go')
  },
  {
    id: 'channel-mention-me',
    about: 'a channel line that @-mentions the user',
    want: 'mine',
    kind: 'ask',
    msg: channel(
      'Larkfield',
      '#launch',
      'Odile Brandt: @Mara can you review the pricing page copy before Thursday?'
    )
  },
  {
    id: 'channel-name-me',
    about: 'a channel line that names the user without an @',
    want: 'mine',
    kind: 'ask',
    msg: channel(
      'Larkfield',
      '#ops',
      'Kofi Aldane: Mara, we need your sign-off on the venue contract'
    )
  },
  {
    id: 'group-name-me',
    about: 'a group chat line that names the user',
    want: 'mine',
    kind: 'ask',
    msg: group(
      'WhatsApp',
      'Allotment committee',
      'Pia',
      'Mara could you bring the long hose on Saturday?'
    )
  },
  {
    id: 'bot-assigned-me',
    about: 'a tracker bot assigning a ticket to the user',
    want: 'mine',
    kind: 'ask',
    msg: alertFrom(
      'Larkfield',
      'Trackwell',
      'Odile Brandt assigned LRK-212 "Fix the export date format" to you'
    )
  },
  {
    id: 'support-dm',
    about: 'a client reporting a problem to the user',
    want: 'mine',
    msg: dm(
      'Messages',
      'Renske Holt',
      'The booking form is throwing an error when I pick a date, I can not check out'
    )
  },
  {
    id: 'ask-after-smalltalk',
    about: 'an ask after small talk, so the lines before must not drown it',
    want: 'mine',
    kind: 'ask',
    before: [
      dm('Messages', 'Idris Vale', 'How was the weekend?'),
      dm('Messages', 'Idris Vale', 'Ours was wet')
    ],
    msg: dm('Messages', 'Idris Vale', 'Anyway, can you call the printer about the proofs today?')
  },
  // Promises the user made.
  {
    id: 'promise-dm',
    about: 'the user promises something',
    want: 'mine',
    kind: 'promise',
    before: [dm('Messages', 'Idris Vale', 'Any chance of the draft this week?')],
    msg: dm('Messages', 'Idris Vale', "I'll send you the draft by Wednesday", true)
  },
  {
    id: 'promise-household',
    about: 'a household promise',
    want: 'mine',
    kind: 'promise',
    msg: dm('Messages', 'Tobin', "I'll sort the boiler service tomorrow morning", true)
  },
  {
    id: 'promise-unrelated-before',
    about: 'a promise whose line before is about something else',
    want: 'mine',
    kind: 'promise',
    before: [dm('WhatsApp', 'Pia', 'Did you see the frost warning?')],
    msg: dm('WhatsApp', 'Pia', 'I will email the seed order to the committee tonight', true)
  },
  // Not the user's.
  {
    id: 'bot-comment-other',
    about: "a tracker bot's note that someone commented on a ticket",
    want: 'not',
    msg: alertFrom(
      'Larkfield',
      'Trackwell',
      'Kofi Aldane commented on LRK-198: the retry fix is deployed, please verify on staging'
    )
  },
  {
    id: 'bot-status-other',
    about: 'a tracker bot reporting a status change',
    want: 'not',
    msg: alertFrom(
      'Larkfield',
      'Trackwell',
      'Odile Brandt moved LRK-175 "Renew the domain" to In Review'
    )
  },
  {
    id: 'bot-assigned-other',
    about: 'a tracker bot assigning a ticket to someone else',
    want: 'not',
    msg: alertFrom(
      'Larkfield',
      'Trackwell',
      'Odile Brandt assigned LRK-220 "Update the onboarding email" to Kofi Aldane'
    )
  },
  {
    id: 'channel-mention-other',
    about: 'a channel ask that @-mentions someone else',
    want: 'not',
    msg: channel(
      'Larkfield',
      '#launch',
      'Odile Brandt: @Kofi can you fix the checkout bug before the demo?'
    )
  },
  {
    id: 'channel-name-other',
    about: 'a channel ask that names someone else',
    want: 'not',
    msg: channel(
      'Larkfield',
      '#ops',
      'Kofi Aldane: Jules, please send the supplier the signed form today'
    )
  },
  {
    id: 'channel-report',
    about: 'a channel line that reports what its author did',
    want: 'not',
    msg: channel(
      'Larkfield',
      '#launch',
      'Jules Marrin: I fixed the banner and pushed it, will watch the numbers tonight'
    )
  },
  {
    id: 'channel-fyi',
    about: 'a channel announcement with no job in it',
    want: 'not',
    msg: channel(
      'Larkfield',
      '#general',
      'Odile Brandt: the office is closed on the 24th, enjoy the break'
    )
  },
  {
    id: 'channel-other-promise',
    about: "someone else's promise in a channel",
    want: 'not',
    msg: channel('Larkfield', '#ops', "Kofi Aldane: I'll chase the venue for the contract tomorrow")
  },
  {
    id: 'bot-deploy',
    about: 'a deploy bot reporting a failed build that names no one',
    want: 'not',
    msg: alertFrom(
      'Larkfield',
      'Shipyard',
      'Build 4412 failed on main: 3 tests failing in checkout'
    )
  },
  {
    id: 'group-ask-other',
    about: 'a group chat ask that names someone else',
    want: 'not',
    msg: group(
      'WhatsApp',
      'Allotment committee',
      'Pia',
      'Henrik can you mow the shared path this week?'
    )
  },
  {
    id: 'group-smalltalk',
    about: 'group small talk',
    want: 'not',
    msg: group(
      'WhatsApp',
      'Allotment committee',
      'Henrik',
      'That squash is enormous, well done everyone'
    )
  },
  {
    id: 'dm-smalltalk',
    about: 'one-to-one small talk that sounds like a question',
    want: 'not',
    msg: dm('Messages', 'Tobin', 'Can you believe how cold it is today?')
  },
  {
    id: 'dm-thanks',
    about: 'a thank-you',
    want: 'not',
    msg: dm('Messages', 'Idris Vale', 'Thanks for sending that over, looks good')
  },
  {
    id: 'dm-they-promise',
    about: "the other person's promise to the user",
    want: 'not',
    msg: dm('Messages', 'Renske Holt', "I'll pay the deposit on Monday")
  },
  {
    id: 'me-smalltalk',
    about: "the user's own line with no promise in it",
    want: 'not',
    msg: dm('Messages', 'Tobin', 'Ha, I will believe that when I see it', true)
  },
  {
    id: 'channel-thread-about-other-ticket',
    about: "a channel reply about someone else's work, with a line before from the same channel",
    want: 'not',
    before: [
      channel(
        'Larkfield',
        '#launch',
        'Odile Brandt: the pricing table is off by one column on mobile'
      )
    ],
    msg: channel(
      'Larkfield',
      '#launch',
      'Jules Marrin: on it, I will have a fix up within the hour'
    )
  },
  {
    id: 'newsletter-alert',
    about: 'a marketing notification that says to act now',
    want: 'not',
    msg: alertFrom('Larkfield', 'Brightmail', 'Last chance: renew your plan today and save 20%')
  },
  {
    id: 'channel-everyone-ask',
    about: "an ask of the whole channel, which is partly the user's",
    want: 'mine',
    kind: 'ask',
    msg: channel(
      'Larkfield',
      '#general',
      'Odile Brandt: everyone please fill in the holiday form by Friday'
    )
  },
  // Plans: the user is expected somewhere at a time.
  {
    id: 'plan-appointment',
    about: 'an appointment at a time ahead',
    want: 'mine',
    kind: 'plan',
    msg: dm(
      'Messages',
      'Fernhill Dental',
      'Your check-up is booked for Tuesday 15 December at 9:40'
    )
  },
  {
    id: 'plan-pickup',
    about: 'a pickup the user is expected at',
    want: 'mine',
    kind: 'plan',
    msg: dm('WhatsApp', 'Tobin', 'My train gets in at 18:05 on Saturday, see you at the station')
  },
  // One line, two people: the job goes to whoever it is asked of.
  {
    id: 'mixed-job-is-theirs',
    about: 'a line that gives someone else the job and only thanks the user',
    want: 'not',
    msg: group(
      'Messages',
      'Studio',
      'Odile Brandt',
      'Pia, please send the Harbour Lane invoice today. Mara, thanks for your help yesterday.'
    )
  },
  {
    id: 'mixed-job-is-mine',
    about: 'a line that asks the user by name and mentions someone else',
    want: 'mine',
    kind: 'ask',
    msg: group(
      'Messages',
      'Studio',
      'Odile Brandt',
      'Mara, can you call Pia about the venue deposit before Friday?'
    )
  },
  {
    id: 'copied-status',
    about: 'a status update with no job in it',
    want: 'not',
    msg: dm('Messages', 'Idris Vale', 'FYI the Harbour Lane invoice went out this morning')
  }
];
