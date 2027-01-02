// The public API prices Uuli ships with. Add a price only from the provider's own page, with the day
// it was read. The rules for dates and missing rates are in `docs/price-catalog.md`. Never backdate
// a price. When one changes, end the old entry with `until` and add a new one. Raise `version` with
// every edit.
import { parseCatalog } from './prices.ts';

const READ = '2027-01-01';
const CLAUDE_PRICES = {
  url: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
  checked: READ
};
const CLAUDE_IDS = {
  url: 'https://platform.claude.com/docs/en/about-claude/model-deprecations',
  checked: READ
};

type Rates = [input: string, write5m: string, write1h: string, cacheRead: string, output: string];
const tier = (maxPrompt: number | null, [input, write5m, write1h, cacheRead, output]: Rates) => ({
  maxPrompt,
  input,
  cacheRead,
  cacheWrite5m: write5m,
  cacheWrite1h: write1h,
  output
});
const post = (slug: string) => ({
  url: 'https://www.anthropic.com/news/' + slug,
  checked: READ
});
const OPUS_5_5 = post('claude-opus-5-5');
const SONNET_5_5 = post('claude-sonnet-5-5');
const HAIKU_5_5 = post('claude-haiku-5-5');
const OPUS_5_6 = post('claude-opus-5-6');

type Tiers = ReturnType<typeof tier>[];
/** A price the docs list with no start day, so it holds from the day it was read. */
const claude = (name: string, models: string[], ...tiers: Tiers) => ({
  provider: 'claude',
  name,
  models,
  basis: 'observed',
  from: READ,
  tiers,
  sources: [CLAUDE_PRICES, CLAUDE_IDS]
});
/** A price in one of Anthropic's dated posts. The docs give the 1-hour write, twice the input. */
const dated = (
  source: ReturnType<typeof post>,
  basis: 'announced' | 'observed',
  from: string,
  entry: ReturnType<typeof claude>
) => ({ ...entry, basis, from, sources: [source, ...entry.sources] });
// These models have one price at any prompt size, so Claude Code's `[1m]` ending changes nothing.
const long = (id: string) => [id, id + '[1m]'];

const GROK_NOTES = { url: 'https://docs.x.ai/developers/release-notes', checked: READ };
const NO_WRITES = { cacheWrite5m: null, cacheWrite1h: null };
const grok = (name: string, id: string, from: string) => ({
  provider: 'grok',
  name,
  models: [id],
  basis: 'announced',
  from,
  // The long prices start at 200,000 tokens, so the first tier ends one before. xAI lists no price
  // for cache writes.
  tiers: [
    { maxPrompt: 199_999, input: '2', cacheRead: '0.5', ...NO_WRITES, output: '6' },
    { maxPrompt: null, input: '4', cacheRead: '1', ...NO_WRITES, output: '12' }
  ],
  sources: [GROK_NOTES, { url: `https://docs.x.ai/docs/models/${id}`, checked: READ }]
});

// The prices in the GPT-6.3 Astra, GPT-6 Astra and GPT-5.6 preview posts were read in OpenAI's own
// Chinese version of each (`/zh-Hans-CN/index/...`).
const openai = (slug: string) => ({ url: `https://openai.com/index/${slug}/`, checked: READ });
const GPT_6_2 = openai('introducing-gpt-6-2-astra-sol');
const GPT_6_1_SOL = openai('introducing-gpt-6-1-sol');
const GPT_6 = openai('introducing-gpt-6-sol-and-luna');
const GPT_5_6_CUT = openai('advancing-the-price-performance-frontier-with-gpt-5-6');
// Cache writes cost 1.25 times the input from GPT-5.6 on.
const OPENAI_WRITES = openai('previewing-gpt-5-6-sol');
// The one readable page with long-prompt prices. OpenAI's July 30 post says Fast mode costs twice the
// standard price for GPT-5.6 Sol, and the short prices of every other model here show the same. So the
// standard long prices are half of these: twice the short input and cache read, 1.5 times the output.
const OPENAI_LONG = { url: 'https://openai.com/api-priority-processing/', checked: READ };
const OPENAI_NOTES = {
  url: 'https://help.openai.com/en/articles/9624314-model-release-notes',
  checked: READ
};

