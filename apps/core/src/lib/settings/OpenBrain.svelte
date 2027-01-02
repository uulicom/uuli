<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';

  type Conflict = { key: string; local: string; incoming: string; at: string };
  type Counts = {
    updated: number;
    kept: number;
    deleted: number;
    review: number;
    conflicts?: Conflict[];
    found: number;
    total: number;
    imported: number;
    already: number;
    empty: number;
    restricted: number;
    held: Record<string, number>;
  };
  type Update =
    ({ phase: 'reading' | 'importing' | 'done' } & Counts) | { phase: 'error'; why: string };
  const tokens = 'https://supabase.com/dashboard/account/tokens';
  const count = (n: number) => n.toLocaleString();
  let expanded = $state(false);
  let project = $state('');
  let token = $state('');
  let imported = $state(0);
  let active = $state<AbortController>();
  let removing = $state(false);
  let message = $state('');
  let progress = $state<Counts>();
  let tokenUsed = $state(false);
  let generation = 0;
  let conflicts = $state<Conflict[]>([]);
  let deciding = $state(false);
  let decisionMessage = $state('');
  const busy = $derived(!!active || removing || deciding);
  async function decide(choice: 'local' | 'remote') {
    if (busy || !conflicts.length) return;
    deciding = true;
    decisionMessage = '';
    const { key, incoming, at } = conflicts[0];
    try {
      const r = await fetch('/api/import/open-brain', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, incoming, at, choice })
      });
      if (!r.ok) throw new Error();
      conflicts.shift();
      decisionMessage =
        choice === 'local'
          ? 'Kept your Uuli version.'
          : `Used the Open Brain version on this ${platform.words.computer}.`;
      void refreshCount();
    } catch {
      decisionMessage =
        'Uuli couldn’t apply that choice. Import again to compare the latest versions.';
    } finally {
      deciding = false;
    }
  }
  async function refreshCount() {
    const request = ++generation;
    try {
      const r = await fetch('/api/import', { cache: 'no-store' });
      const body = await r.json();
      if (request === generation && r.ok) imported = body.imported;
    } catch {
      // Keep the previous count until the core is available again.
    }
  }
  onMount(() => {
    void refreshCount();
    return () => {
      active?.abort();
    };
  });

  function update(line: string) {
    const status: Update = JSON.parse(line);
    if (status.phase === 'error') {
      conflicts = [];
      message = status.why;
      return true;
    }
    if (status.conflicts) conflicts.push(...status.conflicts);
    progress = status;
    const n = count(status.total);
    if (status.phase !== 'done') {
      message =
        (status.phase === 'reading' ? 'Reading ' : 'Processing ') +
        count(status.found) +
        ' of ' +
        n +
        ' eligible thoughts…';
      return false;
    }
    const held = Object.values(status.held).reduce((s, v) => s + v, 0);
    if (
      status.found !== status.total ||
      status.review !== conflicts.length ||
      status.imported +
        status.empty +
        status.already +
        status.updated +
        status.kept +
        status.deleted +
        status.review +
        held !==
        status.total
    ) {
      throw new Error('Incomplete import');
    }
    const details = [
      count(status.imported) + ' added',
      status.updated && count(status.updated) + ' updated',
      status.kept && count(status.kept) + ' kept in Uuli',
      status.deleted && count(status.deleted) + ' previously removed',
      status.review && count(status.review) + ' changed in both places',
      status.already && count(status.already) + ' already saved',
      status.empty && count(status.empty) + ' empty',
      held && count(held) + ' held by your privacy rules'
    ]
      .filter(Boolean)
      .join(', ');
    message =
      'Reviewed all ' +
      n +
      ' eligible thoughts. ' +
      details +
      '.' +
      (status.restricted ? ' Excluded ' + count(status.restricted) + ' restricted.' : '');
    expanded = false;
    project = '';
    return true;
  }
  async function start() {
    if (busy || !project.trim() || !token.trim()) return;
    const controller = new AbortController();
    active = controller;
    tokenUsed = true;
    conflicts = [];
    decisionMessage = '';
    progress = undefined;
    message = 'Checking your Open Brain project…';
    try {
      const response = fetch('/api/import/open-brain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: project.trim(), token: token.trim() }),
        signal: controller.signal
      });
      token = '';
      const r = await response;
      if (!r.body) throw new Error('Missing stream');
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      for (;;) {
        const part = await reader.read();
        if (part.done) {
          if (text.trim() && update(text)) return;
          throw new Error('Incomplete stream');
        }
        const lines = (text + part.value).split('\n');
        text = lines.pop() ?? '';
        for (const line of lines) {
          if (line.trim() && update(line)) return;
        }
      }
    } catch {
      conflicts = [];
      message =
        (controller.signal.aborted ? 'Import stopped.' : 'Uuli couldn’t verify the full import.') +
        ' Try again to finish. Uuli skips thoughts already saved.';
    } finally {
      active = undefined;
      progress = undefined;
      void refreshCount();
    }
  }
  async function removeImported() {
    if (busy) return;
    removing = true;
    try {
      const r = await fetch('/api/import', { method: 'DELETE' });
      if (!r.ok) throw new Error('Remove failed');
      const { removed } = await r.json();
      message = 'Removed ' + count(removed) + ' imported thoughts.';
      imported = 0;
      conflicts = [];
      decisionMessage = '';
    } catch {
      message = 'Uuli couldn’t remove your imported thoughts. Try again.';
    } finally {
      removing = false;
      void refreshCount();
    }
  }
