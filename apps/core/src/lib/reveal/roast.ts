import type { Observation, SourceKind } from '@uuli/contract';

export const ROAST_CAPTION = 'Got Roasted by @uuliapp 🤣';

// The screen and the composer use the same fixed lines. Nothing from a receipt goes into the copy.
export const ROASTS = {
  tabs: 'You keep tabs open so you won’t forget about them. How’s that working out for the one playing music?',
  code: 'You spent an afternoon automating a five-minute task. Good news. In six hundred years we break even.',
  assistant:
    'You asked AI to make it sound more like you. At this point I should ask it what you want for lunch.',
  schedule:
    'Your calendar has a block for deep work. Adorable. Should I send the meetings a picture of it?',
  inbox:
    'You sat down to clear your inbox and replied to everyone. They replied back. I was hoping you’d spot the design flaw.',
  files:
    'I believe you when you call a file “final.” I also believed the first six files. That part is on me.',
  apps: 'You found an app that saves you time. I see you spent the time you saved finding it a friend.',
  music:
    'You needed the perfect song to get started. I’m happy to report the playlist had a very productive afternoon.',
  tabsAndCode:
    'You call it full-stack development. From down here it looks like copying an error into one window and hope into the other.',
  meetingsAndMessages:
    'You had a meeting about the thread. Then you started a thread about the meeting. I think you’ve discovered renewable energy.',
  general:
    'You clicked a button to hear what I really think. Bold move from someone who can’t find the mute button when it counts.'
} as const;

export type RoastId = keyof typeof ROASTS;

const themes: Partial<Record<SourceKind, RoastId>> = {
  browser: 'tabs',
  git: 'code',
  agents: 'assistant',
  calendar: 'schedule',
  messages: 'inbox',
  mail: 'inbox',
  files: 'files',
  screenshots: 'files',
  apps: 'apps',
  tools: 'apps',
  music: 'music'
};

export function roastFor(observations: readonly Observation[]): RoastId {
  const scores = new Map<RoastId, number>();
  for (const o of observations) {
    if (o.confidence === 'low' || o.question || o.open) continue;
    const seen = new Set(o.evidence.map((e) => themes[e.source]));
    for (const theme of seen) {
      if (theme && Object.hasOwn(ROASTS, theme))
        scores.set(theme, (scores.get(theme) ?? 0) + (o.confidence === 'high' ? 2 : 1));
    }
  }
  const top = [...scores.keys()]
    .sort((a, b) => scores.get(b)! - scores.get(a)! || a.localeCompare(b))
    .slice(0, 2);
  if (top.includes('tabs') && top.includes('code')) return 'tabsAndCode';
  if (top.includes('schedule') && top.includes('inbox')) return 'meetingsAndMessages';
  return top[0] ?? 'general';
}

export function roastPost(id: RoastId): string {
  return `${ROAST_CAPTION}\n\n“${ROASTS[id]}”`;
}
