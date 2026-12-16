<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import type { guideView } from '#lib/server/writing/guide.ts';
  type Guide = Awaited<ReturnType<typeof guideView>>;
  let { study, guideOpen = false }: { study: boolean; guideOpen?: boolean } = $props();
  let opened = $derived(guideOpen);
  let example = $state(false);
  let guide = $state<Guide | null>(null);
  let busy = $state(false);
  let error = $state('');
  let part = $state<'overall' | Guide['registers'][number]['register']>('overall');
  let editing = $state(false);
  const draft = $derived(unfinished('guide:' + part));
  const correction = $derived(
    unfinished('guide-correction:' + part + ':' + (example ? 'example' : 'note'))
  );
  const register = $derived(guide?.registers.find((r) => r.register === part));
  const current = $derived(part === 'overall' ? guide?.overall : register?.guide);

  const words = $derived(draft.entry?.body ?? current ?? '');
  async function load() {
    const response = await fetch('/api/writing');
    if (!response.ok) throw new Error();
    return (await response.json()).guide as Guide;
  }
  $effect(() => {
    if (!opened) return;
    void study;
    let active = true;
    load()
      .then((v) => {
        if (active) guide = v;
      })
      .catch(() => {
        if (active) error = 'Uuli could not read your writing guide.';
      });
    return () => {
      active = false;
    };
  });
  async function change(action: string, fields: Record<string, string> = {}) {
    const r = await fetch('/api/writing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...fields })
    });
    const result = await r.json();
    if (!r.ok) throw new Error(result.error ?? 'Uuli could not save the change.');
    guide = result.status.guide;
    return result.written === true;
  }
  async function save(
    action: 'edit' | 'correct' | 'uncorrect' | 'refresh',
    fields: Record<string, string> = {}
  ) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await change(action, fields);
      const written = action === 'refresh' && (await change('rewrite'));
      if (action === 'edit') {
        draft.clear();
        editing = false;
      }
      if (action === 'correct') correction.clear();
      toast(
        action === 'refresh'
          ? written
            ? 'Writing guide updated.'
            : 'No new guide was written.'
          : 'Saved.'
      );
    } catch (e) {
      error = e instanceof Error ? e.message : 'Uuli could not confirm the change.';
    } finally {
      busy = false;
    }
  }
</script>

<details id="guide" class="px-4 py-3" bind:open={opened}>
  <summary class="cursor-pointer text-body font-medium">Your writing guide & examples</summary>
  {#if guide}
    <div class="mt-3 flex flex-col items-start gap-2">
      <div class="flex flex-col gap-1 text-small">
        Writing style
        <Dropdown
          label="Writing style"
          bind:value={part}
          disabled={busy || editing || !!draft.entry}
          options={[
            { value: 'overall' as const, label: 'Overall' },
            ...guide.registers.map((r) => ({ value: r.register, label: r.label }))
          ]}
        />
      </div>
      {#if editing || draft.entry}
        <label class="w-full text-small">
          Guide text
          <textarea
            disabled={busy}
            value={words}
            oninput={(e) => draft.edit(e.currentTarget.value, current ?? '')}
            maxlength={2000}
            rows="4"
            class="field copyable mt-1 w-full p-2"></textarea>
        </label>
        <div class="flex gap-2">
          <Button size="sm" disabled={busy} onclick={() => save('edit', { part, text: words })}>
            Save guide
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onclick={() => {
              draft.clear();
              editing = false;
            }}
          >
            Cancel
          </Button>
        </div>
      {:else}
        {#if current}<p class="copyable text-small">{current}</p>{:else}<p
            class="text-content-muted text-small"
          >
            No guide for this style yet.
          </p>{/if}
        {#if register && !register.edited}
          {#each register.dos as line}<p class="text-small">Do: {line}</p>{/each}
          {#each register.donts as line}<p class="text-small">Avoid: {line}</p>{/each}
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => {
              editing = true;
            }}
          >
            Edit guide
          </Button>
          {#if study}<Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => save('refresh')}
            >
              Update from my writing
            </Button>{/if}
        </div>
      {/if}
      <label class="text-small flex items-center gap-2">
        <input type="checkbox" disabled={busy} bind:checked={example} />Use my own example
      </label>
      <label class="mt-2 w-full text-small">
        {example
          ? 'Add a short example. Your AI may see it when drafting, even with study off.'
          : 'What should Uuli remember about how you write?'}
        <input
          class="field mt-1 w-full px-2 py-1"
          maxlength={400}
          disabled={busy}
          bind:value={correction.text}
        />
      </label>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || !correction.text.trim()}
        onclick={() =>
          save('correct', {
            kind: example ? 'me' : 'note',
            text: correction.text,
            ...(part === 'overall' ? {} : { register: part })
          })}
      >
        {example ? 'Save example' : 'Save correction'}
      </Button>
      {#each [...guide.corrections.map( (c) => ({ ...c, words: c.text }) ), ...guide.feedback.map( (f) => ({ ...f, words: f.what }) )].filter((c) => !c.register || c.register === part) as note (note.id)}
        <div class="flex items-center gap-2">
          <span class="copyable text-small">{note.words}</span>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onclick={() => save('uncorrect', { id: note.id })}
          >
            Remove
          </Button>
        </div>
      {/each}
    </div>
  {/if}
  {#if error}<p class="text-small text-status-danger-label" role="alert">{error}</p>{/if}
</details>