/** One of our own multiples of a listed rate, kept to six places. */
const times = (rate: string, by: number) => String(Number((Number(rate) * by).toFixed(6)));
/** A provider with one price for a cache write has the same one for both lengths. */
const writes = (rate: string) => ({ cacheWrite5m: rate, cacheWrite1h: rate });
const codexTier = (maxPrompt: number | null, input: string, cacheRead: string, output: string) => ({
  maxPrompt,
  input,
  cacheRead,
  ...writes(times(input, 1.25)),
  output
});
const codex = (
  name: string,
  id: string,
  from: string,
  [input, cacheRead, output]: [input: string, cacheRead: string, output: string],
  ...sources: ReturnType<typeof openai>[]
) => ({
  provider: 'codex',
  name,
  models: [id],
  basis: 'announced',
  from,
  tiers: [
    codexTier(272_000, input, cacheRead, output),
    codexTier(null, times(input, 2), times(cacheRead, 2), times(output, 1.5))
  ],
  sources: [...sources, OPENAI_WRITES, OPENAI_LONG]
});

const google = (slug: string) => ({
  url: `https://blog.google/innovation-and-ai/models-and-research/gemini-models/${slug}/`,
  checked: READ
});
const GEMINI_PRICES = {
  url: 'https://cloud.google.com/vertex-ai/generative-ai/pricing',
  checked: READ
};
const AGY_IDS = { url: 'https://antigravity.google/docs/models', checked: READ };
// Google starts charging for Gemini 4 cache writes on this day.
const GEMINI_WRITES = '2027-01-12';
/** One price at any prompt size. Antigravity's endings set how long a model thinks, not its price. */
const gemini = (
  name: string,
  id: string,
  efforts: string[],
  dates: { basis: 'announced' | 'observed'; from: string; until?: string },
  rates: { input: string; cacheRead?: string; output: string; write?: string },
  ...sources: ReturnType<typeof google>[]
) => ({
  provider: 'agy',
  name,
  models: [id, ...efforts.map((effort) => `${id}-${effort}`)],
  ...dates,
  tiers: [
    {
      maxPrompt: null,
      input: rates.input,
      ...(rates.cacheRead && { cacheRead: rates.cacheRead }),
      ...(rates.write ? writes(rates.write) : NO_WRITES),
      output: rates.output
    }
  ],
  sources: [...sources, GEMINI_PRICES, AGY_IDS]
});
const THREE = ['low', 'medium', 'high'];
const FOUR = [...THREE, 'xhigh'];
const NEON = { input: '3', cacheRead: '0.15', output: '15' };
const SMALL_GEMINI = { input: '1.5', cacheRead: '0.075', output: '7.5' };

