// Times the topic engine on made-up page titles with the real bge-small model.
// Embedding and clustering are timed separately, at 5,000 and 20,000 inputs.
// Every sentence is generated here from fictional themes; no real data is read.
// Run from the repo root: node packages/topics/scripts/bench.ts [count ...] [everyday]
import { embed } from '@uuli/models';
import { findTopics, seeded, type TopicInput } from '../src/index.ts';

const THEMES: string[][] = [
  'sourdough starter bread flour hydration loaf crumb oven bake'.split(' '),
  'tomato garden seedlings compost raised beds soil watering harvest'.split(' '),
  'marathon training plan tempo run pace mileage long run recovery'.split(' '),
  'svelte component runes store reactive props layout sveltekit'.split(' '),
  'rust borrow checker lifetime trait cargo crate async tokio'.split(' '),
  'python pandas dataframe groupby merge csv numpy plotting'.split(' '),
  'kyoto temples itinerary train pass ryokan tokyo travel'.split(' '),
  'mortgage refinance interest rate lender closing costs escrow'.split(' '),
  'guitar chords fingerpicking capo tuning strings pedal amp'.split(' '),
  'espresso grinder burr tamp crema roast beans portafilter'.split(' '),
  'chess opening sicilian defence endgame tactics puzzle rating'.split(' '),
  'camera lens aperture mirrorless sensor portrait bokeh focal'.split(' '),
  'kubernetes cluster pod deployment helm ingress node scaling'.split(' '),
  'woodworking dovetail chisel plane hardwood joinery workbench'.split(' '),
  'podcast microphone audio interface gain noise recording editing'.split(' '),
  'electric car charging range battery kilowatt charger road trip'.split(' '),
  'houseplants monstera repotting humidity light fertilizer pothos'.split(' '),
  'bitcoin wallet blockchain exchange ledger mining halving'.split(' '),
  'basketball playoffs score highlights roster trade draft season'.split(' '),
  'knitting yarn pattern needles stitch sweater cable wool'.split(' '),
  'postgres index query planner vacuum migration replication'.split(' '),
  'drone flight gimbal footage aerial propellers battery firmware'.split(' '),
  'meditation breathing mindfulness sleep calm routine journaling'.split(' '),
  'pizza dough neapolitan oven mozzarella sauce crust topping'.split(' '),
  'astronomy telescope nebula galaxy eyepiece star chart moon'.split(' '),
  'resume interview salary negotiation recruiter offer hiring'.split(' '),
  'watercolor painting brushes palette pigments paper wash'.split(' '),
  'cycling bike gravel saddle gears cadence route climb'.split(' '),
  'react hooks useeffect state context render component nextjs'.split(' '),
  'vintage synthesizer analog oscillator filter patch modular'.split(' '),
  'backpacking tent sleeping bag trail permit campsite stove'.split(' '),
  'tax return deduction filing refund brackets accountant'.split(' '),
  'aquarium fish tank filter shrimp planted cycle algae'.split(' '),
  'film noir director cinematography screenplay criterion review'.split(' '),
  'board games strategy expansion rules cooperative dice cards'.split(' '),
  '3d printer filament nozzle slicer bed leveling print resin'.split(' '),
  'language learning spanish verbs conjugation vocabulary grammar'.split(' '),
  'smart home thermostat lights automation sensors hub zigbee'.split(' '),
  'wine tasting vineyard pinot cabernet vintage cellar pairing'.split(' '),
  'climbing bouldering chalk shoes grade crimp gym route'.split(' ')
];
const FILLER =
  'guide tips how to best for beginners review 2026 explained vs complete easy ideas'.split(' ');
const SITES = 'reddit youtube medium wikipedia github stackoverflow nytimes substack'.split(' ');

/**
 * Everyday browsing: posts, videos, products, recipes, a TV show and a team (both
 * made up), parenting (a never-say topic the pipeline hides later) and travel.
 * Each theme is title templates; `{}` is filled from the theme's own list.
 */
