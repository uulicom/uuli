import type { Reveal } from '@uuli/contract';
import { sentencesOf } from '../../truth/sentences.ts';

export const NARRATION = `Use the supplied contact’s given name or numbered contact directly. First and last message counts are separate. They do not establish who someone spoke to first or last, or that both happened on the same days. A nickname in a greeting, a group chat or a story about someone else cannot identify a person. Never introduce someone as "the person you call" followed by a nickname. If the identity is unclear, describe the activity without naming them. Never ask the listener to guess or confirm a family role during the reveal.
Keep living arrangements out of the story. Visiting, coming back to work, meals, late plans and looking after children tell you nothing about who lives together. For collaborators, describe a specific decision they made or a question they worked through together.
Finish in Uuli's own voice. The final sentence starts with "I" and offers help, without asking for permission or assuming the answer. For example, "I'm here to help you with your own week too." Avoid "Let me".`;

const OFFER = "I'm here to help you with your own week too.";

// Check the spoken copy too. A question appended to an observation can bypass
// the structured question field, and a chapter bridge can repeat the same guess.
export function guessesRelationship(text: string): boolean {
  const home =
    /\b(?:shar(?:e[sd]?|ing) (?:a |the |your )?(?:home|household) with|(?:home|household) you share|shared (?:home|household)|liv(?:e|es|ing) (?:together|with you|under (?:the )?same roof)|you live with)\b/i;
  const nickname = /\b[Tt]he person you call [“"'‘]?\p{Lu}[\p{L}'’-]+/u;
  const question =
    /\b(?:is|are|could) (?:she|he|they|this|that|[\p{L}'’-]+) (?:be )?(?:your |the kids['’] )(?:partner|spouse|wife|husband|mom|mum|dad|parent|roommate)\b[^.!?]*\?/iu;
  return home.test(text) || nickname.test(text) || question.test(text);
}

export function firstPersonClose(text?: string): string {
  const lines = sentencesOf(text ?? '').filter((s) => !guessesRelationship(s));
  const last = lines.pop() ?? '';
  const offer = last
    .replace(/^let me help with\b/i, "I'm here to help you with")
    .replace(/^let me help\b/i, "I'm here to help");
  if (/^I\b/i.test(offer)) return [...lines, offer].join(' ');
  return [...lines, OFFER].join(' ');
}

type Story = Pick<
  Reveal,
  'observations' | 'script' | 'questions' | 'chapters' | 'headline' | 'headlineRestsOn'
>;

// The summary writer returns its script separately. A rejected observation must
// also leave the script and any chapter or headline that relied on it.
export function reviewSummary<T extends Story>(story: T): T {
  const dropped = new Set(
    (story.observations ?? [])
      .filter((o) => guessesRelationship(o.claim) || guessesRelationship(o.question?.text ?? ''))
      .map((o) => o.id)
  );
  for (const b of story.script ?? [])
    if (b.observationId && guessesRelationship(b.text)) dropped.add(b.observationId);
  const lost = (ids?: string[]) => ids?.some((id) => dropped.has(id)) ?? false;
  const headline = guessesRelationship(story.headline) || story.headlineRestsOn?.some(lost);
  const empty = new Set<string>();
  const chapters = story.chapters?.flatMap((c) => {
    const observationIds = (c.observationIds ?? []).filter((id) => !dropped.has(id));
    if (!observationIds.length) {
      empty.add(c.id);
      return [];
    }
    return [
      {
        ...c,
        observationIds,
        title: guessesRelationship(c.title) ? 'Your people' : c.title,
        ...(lost(c.restsOn) || guessesRelationship(c.subtitle ?? '')
          ? { subtitle: undefined, restsOn: [] }
          : {})
      }
    ];
  });
  return {
    ...story,
    ...(headline ? { headline: '', headlineRestsOn: [] } : {}),
    ...(chapters ? { chapters } : {}),
    observations: (story.observations ?? []).filter((o) => !dropped.has(o.id)),
    questions: (story.questions ?? []).filter((q) => !guessesRelationship(q)),
    script: (story.script ?? [])
      .filter(
        (b) =>
          !(b.observationId && dropped.has(b.observationId)) &&
          !(b.chapterId && empty.has(b.chapterId)) &&
          (b.kind === 'close' || !guessesRelationship(b.text))
      )
      .map((b) => (b.kind === 'close' ? { ...b, text: firstPersonClose(b.text) } : b))
  };
}
