<script lang="ts">
  import { dateWords } from '@uuli/contract';
  import { send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';

  /**
   * "Let my AI save to Uuli" and "Let my AI read the full text". Both off unless allowed, saved
   * at once; a refused save says so and the switch goes back. Under them, what the AI saved, changed or forgot this week, each
   * with Undo.
   */
  interface Change {
    id: string;
    kind: 'save' | 'update' | 'forget';
    at: string;
    text: string;
  }

  let { ontext, dev = false }: { ontext?: (allowed: boolean) => void; dev?: boolean } = $props();
  let saves = $state(false);
  let readsText = $state(false);
  let changes = $state<Change[]>([]);
  let kept = $state<{ kept: number; embedded: number } | null>(null);

  /** A read that fails answers null. */
  function read<T>(path: string): Promise<T | null> {
    return fetch(path)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .catch(() => null);
  }

  /** Each read on its own: one that fails leaves its part as it was. */
  async function load() {
    const [a, t, p] = await Promise.all([
      read<{ saves: boolean; readsText: boolean }>('/api/ai-access'),
      read<{ changes: Change[] }>('/api/thoughts'),
      read<{ kept: number; embedded: number }>('/api/passages')
    ]);
    if (a) {
      saves = a.saves;
      readsText = a.readsText;
      ontext?.(readsText);
    }
    if (t) changes = t.changes;
    if (p) kept = p;
  }

  $effect(() => {
    void load();
  });

  async function set(field: 'saves' | 'readsText', on: boolean) {
    const saved = await runSave(() => send('/api/ai-access', 'POST', { [field]: on }), toast);
    if (saved) {
      if (field === 'readsText') {
        ontext?.(on);
        if (platform.os === 'linux') await refreshWatch();
      }
      return;
    }
    if (field === 'saves') saves = !on;
    else readsText = !on;
  }

  /** The row goes once the core has undone it; a refusal says "That did not undo." */
  async function undo(id: string) {
    const done = await runUndo(async () => {
      const r = await send<{ ok: boolean }>('/api/thoughts', 'POST', { undo: id });
      if (!r.ok) throw new Error('/api/thoughts: refused');
    }, toast);
    if (done) changes = changes.filter((c) => c.id !== id);
  }

  const VERB = { save: 'Saved', update: 'Changed to', forget: 'Forgot' } as const;
  const when = (at: string) => dateWords(at);
</script>

<div class="card flex flex-col gap-3 px-4 py-3">
  <div id="ai-save" tabindex="-1" class="flex items-center gap-4">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Let my AI save to Uuli</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if dev}
          External AI apps save to the installed Uuli. Open AI providers there to manage this
          setting.
        {:else}
          Connected AI profiles with “Allow changes” under Profile access can save, update and
          forget thoughts. You can undo each change below for a week.
        {/if}
      </div>
    </div>
    {#if !dev}<Toggle
        bind:checked={saves}
        label="Let my AI save to Uuli"
        onchange={(on) => set('saves', on)}
      />{/if}
  </div>

  <div id="full-text" tabindex="-1" class="flex items-center gap-4">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Let my AI read the full text</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        When on, your AI can read earlier chat messages, agent instructions and saved passages,
        including other people’s messages. When off, it gets your current question and counts. Your
        reveal stays local. Background AI, images and chat tools pause.
      </div>
    </div>
    <Toggle
      bind:checked={readsText}
      label="Let my AI read the full text"
      onchange={(on) => set('readsText', on)}
    />
  </div>

  {#if kept?.kept}
    <div class="text-small text-content-muted">
      Uuli keeps {kept.kept.toLocaleString()} passages of full text on this computer, {kept.embedded.toLocaleString()}
      of them read for meaning so far.
    </div>
  {/if}

  {#if changes.length}
    <div class="flex flex-col gap-2 pt-1">
      <div class="text-small text-content-muted font-medium">Your AI saved, this week</div>
      {#each changes as c (c.id)}
        <div class="row flex items-center gap-3">
          <div class="text-body min-w-0 flex-1">
            <span class="text-content-muted">{VERB[c.kind]}</span>
            "{c.text}"
            <span class="text-content-muted text-small">· {when(c.at)}</span>
          </div>
          <Button variant="quiet" size="sm" onclick={() => undo(c.id)}>Undo</Button>
        </div>
      {/each}
    </div>
  {/if}
</div>