const EVERYDAY: { titles: string[]; fill: string[] }[] = [
  {
    titles: [
      '{} recipe',
      'Easy {} for busy weeknights',
      'How to make {} at home',
      'The best {} I have ever made',
      'One-pan {} with lemon'
    ],
    fill: [
      'chicken tikka masala',
      'banana bread',
      'beef stew',
      'lasagna',
      'vegetarian chili',
      'pad thai',
      'shakshuka',
      'chicken noodle soup',
      'mac and cheese'
    ]
  },
  {
    titles: [
      '{} release date and price',
      '{} review: worth it?',
      "Men's {} running shoe",
      'Cop or drop: {}',
      'Just picked up the {}, thoughts?'
    ],
    fill: [
      'Nike Pegasus 41',
      'Air Jordan 1 High',
      'New Balance 990v6',
      'Adidas Samba OG',
      'Hoka Clifton 9',
      'Asics Gel-Kayano 31',
      'Salomon XT-6'
    ]
  },
  {
    titles: [
      'The Lighthouse Keepers season {} episode recap',
      'Who betrayed {} in The Lighthouse Keepers?',
      'The Lighthouse Keepers finale theory about {}',
      'Lighthouse Keepers cast talks about {}'
    ],
    fill: ['Captain Morrow', 'Elsie', 'the old keeper', 'Tom Hale', '2', '3', 'the storm']
  },
  {
    titles: [
      'Maple Hawks beat {} in overtime',
      'Hawks trade rumors: {}',
      'Maple Hawks vs {} highlights',
      'Cannot believe the Hawks {} tonight',
      'Maple Hawks {} preview'
    ],
    fill: [
      'the Rivermen',
      'Coastal Kings',
      'a new goalie',
      'first round pick',
      'the comeback',
      'playoff'
    ]
  },
  {
    titles: [
      'How to get a {} to sleep through the night',
      'Best {} for a two year old',
      '{} tips that actually work',
      'Is it normal for a {} to'
    ],
    fill: [
      'toddler',
      'newborn',
      'picky eater',
      'car seat',
      'potty training',
      'daycare drop-off',
      'baby'
    ]
  },
  {
    titles: [
      '{} itinerary for 5 days',
      'Best hotels in {}',
      'Cheap flights to {}',
      'Things to do in {} with kids',
      '{} travel tips for first timers'
    ],
    fill: ['Lisbon', 'Kyoto', 'Mexico City', 'Iceland', 'Banff', 'the Amalfi Coast']
  },
  {
    titles: [
      'How to fix a leaky {}',
      '{} renovation before and after',
      'Best {} for small apartments',
      'DIY {} on a budget'
    ],
    fill: ['faucet', 'kitchen', 'bathroom tile', 'couch', 'floating shelves', 'paint colors']
  },
  {
    titles: [
      '{} workout for beginners',
      '30 day {} challenge',
      '{} at home, no equipment',
      '20 minute {} session'
    ],
    fill: ['pilates', 'core', 'HIIT', 'yoga', 'glute', 'stretching']
  },
  {
    titles: [
      'Why is my {} turning yellow',
      '{} care guide',
      'Propagating {} in water',
      'My {} finally bloomed'
    ],
    fill: ['monstera', 'pothos', 'fiddle leaf fig', 'snake plant', 'orchid']
  },
  {
    titles: [
      '{} vs a savings account',
      'How to start a {}',
      'Is it worth paying off {} first?',
      '{} explained simply'
    ],
    fill: [
      'Roth IRA',
      'index funds',
      'credit card debt',
      'emergency fund',
      'monthly budget',
      '401k'
    ]
  },
  {
    titles: [
      '{} tour tickets',
      '{} live, full set',
      'New {} album review',
      '{} announce a reunion show'
    ],
    fill: ['Neon Harbor', 'Velvet Static', 'Juniper Lane', 'The Paper Moths']
  },
  {
    titles: [
      '{} puppy training schedule',
      'Why does my {} scratch the couch',
      'Best food for a {}',
      'Funny {} compilation'
    ],
    fill: ['golden retriever', 'cat', 'beagle', 'kitten', 'rescue dog']
  }
];
const EVERYDAY_SITES = [
  'YouTube',
  'X',
  'Reddit',
  'Amazon',
  'Instagram',
  'TikTok',
  'allrecipes',
  'nytimes',
  'Pinterest'
];