</script>

<div id="open-brain" tabindex="-1" class="card text-small flex flex-col gap-3 px-4 py-4">
  <div>
    <h3 class="text-body font-medium">Bring your Open Brain</h3>
    <p class="text-content-secondary mt-1 max-w-[38rem]">
      Import your thoughts from Supabase. Uuli skips restricted thoughts and keeps the original
      dates. Import again to pick up changes without losing your edits or bringing back thoughts you
      removed.
    </p>
    {#if imported}<p class="text-content-muted mt-1">
        {count(imported)}
        {imported === 1 ? 'thought' : 'thoughts'} imported on this {platform.words.computer}.
      </p>{/if}
  </div>
  {#if expanded && !active}
    <div class="flex max-w-[38rem] flex-col gap-4">
      <div class="flex flex-col gap-1.5">
        <label class="font-medium" for="brain-project">
          1. Open your <a
            class="underline"
            href="https://supabase.com/dashboard/projects"
            rel="noreferrer"
          >
            Supabase project
          </a>
        </label>
        <p class="text-content-secondary">
          Choose the project you use for Open Brain. Copy the address from your browser and paste it
          here.
        </p>
        <input
          id="brain-project"
          aria-label="Supabase project URL or reference"
          class="field copyable h-9 w-full px-2.5"
          placeholder="Project URL or reference"
          autocomplete="off"
          spellcheck="false"
          bind:value={project}
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <label class="font-medium" for="brain-token">
          2. Create a <a href={tokens} rel="noreferrer" class="underline">Supabase access token</a>
        </label>
        <p class="text-content-secondary">
          Generate a scoped token for this project only. Choose a short expiry. Under permissions,
          select only <strong>Database → Read only</strong>. Copy the token here.
        </p>
        <input
          id="brain-token"
          aria-label="Read-only Supabase access token"
          type="password"
          autocomplete="new-password"
          spellcheck="false"
          class="field copyable h-9 w-full px-2.5"
          placeholder="Paste your scoped token"
          bind:value={token}
        />
        <p class="text-content-muted">
          This permission can read the project’s database. Uuli reads only the thoughts table, sends
          the token only to Supabase and never saves it. Keep full-access keys and passwords out of
          this field.
        </p>
      </div>
    </div>
  {/if}
  {#if message}
    <div class="bg-surface-inset rounded-8 px-3 py-2" role="status">
      {message}
      {#if active && progress?.total}
        <progress
          class="mt-2 block w-full accent-current"
          aria-label="Thoughts processed"
          max={progress.total}
          value={progress.found}
        ></progress>
      {/if}
    </div>
  {/if}
  {#if !active && !expanded && conflicts.length}
    {const current = $derived(conflicts[0])}
    <section class="flex flex-col gap-3" aria-label="Review Open Brain changes">
      <div>
        <h4 class="text-body font-semibold">
          Changed in both places · {count(conflicts.length)} to review
        </h4>
        <p class="text-content-secondary mt-1">
          Your Uuli version stays unless you choose otherwise. If you leave, import again to review.
          Nothing changes in Supabase.
        </p>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        {#each [{ label: 'In Uuli', text: current.local }, { label: 'In Open Brain', text: current.incoming }] as side}
          <div class="bg-surface-inset rounded-8 min-w-0 p-3">
            <h5 class="text-content-secondary mb-2 font-semibold">{side.label}</h5>
            <p class="copyable max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
              {side.text}
            </p>
          </div>
        {/each}
      </div>
      <div class="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onclick={() => decide('local')}>Keep Uuli version</Button>
        <Button size="sm" variant="secondary" disabled={busy} onclick={() => decide('remote')}>
          Use Open Brain version
        </Button>
      </div>
    </section>
  {/if}
  {#if decisionMessage}<p role="status">{decisionMessage}</p>{/if}
  {#if active}
    <p class="text-content-muted">
      Stay in Privacy &amp; data until the import finishes. Leaving stops the import.
    </p>
  {:else if tokenUsed}
    <p class="text-content-secondary">
      When you’re done, <a class="underline" href={tokens} rel="noreferrer">
        revoke this token in Supabase
      </a>.
    </p>
  {/if}
  <div class="flex flex-wrap items-center gap-2">
    {#if active}
      <Button variant="secondary" size="sm" onclick={() => active?.abort()}>Stop import</Button>
    {:else if expanded}
      <Button size="sm" disabled={!project.trim() || !token.trim()} onclick={start}>
        Import thoughts
      </Button>
      <Button
        variant="quiet"
        size="sm"
        onclick={() => {
          expanded = false;
          project = '';
          token = '';
          message = '';
        }}
      >
        Cancel
      </Button>
    {:else}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onclick={() => {
          expanded = true;
          decisionMessage = '';
          message = '';
        }}
      >
        Import from Supabase
      </Button>
      {#if imported}<Button size="sm" variant="quiet" busy={removing} onclick={removeImported}>
          Remove what was imported
        </Button>{/if}
    {/if}
  </div>
</div>
