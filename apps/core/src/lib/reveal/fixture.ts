import type { Reveal } from '@uuli/contract';

/**
 * A made-up person's reveal, for designing and testing the wow moment without
 * anyone's real data. The repo is open source, so a real reveal never lands in
 * a tracked file. Shaped exactly like what layer 4 returns.
 *
 * Sam is broad on purpose: six chapters and twenty-six observations, of which
 * the script says nine out loud (each chapter's title card, then its strongest
 * one or two). The other seventeen are only reached by opening a chapter.
 * Every name here (lumen, tidepool, Harbour Athletic) is invented.
 */
export const FIXTURE_REVEAL: Reveal = {
  headline:
    'You are a designer who became a builder, and you do your best work after midnight. You run two products, write the music for one of them, and still make room for a football club and a very slow farm.',
  name: 'Sam',
  observations: [
    // The builder
    {
      id: 'o-products',
      claim: 'You are building two products at once.',
      evidence: [
        { source: 'git', detail: '412 commits to lumen and 188 to tidepool in the last 90 days' },
        { source: 'browser', detail: 'admin.lumen.app visited 530 times this month' }
      ],
      why: 'Work. Code history and browser history agree.',
      confidence: 'high',
      bucket: 'projects',
      highlights: ['412', '188', 'lumen', 'tidepool'],
      attention: 0.11,
      chapterId: 'c-build'
    },
    {
      id: 'o-agents',
      claim: 'You build with AI agents every single day.',
      evidence: [
        { source: 'agents', detail: '486 Claude Code sessions in 30 days, about 16 a day' },
        { source: 'apps', detail: 'Amphetamine opened 140 times to keep this Mac awake' }
      ],
      why: 'Work habit. Two sources agree.',
      confidence: 'high',
      bucket: 'ai',
      highlights: ['486', '16 a day'],
      attention: 0.08,
      chapterId: 'c-build'
    },
    {
      id: 'o-night',
      claim: 'Your best hour is one in the morning.',
      evidence: [
        { source: 'git', detail: 'Commits peak at 1am: 141 in 90 days' },
        { source: 'agents', detail: 'Agent sessions peak at the same hour' }
      ],
      why: 'Rhythm. Two independent sources agree, which is what makes it feel true.',
      confidence: 'high',
      bucket: 'rhythm',
      highlights: ['1am'],
      attention: 0.04,
      chapterId: 'c-build'
    },
    {
      id: 'o-tests',
      claim: 'You write the test before the fix.',
      evidence: [
        {
          source: 'git',
          detail: '214 commits begin with "test:", and 9 in 10 land before their fix'
        },
        { source: 'tools', detail: 'Vitest and Playwright are set up in both repos' }
      ],
      why: 'Work habit, read from commit order.',
      confidence: 'medium',
      bucket: 'projects',
      highlights: ['214'],
      attention: 0.04,
      chapterId: 'c-build'
    },
    {
      id: 'o-friday',
      claim: 'You ship on Fridays, against all advice.',
      evidence: [
        { source: 'git', detail: '31 of your last 40 releases were tagged on a Friday' },
        { source: 'browser', detail: 'status.lumen.app checked 58 times on Saturdays' }
      ],
      why: 'Rhythm. The Saturday checking is what makes the Friday habit worth saying.',
      confidence: 'medium',
      bucket: 'rhythm',
      highlights: ['31 of 40'],
      attention: 0.03,
      chapterId: 'c-build'
    },

    // The designer's eye
    {
      id: 'o-design',
      claim: 'You came to code from design.',
      evidence: [
        { source: 'apps', detail: 'Figma has 3,904 uses, more than any editor' },
        { source: 'tools', detail: '46 fonts installed by hand' }
      ],
      why: 'Work history, inferred from tools. Stated because two sources agree.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['3,904', '46 fonts'],
      attention: 0.08,
      chapterId: 'c-eye'
    },
    {
      id: 'o-shots',
      claim: "You collect other people's interfaces.",
      evidence: [
        { source: 'screenshots', detail: '1,240 screenshots, 7 in 10 of them of app screens' },
        { source: 'files', detail: 'A folder named "steal like an artist" holds 318 images' }
      ],
      why: 'Creative habit. Counted from file names and sizes; the pictures were not opened.',
      confidence: 'high',
      bucket: 'creative',
      highlights: ['1,240'],
      attention: 0.05,
      chapterId: 'c-eye'
    },
    {
      id: 'o-type',
      claim: 'You have opinions about type.',
      evidence: [
        { source: 'browser', detail: 'Type foundry sites visited 212 times this year' },
        { source: 'tools', detail: '11 of your 46 fonts are monospace' }
      ],
      why: 'Taste, read from what you browse and install.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['212'],
      attention: 0.04,
      chapterId: 'c-eye'
    },
    {
      id: 'o-colour',
      claim: 'You name your colours before you use them.',
      evidence: [
        { source: 'git', detail: 'tokens.css changed in 96 commits across both products' },
        { source: 'apps', detail: 'A contrast checker opened 74 times' }
      ],
      why: 'Work habit.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['96'],
      attention: 0.03,
      chapterId: 'c-eye'
    },
    {
      id: 'o-icons',
      claim: 'You draw your own icons rather than borrow them.',
      evidence: [
        { source: 'files', detail: '64 SVG icons in lumen, every one on a 24 pixel grid' }
      ],
      why: 'Creative work. One source, so it is said plainly and not as a pattern.',
      confidence: 'low',
      bucket: 'creative',
      highlights: ['64 icons'],
      attention: 0.02,
      chapterId: 'c-eye'
    },

    // What's on your mind
    {
      id: 'o-local',
      claim: 'You are deep into software that works offline.',
      evidence: [
        { source: 'browser', detail: '204 pages about local-first sync since August' },
        { source: 'agents', detail: 'Merge conflicts came up in 37 sessions with your AI' }
      ],
      why: 'Research. A topic that shows up in two places is on your mind, not just in a tab.',
      confidence: 'high',
      bucket: 'learning',
      highlights: ['204'],
      attention: 0.06,
      chapterId: 'c-mind'
    },
    {
      id: 'o-portuguese',
      claim: 'You are learning Portuguese, a little every day.',
      evidence: [
        { source: 'browser', detail: 'A language course visited on 96 of the last 100 days' },
        { source: 'apps', detail: 'A flashcard app opened 310 times' }
      ],
      why: 'Learning.',
      confidence: 'high',
      bucket: 'learning',
      highlights: ['96 of 100'],
      attention: 0.04,
      chapterId: 'c-mind'
    },
    {
      id: 'o-tides',
      claim: 'You research the sea for tidepool.',
      evidence: [
        { source: 'browser', detail: '118 pages about tide tables and rock pool life' },
        { source: 'files', detail: '23 marine biology PDFs in Documents' }
      ],
      why: 'Research for a project. The reading and the product share a name.',
      confidence: 'medium',
      bucket: 'learning',
      highlights: ['118'],
      attention: 0.04,
      chapterId: 'c-mind'
    },
    {
      id: 'o-reads',
      claim: 'You save more long reads than you finish.',
      evidence: [
        { source: 'browser', detail: '342 articles saved to read later, 41 opened again' }
      ],
      why: 'Habit, said with affection.',
      confidence: 'medium',
      bucket: 'learning',
      highlights: ['342', '41', 'saved', 'opened'],
      attention: 0.03,
      chapterId: 'c-mind'
    },

    // The musician
    {
      id: 'o-music',
      claim: 'You make the music for tidepool yourself.',
      evidence: [
        {
          source: 'files',
          detail: '38 tracks in a folder named tidepool-ost, titled like "Tide Menu Loop"'
        },
        { source: 'apps', detail: 'Logic Pro opened 212 times' }
      ],
      why: 'Creative work.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['38 tracks'],
      attention: 0.05,
      chapterId: 'c-music'
    },
    {
      id: 'o-listen',
      claim: 'You code to music with no words in it.',
      evidence: [
        { source: 'music', detail: 'Ambient and instrumental are 71% of 4,180 plays' },
        { source: 'git', detail: 'Plays and commits peak in the same three hours' }
      ],
      why: 'Listening, matched to work by the hour.',
      confidence: 'medium',
      bucket: 'play',
      highlights: ['71%'],
      attention: 0.04,
      chapterId: 'c-music'
    },
    {
      id: 'o-synth',
      claim: 'You bought a synthesizer and you are learning it properly.',
      evidence: [
        { source: 'browser', detail: '63 pages about one second-hand synth before you bought it' },
        { source: 'files', detail: 'Its 84 page manual, opened 29 times' }
      ],
      why: 'A hobby. The manual is the tell.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['63', '29', 'pages read', 'manual opens'],
      attention: 0.02,
      chapterId: 'c-music'
    },
    {
      id: 'o-loops',
      claim: 'You finish loops, not songs.',
      evidence: [{ source: 'files', detail: '31 of your 38 tracks run under 90 seconds' }],
      why: 'Creative habit, from file lengths only.',
      confidence: 'low',
      bucket: 'creative',
      highlights: ['31 of 38'],
      attention: 0.01,
      chapterId: 'c-music'
    },

    // Off the clock
    {
      id: 'o-club',
      claim: 'You follow Harbour Athletic, home and away.',
      evidence: [
        { source: 'browser', detail: "The club's fixtures page visited 88 times this season" },
        { source: 'browser', detail: 'A match thread open on 19 of 21 match days' }
      ],
      why: 'Play. A club is safe to name; who you watch with is not, and is not here.',
      confidence: 'high',
      bucket: 'play',
      highlights: ['88'],
      attention: 0.04,
      chapterId: 'c-off'
    },
    {
      id: 'o-cozy',
      claim: 'You unwind with cozy games and long books.',
      evidence: [
        { source: 'tools', detail: 'Stardew Valley is the only game installed' },
        { source: 'apps', detail: 'Kindle opened 160 times' }
      ],
      why: 'Play.',
      confidence: 'medium',
      bucket: 'play',
      highlights: ['160'],
      attention: 0.03,
      chapterId: 'c-off'
    },
    {
      id: 'o-essays',
      claim: 'You watch video essays the length of films.',
      evidence: [{ source: 'browser', detail: '310 videos watched, typically 41 minutes long' }],
      why: 'Play. Lengths and counts only; the titles stay in memory.',
      confidence: 'medium',
      bucket: 'play',
      highlights: ['41 minutes'],
      attention: 0.02,
      chapterId: 'c-off'
    },
    {
      id: 'o-sunday',
      claim: 'Sunday is the one day you do not commit.',
      evidence: [
        { source: 'git', detail: '3 commits on Sundays in 90 days' },
        { source: 'agents', detail: 'No agent sessions on 11 of 13 Sundays' }
      ],
      why: 'Rhythm. Two sources agree on the gap.',
      confidence: 'high',
      bucket: 'rhythm',
      highlights: ['3'],
      attention: 0.01,
      chapterId: 'c-off'
    },

    // How you keep house
    {
      id: 'o-desktop',
      claim: 'You keep your code spotless and your Desktop is a landfill.',
      evidence: [
        { source: 'system', detail: '284 items on the Desktop' },
        { source: 'tools', detail: 'Prettier and ESLint in every repo' }
      ],
      why: 'Habit, and a little affection.',
      confidence: 'high',
      bucket: 'machine',
      highlights: ['284'],
      attention: 0.03,
      chapterId: 'c-house'
    },
    {
      id: 'o-terminal',
      claim: 'You live in the terminal more than in Finder.',
      evidence: [
        { source: 'apps', detail: 'The terminal has 5,210 uses and Finder has 640' },
        { source: 'tools', detail: '212 shell aliases, 40 of them two letters long' }
      ],
      why: 'How you use this Mac.',
      confidence: 'high',
      bucket: 'machine',
      highlights: ['5,210', '640', 'Terminal', 'Finder'],
      attention: 0.02,
      chapterId: 'c-house'
    },
    {
      id: 'o-tabs',
      claim: 'You keep tabs open the way other people keep bookmarks.',
      evidence: [{ source: 'browser', detail: '61 tabs open across 4 windows' }],
      why: 'Habit.',
      confidence: 'medium',
      bucket: 'web',
      highlights: ['61 tabs'],
      attention: 0.01,
      chapterId: 'c-house'
    },
    {
      id: 'o-downloads',
      claim: 'Your Downloads folder is where files go to be forgotten.',
      evidence: [
        { source: 'files', detail: '1,930 files in Downloads, the oldest from 2021' },
        { source: 'system', detail: 'It takes 14 GB of this Mac' }
      ],
      why: 'Housekeeping. It is also where the one small thing below was found.',
      confidence: 'high',
      bucket: 'machine',
      highlights: ['14 GB'],
      attention: 0.01,
      chapterId: 'c-house'
    }
  ],
  questions: ['Figma, then a code editor, then agents: did you teach yourself to code?'],
  help: {
    text: 'A private signing key is sitting in your Downloads folder. Want me to help you put it somewhere safe?',
    evidence: [{ source: 'files', detail: 'A .p8 key file downloaded 3 days ago' }],
    kind: 'credential-file'
  },
  withheld: [
    { category: 'money', count: 4 },
    { category: 'health', count: 1 },
    { category: 'location', count: 1 },
    { category: 'other-people', count: 1 }
  ],
  chapters: [
    {
      id: 'c-build',
      title: 'The builder',
      subtitle: 'Two products, built mostly after dark.',
      bucket: 'projects',
      observationIds: ['o-products', 'o-agents', 'o-night', 'o-tests', 'o-friday'],
      attention: 0.3
    },
    {
      id: 'c-eye',
      title: "The designer's eye",
      subtitle: 'You came to code from design, and it still shows.',
      bucket: 'creative',
      observationIds: ['o-design', 'o-shots', 'o-type', 'o-colour', 'o-icons'],
      attention: 0.22
    },
    {
      id: 'c-mind',
      title: "What's on your mind",
      subtitle: 'The things you keep going back to read about.',
      bucket: 'learning',
      observationIds: ['o-local', 'o-portuguese', 'o-tides', 'o-reads'],
      attention: 0.17
    },
    {
      id: 'c-music',
      title: 'The musician',
      subtitle: 'You write the soundtrack to your own game.',
      bucket: 'creative',
      observationIds: ['o-music', 'o-listen', 'o-synth', 'o-loops'],
      attention: 0.12
    },
    {
      id: 'c-off',
      title: 'Off the clock',
      subtitle: 'A football club, a slow farm and very long videos.',
      bucket: 'play',
      observationIds: ['o-club', 'o-cozy', 'o-essays', 'o-sunday'],
      attention: 0.1
    },
    {
      id: 'c-house',
      title: 'How you keep house',
      subtitle: 'Spotless where it counts. Elsewhere, less so.',
      bucket: 'machine',
      observationIds: ['o-desktop', 'o-terminal', 'o-tabs', 'o-downloads'],
      attention: 0.07
    }
  ],
  script: [
    {
      id: 'b-open',
      kind: 'open',
      text: "Hi Sam. I've only been here a minute, and there is more to you than I expected."
    },

    { id: 'b-build', kind: 'chapter', chapterId: 'c-build', text: 'Start with what you build.' },
    {
      id: 'b-products',
      kind: 'observation',
      chapterId: 'c-build',
      observationId: 'o-products',
      text: "You're building two products at once: lumen and tidepool. Six hundred commits in three months."
    },
    {
      id: 'b-night',
      kind: 'observation',
      chapterId: 'c-build',
      observationId: 'o-night',
      text: "And your day starts when everyone else's ends. One in the morning is your best hour."
    },

    {
      id: 'b-eye',
      kind: 'chapter',
      chapterId: 'c-eye',
      text: 'Before the code, there was design.'
    },
    {
      id: 'b-design',
      kind: 'observation',
      chapterId: 'c-eye',
      observationId: 'o-design',
      text: "You've opened Figma nearly four thousand times. You came to code from design."
    },
    {
      id: 'b-shots',
      kind: 'observation',
      chapterId: 'c-eye',
      observationId: 'o-shots',
      text: "And you collect other people's interfaces. Twelve hundred screenshots of them."
    },

    {
      id: 'b-mind',
      kind: 'chapter',
      chapterId: 'c-mind',
      text: "Then there's what you keep reading about."
    },
    {
      id: 'b-local',
      kind: 'observation',
      chapterId: 'c-mind',
      observationId: 'o-local',
      text: 'Two hundred pages on software that works offline. This one has you hooked.'
    },
    {
      id: 'b-portuguese',
      kind: 'observation',
      chapterId: 'c-mind',
      observationId: 'o-portuguese',
      text: "And you're learning Portuguese: ninety-six days out of the last hundred."
    },

    { id: 'b-music', kind: 'chapter', chapterId: 'c-music', text: 'You also make music.' },
    {
      id: 'b-tracks',
      kind: 'observation',
      chapterId: 'c-music',
      observationId: 'o-music',
      text: 'Thirty-eight tracks, all of them for tidepool. You write the soundtrack to your own game.'
    },

    { id: 'b-off', kind: 'chapter', chapterId: 'c-off', text: 'And when you stop working:' },
    {
      id: 'b-club',
      kind: 'observation',
      chapterId: 'c-off',
      observationId: 'o-club',
      text: 'You follow Harbour Athletic, home and away. Eighty-eight visits to the fixtures page this season.'
    },

    { id: 'b-house', kind: 'chapter', chapterId: 'c-house', text: 'Last, how you keep house.' },
    {
      id: 'b-desktop',
      kind: 'contrast',
      chapterId: 'c-house',
      observationId: 'o-desktop',
      text: 'Your code is spotless. Your Desktop has two hundred and eighty-four things on it.'
    },

    {
      id: 'b-question',
      kind: 'question',
      text: 'One question. Figma first, then code, then agents. Did you teach yourself all of this?'
    },
    {
      id: 'b-help',
      kind: 'help',
      text: "And one small thing. There's a signing key in your Downloads folder. Want me to put it somewhere safe?"
    },
    {
      id: 'b-close',
      kind: 'close',
      text: "I held back seven things you'd rather I didn't say out loud. Seventeen more are waiting in the chapters."
    }
  ],
  stats: { sources: 9, items: 6740, ms: 21400, tokens: 15200 },
  generatedBy: 'claude',
  createdAt: '2026-11-19T23:40:00.000Z'
};

