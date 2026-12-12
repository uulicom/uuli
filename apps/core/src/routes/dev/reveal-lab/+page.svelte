<script lang="ts">
  import type { Reveal } from '@uuli/contract';
  import RevealPlayer from '#lib/reveal/RevealPlayer.svelte';
  import { silentVoice } from '#lib/reveal/voice.ts';
  import { elevenVoice } from '#lib/voice/eleven.ts';

  /**
   * The reveal lab (development only): a reveal written as chapters in parallel from evidence
   * packs, timed step by step, beside the reveal Uuli made last. "Run the lab" sends evidence to
   * your own AI, as a reveal does; it never replaces your reveal.
   *
   *   /dev/reveal-lab            timings and the two scripts side by side
   *   /dev/reveal-lab?voice=none plays without a voice
   */
  interface Call {
    id: string;
    effort: string;
    promptChars: number;
    sentAt: number;
    firstTextAt: number | null;
    doneAt: number | null;
    tokens: number | null;
    ok: boolean | null;
  }
  interface Lab {
    status: 'running' | 'done' | 'failed';
    startedAt: string;
    ms: { scan: number; build: number } | null;
    scanned: number;
    packChars: Record<string, number>;
    calls: Call[];
    firstBeatAt: number | null;
    chaptersAt: number | null;
    chapterTimes?: number[];
    narrating: { lines: number; of: number; examples: string[] } | null;
    reveal: Reveal | null;
    error?: string;
  }

  const silent = new URLSearchParams(window.location.search).get('voice') === 'none';
  let lab = $state<Lab | null>(null);
  let current = $state<Reveal | null>(null);
  let playing = $state(false);
  let poll: ReturnType<typeof setInterval> | undefined;

  const s = (ms: number | null | undefined) => (ms == null ? '…' : `${(ms / 1000).toFixed(1)} s`);

  async function load() {
    lab = (await (await fetch('/dev/reveal-lab')).json()) as Lab | null;
    if (lab?.status !== 'running' && poll) {
      clearInterval(poll);
      poll = undefined;
    }
  }

  async function run() {
    lab = (await (await fetch('/dev/reveal-lab', { method: 'POST' })).json()) as Lab;
    poll ??= setInterval(load, 1000);
  }

  $effect(() => {
    void load().then(() => {
      if (lab?.status === 'running') poll ??= setInterval(load, 1000);
    });
    void fetch('/api/reveal')
      .then((r) => r.json())
      .then((j: { reveal?: Reveal } | Reveal | null) => {
        current = j && 'reveal' in j ? (j.reveal ?? null) : ((j as Reveal | null) ?? null);
      })
      .catch(() => {});
    return () => clearInterval(poll);
  });

  let focusNote = $state('');
  /** The focus the user picked or typed becomes something they care about, on What matters. */
  async function saveFocus(text: string) {
    const r = (await (
      await fetch('/dev/reveal-lab', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ focus: text })
      })
    ).json()) as { ok: boolean; held?: string };
    focusNote = r.ok
      ? `Saved to What matters: "${text}"`
      : `Not saved${r.held ? ` (${r.held})` : ''}`;
  }

  const claims = (r: Reveal | null) => r?.script.map((b) => `${b.kind}: ${b.text}`) ?? [];
</script>

