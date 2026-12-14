<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import type { LabAccess, LabState as Lab } from '#lib/server/lab/reveal-lab.ts';
  import type { Reveal } from '@uuli/contract';
  import RevealPlayer from '#lib/reveal/RevealPlayer.svelte';
  import { silentVoice, splitWords } from '#lib/reveal/voice.ts';
  import { elevenVoice } from '#lib/voice/eleven.ts';

  /**
   * Preview the local investigation or ask the selected AI to write a separate lab reveal.
   *
   *   /dev/reveal-lab            timings and the two scripts side by side
   *   /dev/reveal-lab?voice=none plays without a voice
   */
  const fullTextLabel = 'Let my AI read the full text';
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

  let starting = $state(false);
  let error = $state('');
  // Older runs kept only a generic error. The call still distinguishes a
  // provider that never answered from a story that failed the evidence checks.
  const lastError = $derived(
    lab?.error === 'The chapters could not be written.' &&
      lab.calls?.some((c) => c.id === 'portrait' && c.ok === false)
      ? 'The AI call failed before Uuli could check the chapters. Check the connection and sign-in.'
      : lab?.error
  );
  const signInFailure = $derived(
    lab?.status === 'failed' &&
      lab.calls?.some((c) => c.id === 'portrait' && c.failure === 'sign-in')
      ? lab.writer
      : undefined
  );
  const busy = $derived(starting || lab?.status === 'running');
  let access = $state<LabAccess | null>(null);
  let checking = $state(false);
  let changedProfile = $state('');
  let accessError = $state('');
  const writable = $derived(
    !checking && access?.state === 'connected' && access.fullText && access.profile.fullText
  );
  const selected = $derived(access?.state === 'connected' ? access.cli : undefined);
  const alternate = $derived(
    access?.state === 'connected' && writable ? access.alternate : undefined
  );
  const readAccess = () => get<LabAccess>('/dev/reveal-lab?access=1');

  async function refreshAccess() {
    if (checking) return;
    checking = true;
    try {
      access = await readAccess();
      accessError = '';
    } catch {
      access = null;
      accessError = 'Could not check full text access.';
    } finally {
      checking = false;
    }
  }

  async function changeAccess(which: 'global' | 'profile', on: boolean) {
    if (checking || busy || access?.state !== 'connected') return;
    const id = access.profile.id;
    checking = true;
    error = accessError = '';
    try {
      if (which === 'global') await send('/api/ai-access', 'POST', { readsText: on });
      else await send('/api/mcp-profiles', 'POST', { id, fullText: on });
      const next = await readAccess();
      if (
        next.state !== 'connected' ||
        next.profile.id !== id ||
        (which === 'global' ? next.fullText : next.profile.fullText) !== on
      )
        throw new Error();
      if (which === 'profile') changedProfile = id;
      access = next;
    } catch {
      access = null;
      accessError = 'Could not confirm the change. Check access before writing.';
    } finally {
      checking = false;
    }
  }

  async function run(mode: 'classic' | 'study' | 'preview', once?: 'codex' | 'claude') {
    if (mode !== 'preview' && !writable) return;
    starting = true;
    error = '';
    try {
      const response = await fetch('/dev/reveal-lab', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode,
          once,
          expectedProfile:
            mode !== 'preview' && access?.state === 'connected' ? access.profile.id : undefined
        })
      });
      if (!response.ok) throw new Error();
      const next = (await response.json()) as Lab;
      if (next.status === 'failed') {
        await refreshAccess();
        error = next.error ?? 'Could not write the reveal.';
        return;
      }
      lab = next;
      if (lab.status === 'running') poll ??= setInterval(load, 1000);
    } catch {
      error = 'Could not reach the lab. Please try again.';
    } finally {
      starting = false;
    }
  }

  onMount(() => {
    void refreshAccess();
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

  const spokenWords = (r: Reveal) => r.script.reduce((n, b) => n + splitWords(b.text).length, 0);
  const claims = (r: Reveal | null) => r?.script.map((b) => `${b.kind}: ${b.text}`) ?? [];
</script>

{#snippet counts(r: Reveal)}
  <p class="note">
    {spokenWords(r)} spoken words · {r.observations.length} observations · {r.chapters?.length ?? 0} chapters
    · {r.observations.filter((o) => o.chapterId === 'mirror').length} in the Mirror
  </p>
{/snippet}

<svelte:window onfocus={() => void refreshAccess()} />

{#if playing && lab?.reveal}
  {@const voice = silent ? silentVoice() : elevenVoice()}
  <RevealPlayer
    reveal={lab.reveal}
    {voice}
    onanswer={(text) => void saveFocus(text)}
    onfinish={() => (playing = false)}
    onhelp={() => {}}
  />
  <button type="button" class="back" onclick={() => (playing = false)}>Back to the lab</button>
{:else}
  <main class="lab">
    <a class="note" href="/home">Back to Home</a>
    <h1>Reveal lab</h1>
    <p class="note">
      Explore your enabled sources across weeks, then look for details beyond the sample. Preview
      stays on this Mac. Writing runs a fresh read and shares selected evidence with your chosen AI.
      Your saved reveal stays as it is.
    </p>
    <section class="panel" aria-label="Writing access">
      {#if accessError}
        <p role="alert">{accessError}</p>
        <button type="button" class="underline" disabled={checking} onclick={refreshAccess}>
          Check again
        </button>
      {:else if access?.state === 'connected'}
        {@const ai = AI_NAME[access.cli]}
        <div class="flex items-center gap-4">
          <div class="flex-1">
            <strong>{fullTextLabel}</strong>
            <p class="note" id="full-text-scope">
              Allow your AI to use saved passages, including other people’s messages, for answers
              and background work. This applies across profiles within their individual limits. This
              setting stays on in Uuli Dev until you turn it off.
            </p>
          </div>
          <Toggle
            label={fullTextLabel}
            describedBy="full-text-scope"
            checked={access.fullText}
            disabled={checking || busy}
            onchange={(on) => void changeAccess('global', on)}
          />
        </div>
        {#if !access.profile.fullText || changedProfile === access.profile.id}
          <div class="mt-3 flex items-center gap-4">
            <p class="flex-1" id="profile-scope">
              Allow full text for chats and requests from the selected {ai} profile. Writing requires
              both switches.
            </p>
            <Toggle
              label={'Full text for ' + ai}
              describedBy="profile-scope"
              checked={access.profile.fullText}
              disabled={checking || busy || !access.fullText}
              onchange={(on) => void changeAccess('profile', on)}
            />
          </div>
        {/if}
        <p class="mt-3" aria-live="polite">
          {#if checking}Checking access…
          {:else if writable}Full text is on. Your selected AI is {ai}.
          {:else}Preview is available. Writing with {ai} requires full text access.{/if}
        </p>
      {:else if access}
        <p>
          {access.state === 'private' ? 'Private mode is on.' : 'No AI is selected.'} You can preview
          locally or <a class="underline" href="/settings#connect">connect an AI in Settings</a> to write
          a reveal.
        </p>
      {:else}Checking access…{/if}
    </section>
    {#if error}
      <p role="alert" class="error copyable">{error}</p>
    {:else if signInFailure}
      <p role="alert" class="error copyable">
        The lab couldn’t use your {AI_NAME[signInFailure]} sign-in. No new story was written.
      </p>
    {:else if lastError}
      <p role="alert" class="error copyable">{lastError}</p>
    {/if}
    <section aria-label="Broader reveal">
      <h2>Write a broader reveal</h2>
      <p>
        This is a complete story of its own. Uuli aims for 500–700 spoken words and 12–18 distinct
        observations across five chapters, including the Mirror. With less evidence, the story can
        be shorter.
      </p>
      {#if alternate && selected}
        <p class="note">
          Choose who receives the selected examples. A one-time run uses your default {AI_NAME[
            alternate
          ]} profile and keeps {AI_NAME[selected]} selected in Settings.
        </p>
      {/if}
      <div class="actions">
        <button
          class:primary={!signInFailure}
          type="button"
          onclick={() => run('study')}
          disabled={busy || !writable}
        >
          {selected
            ? (selected === signInFailure ? 'Retry with ' : 'Write with ') + AI_NAME[selected]
            : 'Write a broader reveal'}
        </button>
        {#if alternate}
          {@const other = alternate}
          <button type="button" disabled={busy} onclick={() => run('study', other)}>
            {signInFailure === other ? 'Retry once with ' : 'Write once with '}{AI_NAME[other]}
          </button>
        {/if}
        {#if signInFailure}<a class="underline" href="/settings#connect">Check AI settings</a>{/if}
        {#if lab?.reveal}
          <button type="button" onclick={() => (playing = true)}>Play the lab reveal</button>
        {/if}
      </div>
    </section>
    <div class="actions">
      <button type="button" onclick={() => run('preview')} disabled={busy}>Preview locally</button>
      <button type="button" onclick={() => run('classic')} disabled={busy || !writable}>
        Run original lab{selected ? ' with ' + AI_NAME[selected] : ''}
      </button>
    </div>
    {#if lab?.writer}<p class="note">Writer for this run · {AI_NAME[lab.writer]}</p>{/if}
    {#if busy}<p role="status">{lab?.discovery?.stage ?? 'Running the lab'}…</p>{/if}

    {#if lab?.mode === 'study' && lab.reveal}
      <section class="panel copyable" aria-label="Broader reveal results" aria-live="polite">
        {@render counts(lab.reveal)}
        {#if lab.proposed === undefined}
          <p>
            This result used the earlier short format. Write a new broader reveal to try the longer
            version.
          </p>
        {:else}
          <p>
            Uuli kept {lab.reveal.observations.length} of {lab.proposed} proposed observations after checking
            the evidence and removing repeats.
          </p>
        {/if}
      </section>
    {/if}
    {#if lab?.discovery}
      {@const d = lab.discovery}
      {@const selected = d.trails.filter((t) => t.examples.length)}
      <section class="panel copyable">
        <h2>1. What Uuli sampled</h2>
        <p class="note">
          Distinct, dated passages after filtering. Messages and mail include only what you sent in
          the past 90 days. Each file or AI session gets at most one place in the sample.
        </p>
        <table>
          <thead>
            <tr>
              <th>Source</th><th>Available</th><th>Sampled</th><th>Weeks</th><th>Topics</th><th>
                Examples chosen
              </th>
            </tr>
          </thead>
          <tbody>
            {#each d.coverage as c (c.source)}
              <tr>
                <th>{c.source}</th><td>{c.available.toLocaleString()}</td><td>
                  {c.sampled.toLocaleString()}
                </td><td>{c.weeks}</td><td>{c.topics}</td><td>{c.selected}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if !d.coverage.length && !busy}<p>
            No eligible passages. Check your Dev read settings and run Read my Mac if needed.
          </p>{/if}
      </section>
      {#if d.trails.length && (lab.status !== 'running' || lab.ms)}
        <section class="panel copyable">
          <h2>2. What held up across weeks</h2>
          <p class="note">
            {selected.length} of {d.trails.length} leads selected. Each needs three weeks, or two sources
            across two weeks. Open a lead to see its examples. A shared term can still be a coincidence.
          </p>
          {#each selected as t (t)}
            <details>
              <summary>
                <strong>{t.words.join(' · ')}</strong> · {t.origin} · {t.weeks} weeks · {t.extra} of {t.matches}
                matches outside sample
                {#if lab.reveal}
                  · {t.used.length ? [...new Set(t.used)].join(', ') : 'Uncited'}{/if}
              </summary>
              {#each t.examples as e (e)}
                <p>
                  <strong>
                    {e.source} · {e.day}{e.title ? ' · ' + e.title : ''}{e.extra
                      ? ' · Found on second pass'
                      : ''}
                  </strong><br />{e.text}
                </p>
              {/each}
            </details>
          {/each}
          {#if d.trails.length > selected.length}
            <details>
              <summary>Why {d.trails.length - selected.length} leads stopped here</summary>
              {#each d.trails.filter((t) => !t.examples.length) as t (t)}
                <p>{t.words.join(' · ')} · {t.origin} · {t.weeks} weeks · {t.result}</p>
              {/each}
            </details>
          {/if}
        </section>
      {/if}
    {/if}
    {#if lab}
      <details class="panel copyable">
        <summary>Timing and AI calls</summary>
        <ul class="facts">
          <li>Read time: {s(lab.ms?.scan)} ({lab.scanned.toLocaleString()} items)</li>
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
      </details>
    {/if}

    <section class="sides copyable">
      <div>
        <h2>Saved reveal</h2>
        {#if current}{@render counts(current)}
          <p class="headline">{current.headline}</p>{/if}
        <ol>
          {#each claims(current) as line, i (i)}<li>{line}</li>{/each}
        </ol>
      </div>
      <div>
        <h2>
          {lab?.mode === 'study' || lab?.discovery
            ? '3. The broader reveal'
            : lab?.mode === 'classic'
              ? 'Original lab reveal'
              : 'Lab reveal'}
        </h2>
        {#if lab?.preview}<p class="note">
            This is a local preview. No new story has been written.
          </p>{/if}
        {#if lab?.reveal}{@render counts(lab.reveal)}
          <p class="headline">{lab.reveal.headline}</p>{/if}
        <ol>
          {#each claims(lab?.reveal ?? null) as line, i (i)}<li>{line}</li>{/each}
        </ol>
        {#if lab?.reveal}
          <h3>Every insight, with its proof</h3>
          {#each lab.reveal.observations as o (o.id)}
            <div class="obs">
              <p><strong>{o.id} · {o.claim}</strong></p>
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
    block-size: 100%;
    overflow: auto;
    padding-block: 2rem;
    padding-inline: max(2rem, 50% - 43rem);
    color: var(--color-content-primary);
  }
  .note,
  .facts {
    color: var(--color-content-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-block: 1rem;
  }
  .actions button,
  .back {
    padding: 0.4rem 0.9rem;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-4);
  }
  .lab h1 {
    font-size: 1.75rem;
    margin-block: 1rem 0.5rem;
    font-weight: 600;
  }
  .lab h2 {
    font-size: 1.15rem;
    margin-block-end: 0.5rem;
    font-weight: 600;
  }
  .actions .primary {
    background: var(--color-action-primary);
    color: var(--color-action-primary-label);
  }
  .panel {
    background: var(--color-surface-card);
    border-radius: var(--radius-8);
    padding: 1rem;
    margin-block: 1rem;
    overflow: auto;
  }
  section details {
    border-block-start: 1px solid var(--color-border-subtle);
    margin-block-start: 0.75rem;
    padding-block-start: 0.75rem;
  }
  summary,
  button:enabled {
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.55;
  }
  details p,
  .sides li {
    overflow-wrap: anywhere;
    margin-block-start: 0.75rem;
  }
  table {
    inline-size: 100%;
  }
  @media (max-width: 46rem) {
    .lab .sides {
      grid-template-columns: 1fr;
    }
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
