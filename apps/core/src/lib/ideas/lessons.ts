// Every exercise is local. Only an explicit choice copies a prompt into Home.
const basic = 'Make a packing list for a weekend camping trip.';

export const lessons = [
  {
    id: 'agents',
    icon: 'people',
    name: 'Meet your agents',
    title: 'One idea, four perspectives',
    body: 'You want to make a packing list for a family camping trip. Pick a teammate to see where they’d start.',
    tip: 'An agent has a job and instructions. Give a builder a concrete goal and a reviewer a test that could fail.',
    prompt:
      'Help me plan a family camping checklist. What would a builder need to know, and what should a reviewer test?'
  },
  {
    id: 'prompt',
    icon: 'pencil',
    name: 'Ask a better question',
    title: 'Tell your AI what a good answer looks like',
    body: 'Start with the task. Add a detail about who it’s for or how you’ll use it. Watch the request change.',
    tip: 'Specific constraints are more useful than a long backstory. You can add the rest in a follow-up.',
    prompt: basic
  },
  {
    id: 'context',
    icon: 'memory',
    name: 'Give Uuli context',
    title: 'Same question, different answer',
    body: 'Context is information your AI can use to answer you. Add one or both sample notes to see what changes.',
    tip: 'In a real chat, paste the relevant detail or attach a file. Check what’s included before you send.',
    prompt:
      'What should I pack for a rainy weekend at a cabin with no bedding? Give me the five most important things.'
  },
  {
    id: 'revise',
    icon: 'layers',
    name: 'Improve a first draft',
    title: 'Change one thing at a time',
    body: 'The first draft has the right items, but it’s hard to see what’s missing. Try a follow-up and compare the two versions.',
    tip: 'Tell Uuli what to keep. For versioned drafts, compare the results in chat and restore an earlier version if you prefer it.',
    prompt:
      'Make an interactive packing list for a weekend trip. Include a tent, a flashlight and a sleeping bag. Let me try it in this chat.'
  },
  {
    id: 'team',
    icon: 'branch',
    name: 'How handoffs work',
    title: 'Give each teammate a clear finish line',
    body: 'A handoff passes one agent’s work to the next. Pick a step to see what it takes in and what it should deliver.',
    tip: 'Before starting a team, review the agents, the working copy and what they can change. You decide when to launch.',
    prompt:
      'Propose a team handoff for a camping checklist in a new working copy. Have one agent build it and another check the counter when I tick and untick items. Keep everything local.'
  }
] as const;

export type LessonId = (typeof lessons)[number]['id'];
export type LessonProgress = { completed: LessonId[]; visible: boolean; collapsed: boolean };

export function lessonProgress(value: unknown, wasCollapsed = false): LessonProgress {
  const data = value && typeof value === 'object' ? value : {};
  const ids = 'completed' in data && Array.isArray(data.completed) ? data.completed : [];
  return {
    completed: lessons.filter(({ id }) => ids.includes(id)).map(({ id }) => id),
    visible: !('visible' in data && data.visible === false),
    collapsed: 'collapsed' in data ? data.collapsed === true : wasCollapsed
  };
}

// Only crossing the finish line hides the card. Turning it back on keeps every check.
export function toggleLesson(progress: LessonProgress, id: LessonId): LessonProgress {
  const completed = progress.completed.includes(id)
    ? progress.completed.filter((item) => item !== id)
    : [...progress.completed, id];
  return { ...progress, completed, visible: progress.visible && completed.length < lessons.length };
}

export const perspectives: Record<string, { role: string; answer: string }> = {
  'builtin-pm': {
    role: 'Product Manager',
    answer:
      'Are the kids packing their own bags? I’d give them a short list they can check off themselves.'
  },
  'builtin-builder': {
    role: 'Builder',
    answer: 'I’ll add checkboxes and a running count. You’ll know what’s left to pack at a glance.'
  },
  'builtin-reviewer': {
    role: 'Reviewer',
    answer:
      'I’ll uncheck the flashlight. If the list still says ‘All packed,’ we’ll be setting up camp in the dark.'
  },
  'builtin-architect': {
    role: 'Architect',
    answer:
      'I’d split the list into personal bags and shared gear. Everyone needs a toothbrush, but we only need one tent.'
  }
};

export function packingPrompt(family: boolean, format: boolean) {
  return [
    basic,
    family && 'We have two adults and a toddler sharing one tent.',
    format && 'Group items by bag and make each item checkable here in chat.'
  ]
    .filter(Boolean)
    .join(' ');
}