{#if playing && lab?.reveal}
  <RevealPlayer
    reveal={lab.reveal}
    voice={silent ? silentVoice() : elevenVoice()}
    onanswer={(text) => void saveFocus(text)}
    onfinish={() => (playing = false)}
    onhelp={() => {}}
  />
  <button type="button" class="back" onclick={() => (playing = false)}>Back to the lab</button>
{:else}
  <main class="lab">
    <h1>Reveal lab</h1>
    <p class="note">
      Chapters written in parallel from evidence packs, timed. Running it sends evidence to your own
      AI, as a reveal does. It never replaces your reveal.
    </p>
    <div class="actions">
      <button type="button" onclick={run} disabled={lab?.status === 'running'}>
        {lab?.status === 'running' ? 'Running…' : 'Run the lab'}
      </button>
      {#if lab?.reveal}
        <button type="button" onclick={() => (playing = true)}>Play the lab reveal</button>
      {/if}
    </div>

    {#if lab}
      <section>
        <h2>Timing</h2>
        {#if lab.error}<p class="error">{lab.error}</p>{/if}
        <ul class="facts">
          <li>Fast reads: {s(lab.ms?.scan)} ({lab.scanned.toLocaleString()} items)</li>
          <li>Evidence packs: {s(lab.ms?.build)}</li>
          <li><strong>First beat ready: {s(lab.firstBeatAt)}</strong></li>
          <li>Each chapter ready: {lab.chapterTimes?.map((t) => s(t)).join(', ') || '…'}</li>
          {#if focusNote}<li>{focusNote}</li>{/if}
          <li>All chapters but the last: {s(lab.chaptersAt)}</li>
          {#if lab.narrating}
            <li>
              Spoken lines that narrate the data: {lab.narrating.lines} of {lab.narrating.of}
              {#each lab.narrating.examples as e, k (k)}<br />“{e}”{/each}
            </li>
          {/if}
          <li>
            Packs (characters): {Object.entries(lab.packChars)
              .map(([k, v]) => `${k} ${v.toLocaleString()}`)
              .join(', ')}
          </li>
        </ul>
        <table>
          <thead>
            <tr>
              <th>Call</th><th>Effort</th><th>Sent</th><th>Sent at</th><th>First text</th>
              <th>Done</th><th>Tokens</th>
            </tr>
          </thead>
          <tbody>
            {#each lab.calls as c (c.id)}
              <tr>
                <td>{c.id}</td>
                <td>{c.effort}</td>
                <td>{c.promptChars.toLocaleString()}</td>
                <td>{s(c.sentAt)}</td>
                <td>{s(c.firstTextAt)}</td>
                <td>{c.ok === false ? 'failed' : s(c.doneAt)}</td>
                <td>{c.tokens?.toLocaleString() ?? '…'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}

    <section class="sides">
      <div>
        <h2>Your reveal now</h2>
        {#if current}<p class="headline">{current.headline}</p>{/if}
        <ol>
          {#each claims(current) as line, i (i)}<li>{line}</li>{/each}
        </ol>
      </div>
      <div>
        <h2>The lab's</h2>
        {#if lab?.reveal}<p class="headline">{lab.reveal.headline}</p>{/if}
        <ol>
          {#each claims(lab?.reveal ?? null) as line, i (i)}<li>{line}</li>{/each}
        </ol>
        {#if lab?.reveal}
          <h3>Every insight, with its proof</h3>
          {#each lab.reveal.observations as o (o.id)}
            <div class="obs">
              <p><strong>{o.claim}</strong></p>
              <ul>
                {#each o.evidence as e, i (i)}<li>{e.source}: {e.detail}</li>{/each}
              </ul>
            </div>
          {/each}
        {/if}
      </div>
    </section>
  </main>
{/if}

<style>
  .lab {
    max-inline-size: 90rem;
    margin-inline: auto;
    padding: 2rem;
    color: var(--color-content-primary);
  }
  .note,
  .facts {
    color: var(--color-content-muted);
  }
  .actions {
    display: flex;
    gap: 0.75rem;
    margin-block: 1rem;
  }
  .actions button,
  .back {
    padding: 0.4rem 0.9rem;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-4);
  }
  .back {
    position: fixed;
    inset-block-start: 1rem;
    inset-inline-end: 1rem;
    z-index: 70;
  }
  table {
    border-collapse: collapse;
    margin-block: 0.75rem;
  }
  th,
  td {
    padding: 0.25rem 0.75rem;
    text-align: start;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  .sides {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2rem;
    margin-block-start: 2rem;
  }
  .headline {
    font-weight: 600;
  }
  .obs {
    margin-block: 0.75rem;
  }
  .error {
    color: var(--color-status-danger-label);
  }
</style>