function syntheticEveryday(
  count: number,
  seed = 12
): { inputs: TopicInput[]; theme: Map<string, number> } {
  const rand = seeded(seed);
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const inputs: TopicInput[] = [];
  const theme = new Map<string, number>();
  const start = Date.parse('2026-05-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const t = Math.floor(rand() * EVERYDAY.length);
    let title = pick(EVERYDAY[t].titles).replace('{}', pick(EVERYDAY[t].fill));
    // Real titles repeat; a small tail keeps most of them distinct, as in a real history.
    if (rand() < 0.7)
      title +=
        ` ${pick(['', '#', 'part', 'vol', 'update'])} ${1 + Math.floor(rand() * 40)}`.replace(
          /\s+/g,
          ' '
        );
    theme.set(title, t);
    inputs.push({
      id: `e${i}`,
      source: 'browser',
      kind: rand() < 0.2 ? 'search' : 'page',
      label: title,
      body: `${title} (${pick(EVERYDAY_SITES)})`,
      at: new Date(start + Math.floor(rand() * 180 * 86_400_000)).toISOString(),
      weight: 1 + Math.floor(rand() * 5)
    });
  }
  return { inputs, theme };
}

function synthetic(count: number, seed = 11): { inputs: TopicInput[]; theme: Map<string, number> } {
  const rand = seeded(seed);
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const inputs: TopicInput[] = [];
  const theme = new Map<string, number>();
  const start = Date.parse('2026-05-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const t = Math.floor(rand() * THEMES.length);
    const words = Array.from({ length: 2 + Math.floor(rand() * 4) }, () => pick(THEMES[t]));
    for (let f = Math.floor(rand() * 3); f > 0; f--)
      words.splice(Math.floor(rand() * words.length), 0, pick(FILLER));
    const title = words.join(' ');
    const body = `${title} (${pick(SITES)})`;
    theme.set(title, t);
    inputs.push({
      id: `p${i}`,
      source: 'browser',
      kind: rand() < 0.2 ? 'search' : 'page',
      label: title,
      body,
      at: new Date(start + Math.floor(rand() * 180 * 86_400_000)).toISOString(),
      weight: 1 + Math.floor(rand() * 5)
    });
  }
  return { inputs, theme };
}

// Arguments: sizes, and "everyday" for the everyday set instead of the technical one.
const args = process.argv.slice(2);
const everyday = args.includes('everyday');
const sizes = args.map(Number).filter(Boolean);
const themeCount = everyday ? EVERYDAY.length : THEMES.length;
for (const count of sizes.length ? sizes : [5_000, 20_000]) {
  const { inputs, theme } = everyday ? syntheticEveryday(count) : synthetic(count);
  const cache = new Map<string, number[]>();
  let embedMs = 0;
  // The first run embeds with the real model and keeps the vectors; the second reuses them,
  // so its time is the clustering and describing alone.
  const timedEmbed = async (texts: string[]) => {
    const t = performance.now();
    const out = await embed(texts);
    embedMs += performance.now() - t;
    texts.forEach((x, i) => cache.set(x, out[i]));
    return out;
  };
  await embed(['warm up the model']);
  let t = performance.now();
  await findTopics(inputs, { embed: timedEmbed });
  const firstMs = performance.now() - t;
  t = performance.now();
  const topics = await findTopics(inputs, {
    embed: async (texts) => texts.map((x) => cache.get(x)!)
  });
  const clusterMs = performance.now() - t;

  // Purity: share of each topic's examples that come from its most common theme.
  let pure = 0;
  let shown = 0;
  for (const topic of topics) {
    const tally = new Map<number, number>();
    for (const e of topic.examples) {
      const th = theme.get(e);
      if (th !== undefined) tally.set(th, (tally.get(th) ?? 0) + 1);
    }
    pure += Math.max(0, ...tally.values());
    shown += topic.examples.length;
  }
  const covered = topics.reduce((s, x) => s + x.size, 0);
  console.log(
    `${everyday ? 'everyday' : 'technical'} ${count.toLocaleString('en-US')} inputs (${cache.size.toLocaleString('en-US')} distinct): ` +
      `embed ${(embedMs / 1000).toFixed(1)} s, cluster ${(clusterMs / 1000).toFixed(2)} s, ` +
      `total ${(firstMs / 1000).toFixed(1)} s; ${topics.length} topics for ${themeCount} themes, ` +
      `${Math.round((covered / count) * 100)}% placed, examples ${Math.round((pure / Math.max(1, shown)) * 100)}% pure`
  );
}