/**
 * The same person as an older run stored them: seven observations, one spoken
 * pass and no chapters. The player must play this exactly as it did before
 * chapters existed (`/dev/reveal?fixture=classic`).
 */
export const FIXTURE_REVEAL_CLASSIC: Reveal = {
  headline:
    'You are a designer who became a builder, and you do your best work after midnight. You run two products at once and make music for one of them.',
  name: 'Sam',
  observations: [
    {
      id: 'o1',
      claim: 'You are building two products at once.',
      evidence: [
        { source: 'git', detail: '412 commits to lumen and 188 to tidepool in the last 90 days' },
        { source: 'browser', detail: 'admin.lumen.app visited 530 times this month' }
      ],
      why: 'Work. Code history and browser history agree.',
      confidence: 'high',
      bucket: 'projects',
      highlights: ['412', '188', 'lumen', 'tidepool']
    },
    {
      id: 'o2',
      claim: 'You build with AI agents every single day.',
      evidence: [
        { source: 'agents', detail: '486 Claude Code sessions in 30 days, about 16 a day' },
        { source: 'apps', detail: 'Amphetamine opened 140 times to keep this Mac awake' }
      ],
      why: 'Work habit. Two sources agree.',
      confidence: 'high',
      bucket: 'ai',
      highlights: ['486', '16 a day']
    },
    {
      id: 'o3',
      claim: 'Your best hour is one in the morning.',
      evidence: [
        { source: 'git', detail: 'Commits peak at 1am: 141 in 90 days' },
        { source: 'agents', detail: 'Agent sessions peak at the same hour' }
      ],
      why: 'Rhythm. Two independent sources agree, which is what makes it feel true.',
      confidence: 'high',
      bucket: 'rhythm',
      highlights: ['1am']
    },
    {
      id: 'o4',
      claim: 'You came to code from design.',
      evidence: [
        { source: 'apps', detail: 'Figma has 3,904 uses, more than any editor' },
        { source: 'tools', detail: '46 fonts installed by hand' }
      ],
      why: 'Work history, inferred from tools. Stated because two sources agree.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['3,904', '46 fonts']
    },
    {
      id: 'o5',
      claim: 'You make the music for tidepool yourself.',
      evidence: [
        {
          source: 'files',
          detail: '38 tracks downloaded from suno.com, titled like "Tide Menu Loop"'
        },
        { source: 'apps', detail: 'Logic Pro opened 212 times' }
      ],
      why: 'Creative work.',
      confidence: 'medium',
      bucket: 'creative',
      highlights: ['38 tracks']
    },
    {
      id: 'o6',
      claim: 'You keep your code spotless and your Desktop is a landfill.',
      evidence: [
        { source: 'system', detail: '284 items on the Desktop' },
        { source: 'tools', detail: 'Prettier and ESLint in every repo' }
      ],
      why: 'Habit, and a little affection.',
      confidence: 'high',
      bucket: 'machine',
      highlights: ['284']
    },
    {
      id: 'o7',
      claim: 'You unwind with cozy games and long books.',
      evidence: [
        { source: 'tools', detail: 'Stardew Valley is the only game installed' },
        { source: 'apps', detail: 'Kindle opened 160 times' }
      ],
      why: 'Play.',
      confidence: 'medium',
      bucket: 'play',
      highlights: ['160']
    }
  ],
  questions: ['Figma, then a code editor, then agents: did you teach yourself to code?'],
  help: {
    text: 'A private signing key is sitting in your Downloads folder. Want me to help you put it somewhere safe?',
    evidence: [{ source: 'files', detail: 'A .p8 key file downloaded 3 days ago' }]
  },
  withheld: [
    { category: 'money', count: 4 },
    { category: 'health', count: 1 },
    { category: 'location', count: 1 },
    { category: 'other-people', count: 1 }
  ],
  script: [
    {
      id: 'b1',
      kind: 'open',
      text: "Hi Sam. I've only been here a minute, but I already have a picture of you."
    },
    {
      id: 'b2',
      kind: 'observation',
      observationId: 'o1',
      text: "You're building two products at once: lumen and tidepool. Six hundred commits in three months."
    },
    {
      id: 'b3',
      kind: 'observation',
      observationId: 'o2',
      text: "And you don't build alone. You've had nearly five hundred sessions with your AI this month."
    },
    {
      id: 'b4',
      kind: 'observation',
      observationId: 'o3',
      text: "Your day starts when everyone else's ends. One in the morning is your best hour."
    },
    {
      id: 'b5',
      kind: 'observation',
      observationId: 'o5',
      text: 'When you step away from the code, you make the music for tidepool yourself.'
    },
    {
      id: 'b6',
      kind: 'contrast',
      observationId: 'o6',
      text: 'Your code is spotless. Your Desktop has two hundred and eighty-four things on it.'
    },
    {
      id: 'b7',
      kind: 'question',
      text: 'One question. Figma first, then code, then agents. Did you teach yourself all of this?'
    },
    {
      id: 'b8',
      kind: 'help',
      text: "And one small thing. There's a signing key in your Downloads folder. Want me to put it somewhere safe?"
    },
    {
      id: 'b9',
      kind: 'close',
      text: "I held back seven things you'd rather I didn't say out loud. Everything else is yours to explore."
    }
  ],
  stats: { sources: 8, items: 1412, ms: 9400, tokens: 3800 },
  generatedBy: 'claude',
  createdAt: '2026-11-18T23:40:00.000Z'
};
