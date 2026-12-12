// What kind of app each one is, in the words people use: editor, terminal, browser, chat.
// Known apps by name first; then the App Store category the scan kept; else "other".

const KNOWN: [RegExp, string][] = [
  [/^(warp|terminal|iterm2?|ghostty|alacritty|kitty|wezterm|hyper|tabby|termius)$/i, 'terminal'],
  [
    /^(code|visual studio code|cursor|windsurf|xcode|zed|sublime text|nova|bbedit|vscodium|kiro|macvim|neovide|fleet|android studio|(intellij idea|pycharm|webstorm|goland|rustrover|clion|rider|phpstorm)( .*)?)$/i,
    'editor'
  ],
  [
    /^(safari|google chrome|chrome|microsoft edge|firefox|arc|brave browser|opera|vivaldi|orion|dia|comet|chromium|zen|zen browser|sidekick)$/i,
    'browser'
  ],
  [
    /^(slack|messages|whatsapp|discord|microsoft teams|teams|telegram|signal|messenger|beeper|wechat)$/i,
    'chat'
  ],
  [
    /^(mail|microsoft outlook|outlook|spark|superhuman|mimestream|airmail|canary mail|hey)$/i,
    'mail'
  ],
  [/^(zoom\.us|zoom|facetime|webex|around|tuple|loom)$/i, 'calls'],
  [/^(claude|chatgpt|perplexity|copilot)$/i, 'AI'],
  [
    /^(notes|obsidian|notion|bear|craft|pages|microsoft word|ulysses|ia writer|logseq|reflect)$/i,
    'notes and docs'
  ],
  [/^(numbers|microsoft excel|keynote|microsoft powerpoint)$/i, 'office'],
  [
    /^(figma|sketch|blender|final cut pro|davinci resolve|logic pro|(adobe|affinity|pixelmator|ableton) .*)$/i,
    'design and media'
  ],
  [
    /^(calendar|fantastical|notion calendar|todoist|things( 3)?|reminders|linear|jira)$/i,
    'planning'
  ],
  [/^(spotify|music|podcasts|tv|youtube)$/i, 'music and video'],
  [/^(finder|system settings|system preferences|preview|activity monitor)$/i, 'system']
];

/** App Store categories ("developer-tools") as the same plain kinds where one fits. */
const CATEGORY: Record<string, string> = {
  'developer-tools': 'developer tool',
  'social-networking': 'chat',
  'graphics-design': 'design and media',
  music: 'music and video',
  video: 'music and video',
  entertainment: 'music and video'
};

export function appKind(name: string, category?: string | null): string {
  for (const [re, kind] of KNOWN) if (re.test(name.trim())) return kind;
  if (category) return CATEGORY[category] ?? category.replace(/-/g, ' ');
  return 'other';
}