export const PRICES = parseCatalog({
  schema: 1,
  version: 4,
  published: READ,
  currency: 'USD',
  entries: [
    claude(
      'Claude Fable 5.2',
      long('claude-fable-5-2'),
      tier(null, ['8', '10', '16', '0.2', '40'])
    ),
    claude(
      'Claude Fable 5.1',
      long('claude-fable-5-1'),
      tier(null, ['10', '12.5', '20', '0.25', '50'])
    ),
    claude('Claude Fable 5', long('claude-fable-5'), tier(null, ['10', '12.5', '20', '1', '50'])),
    dated(
      OPUS_5_6,
      'announced',
      '2026-12-21',
      claude('Claude Opus 5.6', long('claude-opus-5-6'), tier(null, ['4', '5', '8', '0.2', '20']))
    ),
    dated(
      OPUS_5_5,
      'announced',
      '2026-09-22',
      claude('Claude Opus 5.5', long('claude-opus-5-5'), tier(null, ['4', '5', '8', '0.2', '20']))
    ),
    dated(
      OPUS_5_5,
      'observed',
      '2026-09-22',
      claude('Claude Opus 5', long('claude-opus-5'), tier(null, ['5', '6.25', '10', '0.5', '25']))
    ),
    claude(
      'Claude Opus 4.8',
      long('claude-opus-4-8'),
      tier(null, ['5', '6.25', '10', '0.5', '25'])
    ),
    claude(
      'Claude Opus 4.7',
      long('claude-opus-4-7'),
      tier(null, ['5', '6.25', '10', '0.5', '25'])
    ),
    claude(
      'Claude Opus 4.6',
      long('claude-opus-4-6'),
      tier(null, ['5', '6.25', '10', '0.5', '25'])
    ),
    claude(
      'Claude Opus 4.5',
      ['claude-opus-4-5', 'claude-opus-4-5-20251101'],
      tier(null, ['5', '6.25', '10', '0.5', '25'])
    ),
    dated(
      OPUS_5_6,
      'announced',
      '2026-12-21',
      claude(
        'Claude Sonnet 5.6',
        long('claude-sonnet-5-6'),
        tier(null, ['2', '2.5', '4', '0.1', '10'])
      )
    ),
    // Haiku 5.5's post comes first because it gives the old $0.20 cache read and the day it ended.
    // Sonnet 5.5's own post now shows only the new $0.10.
    {
      ...dated(
        SONNET_5_5,
        'announced',
        '2026-09-28',
        claude(
          'Claude Sonnet 5.5',
          long('claude-sonnet-5-5'),
          tier(null, ['2', '2.5', '4', '0.2', '10'])
        )
      ),
      until: '2026-10-07',
      sources: [HAIKU_5_5, SONNET_5_5, CLAUDE_PRICES, CLAUDE_IDS]
    },
    dated(
      HAIKU_5_5,
      'announced',
      '2026-10-07',
      claude(
        'Claude Sonnet 5.5',
        long('claude-sonnet-5-5'),
        tier(null, ['2', '2.5', '4', '0.1', '10'])
      )
    ),
    dated(
      SONNET_5_5,
      'observed',
      '2026-09-28',
      claude('Claude Sonnet 5', long('claude-sonnet-5'), tier(null, ['2', '2.5', '4', '0.2', '10']))
    ),
    claude(
      'Claude Sonnet 4.6',
      long('claude-sonnet-4-6'),
      tier(null, ['3', '3.75', '6', '0.3', '15'])
    ),
    dated(
      HAIKU_5_5,
      'announced',
      '2026-10-07',
      claude(
        'Claude Haiku 5.5',
        long('claude-haiku-5-5'),
        tier(100_000, ['0.1', '0.125', '0.2', '0.01', '0.5']),
        tier(null, ['0.5', '0.625', '1', '0.05', '2.5'])
      )
    ),
    dated(
      HAIKU_5_5,
      'observed',
      '2026-10-07',
      claude(
        'Claude Haiku 4.5',
        ['claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
        tier(null, ['1', '1.25', '2', '0.1', '5'])
      )
    ),
    grok('Grok 4.7', 'grok-4.7', '2026-09-21'),
    grok('Grok 4.6', 'grok-4.6', '2026-08-12'),
    codex(
      'GPT-6.3 Astra',
      'gpt-6.3-astra',
      '2026-12-11',
      ['8', '0.4', '40'],
      openai('introducing-gpt-6-3-astra'),
      OPENAI_NOTES
    ),
    codex(
      'GPT-6.2 Astra',
      'gpt-6.2-astra',
      '2026-11-17',
      ['8', '0.4', '40'],
      GPT_6_2,
      OPENAI_NOTES
    ),
    // Its own post gives the day and no figures, so the post with the figures comes first.
    {
      ...codex(
        'GPT-6.2 Sol',
        'gpt-6.2-sol',
        '2026-11-17',
        ['2', '0.1', '10'],
        GPT_6_1_SOL,
        GPT_6_2,
        OPENAI_NOTES
      ),
      note: 'OpenAI’s launch post says it keeps GPT-6.1 Sol’s prices.'
    },
    codex(
      'GPT-6.1 Terra',
      'gpt-6.1-terra',
      '2026-10-26',
      ['1', '0.05', '5'],
      openai('introducing-gpt-6-1-terra'),
      OPENAI_NOTES
    ),
    codex('GPT-6.1 Sol', 'gpt-6.1-sol', '2026-09-29', ['2', '0.1', '10'], GPT_6_1_SOL, GPT_6),
    codex('GPT-6 Sol', 'gpt-6-sol', '2026-09-22', ['2', '0.2', '10'], GPT_6, GPT_6_1_SOL),
    codex('GPT-6 Luna', 'gpt-6-luna', '2026-09-22', ['0.1', '0.01', '0.5'], GPT_6, GPT_6_1_SOL),
    codex(
      'GPT-6 Astra',
      'gpt-6-astra',
      '2026-09-03',
      ['10', '1', '50'],
      openai('gpt-6-astra'),
      GPT_6_1_SOL
    ),
    codex('GPT-5.6 Terra', 'gpt-5.6-terra', '2026-07-30', ['2', '0.2', '12'], GPT_5_6_CUT),
    codex('GPT-5.6 Luna', 'gpt-5.6-luna', '2026-07-30', ['0.2', '0.02', '1.2'], GPT_5_6_CUT),
    // OpenAI cut this price for three months. Nothing read says what it was after that, until the
    // day the Fast mode page was read, which still lists twice these prices.
    {
      ...codex(
        'GPT-5.6 Sol',
        'gpt-5.6-sol',
        '2026-08-21',
        ['4', '0.4', '20'],
        GPT_6,
        openai('gpt-5-6')
      ),
      until: '2026-11-21'
    },
    {
      ...codex('GPT-5.6 Sol', 'gpt-5.6-sol', READ, ['4', '0.4', '20']),
      basis: 'observed',
      sources: [OPENAI_LONG, GPT_5_6_CUT, OPENAI_WRITES],
      note: 'Half of OpenAI’s Fast mode prices, which OpenAI says are twice the standard ones for this model.'
    },
    gemini(
      'Gemini 4 Neon',
      'gemini-4-neon',
      FOUR,
      { basis: 'announced', from: '2026-11-18', until: GEMINI_WRITES },
      NEON,
      google('introducing-gemini-4-neon')
    ),
    gemini(
      'Gemini 4 Neon',
      'gemini-4-neon',
      FOUR,
      { basis: 'announced', from: GEMINI_WRITES },
      { ...NEON, write: '3.75' }
    ),
    // The readable part of this post gives no cache price, so cache reads stay unknown until the
    // day the pricing page was read.
    gemini(
      'Gemini 4 Hydrogen',
      'gemini-4-hydrogen',
      FOUR,
      { basis: 'announced', from: '2026-11-12', until: READ },
      { input: '1.5', output: '7.5' },
      google('introducing-gemini-4-hydrogen')
    ),
    gemini(
      'Gemini 4 Hydrogen',
      'gemini-4-hydrogen',
      FOUR,
      { basis: 'observed', from: READ, until: GEMINI_WRITES },
      SMALL_GEMINI
    ),
    gemini(
      'Gemini 4 Hydrogen',
      'gemini-4-hydrogen',
      FOUR,
      { basis: 'announced', from: GEMINI_WRITES },
      { ...SMALL_GEMINI, write: '1.875' }
    ),
    gemini(
      'Gemini Helium',
      'gemini-helium',
      FOUR,
      { basis: 'observed', from: READ, until: GEMINI_WRITES },
      SMALL_GEMINI
    ),
    gemini(
      'Gemini Helium',
      'gemini-helium',
      FOUR,
      { basis: 'announced', from: GEMINI_WRITES },
      { ...SMALL_GEMINI, write: '1.875' }
    ),
    // Half price until the end of November. Google lists no price for Carbon's cache writes.
    gemini(
      'Gemini 4 Carbon',
      'gemini-4-carbon',
      THREE,
      { basis: 'announced', from: '2026-11-10', until: '2026-12-01' },
      { input: '2', cacheRead: '0.1', output: '10' },
      google('gemini-4-carbon-is-now-available'),
      google('introducing-gemini-4-carbon')
    ),
    gemini(
      'Gemini 4 Carbon',
      'gemini-4-carbon',
      THREE,
      { basis: 'announced', from: '2026-12-01' },
      { input: '4', cacheRead: '0.2', output: '20' }
    )
  ]
});
