<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { get, send, READ_FAILED } from '#lib/api.ts';
  import type { Spelling } from '#lib/server/vocabulary.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  const path = '/api/listen/vocabulary';
  let entries = $state<Spelling[] | null>(null);
  let write = $state('');
  let heard = $state<string[]>([]);
  let pending = $state('');
  let tagInput = $state<HTMLInputElement>();
  let editing = $state<number | null>(null);
  let saving = $state(false);
  let error = $state('');
  let input = $state<HTMLInputElement>();
  const drafting = $derived(editing !== null || !!write || !!heard.length || !!pending);

  async function load() {
    error = '';
    try {
      entries = (await get<{ entries: Spelling[] }>(path)).entries;
    } catch {
      error = READ_FAILED;
    }
  }
  onMount(load);

  function edit(index: number | null) {
    editing = index;
    const entry = index === null ? null : entries?.[index];
    write = entry?.write ?? '';
    heard = [...(entry?.heard ?? [])];
    pending = '';
    error = '';
    void tick().then(() => input?.focus());
  }

  function addTag() {
    const word = pending.trim().normalize().replace(/\s+/g, ' ');
    pending = '';
    error = '';
    if (word && ![write.trim(), ...heard].some((tag) => tag.toLowerCase() === word.toLowerCase())) {
      heard.push(word);
    }
  }

  function removeTag(index: number) {
    heard.splice(index, 1);
    error = '';
    tagInput?.focus();
  }

  function tagKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      addTag();
    } else if (event.key === 'Backspace' && !pending && heard.length) {
      event.preventDefault();
      removeTag(heard.length - 1);
    }
  }

  async function save(next: Spelling[]) {
    if (saving) return;
    saving = true;
    error = '';
    try {
      const result = await send<{ entries: Spelling[] } | { error: string }>(path, 'POST', {
        entries: next
      });
      if ('error' in result) {
        error = result.error;
        return;
      }
      entries = result.entries;
      edit(null);
    } catch {
      error = 'Could not save your vocabulary. Try again.';
    } finally {
      saving = false;
    }
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!entries || !write.trim()) return;
    addTag();
    const next = [...entries];
    next[editing ?? next.length] = { write, heard };
    void save(next);
  }
</script>

<div class="@container grid min-w-0 gap-3">
  {#if entries}
    <form class="card grid gap-2 px-4 py-3" onsubmit={submit}>
      <div class="flex flex-wrap items-start gap-3">
        <label class="text-small grid min-w-0 flex-1 basis-32 gap-1 font-medium">
          Preferred spelling
          <input
            class="field w-full min-w-0 px-2 py-1"
            bind:this={input}
            bind:value={write}
            disabled={saving}
            maxlength="100"
            placeholder="Uuli"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
          />
        </label>
        <div class="grid min-w-0 flex-[2_1_15rem] gap-1">
          <label for="vocabulary-heard" class="text-small font-medium">Heard as (optional)</label>
          <div
            class="field text-small focus-within:border-accent-line focus-within:ring-accent-surface flex flex-wrap items-center gap-1 px-1.5 py-1 focus-within:ring-3"
          >
            {#each heard as tag, index (tag)}
              <button
                type="button"
                class="bg-surface-inset text-content-secondary hover:text-content-primary rounded-6 inline-flex max-w-full items-center gap-1 px-1.5"
                disabled={saving}
                title="Remove tag {tag}"
                aria-label="Remove tag {tag}"
                onclick={() => removeTag(index)}
              >
                <span class="min-w-0 wrap-anywhere">{tag}</span>
                <Icon name="x" size={12} />
              </button>
            {/each}
            <input
              id="vocabulary-heard"
              class="min-w-0 flex-1 basis-24 bg-transparent px-0.5 outline-none"
              bind:this={tagInput}
              bind:value={pending}
              onkeydown={tagKey}
              disabled={saving}
              maxlength="100"
              placeholder={heard.length ? 'Add another' : 'Type a variant'}
              aria-describedby="vocabulary-help"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
            />
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p id="vocabulary-help" class="text-content-muted text-small min-w-0 flex-1 basis-56">
          Press Enter after each variant. Leave blank for capitalization only.
        </p>
        <div class="flex gap-1">
          {#if drafting}
            <Button variant="quiet" size="sm" disabled={saving} onclick={() => edit(null)}>
              Cancel
            </Button>
          {/if}
          <Button type="submit" size="sm" variant="secondary" disabled={!write.trim() || saving}>
            {editing === null ? 'Add' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
    {#if entries.length > (editing === null ? 0 : 1)}
      <div class="card min-w-0 overflow-hidden">
        <table
          class="w-full table-fixed text-start @max-[32rem]:block"
          aria-label="Saved vocabulary"
        >
          <thead class="text-caption text-content-secondary bg-surface-sunken @max-[32rem]:sr-only">
            <tr>
              <th scope="col" class="py-2 ps-4 text-start font-medium">Heard as</th>
              <th scope="col" class="w-10"><span class="sr-only">Becomes</span></th>
              <th scope="col" class="w-[32%] py-2 text-start font-medium">Preferred spelling</th>
              <th scope="col" class="w-24"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody class="@max-[32rem]:block">
            {#each entries as entry, i (entry.write)}
              {#if i !== editing}
                <tr
                  class="border-border-subtle border-t @max-[32rem]:grid @max-[32rem]:gap-2 @max-[32rem]:px-4 @max-[32rem]:py-3 @max-[32rem]:first:border-t-0"
                >
                  <td class="py-3 ps-4 @max-[32rem]:p-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      {#if entry.heard.length}<span
                          class="text-small text-content-muted hidden @max-[32rem]:block"
                        >
                          Heard as
                        </span>{/if}
                      {#each entry.heard as tag}
                        <span
                          class="rounded-6 bg-surface-inset text-small text-content-secondary min-w-0 px-2 py-0.5 wrap-anywhere"
                        >
                          {tag}
                        </span>
                      {:else}
                        <span class="text-small text-content-muted">Capitalization only</span>
                      {/each}
                    </div>
                  </td>
                  <td class="text-content-muted @max-[32rem]:hidden">
                    <Icon name="arrow-right" size={16} class="mx-auto rtl:rotate-180" />
                  </td>
                  <th
                    scope="row"
                    class="text-reading text-content-primary py-3 text-start font-semibold wrap-anywhere @max-[32rem]:row-start-1 @max-[32rem]:py-0"
                  >
                    <span
                      class="text-small text-content-muted me-2 hidden font-normal @max-[32rem]:inline"
                    >
                      Preferred spelling
                    </span>{entry.write}
                  </th>
                  <td>
                    <div class="flex justify-end pe-2 @max-[32rem]:justify-start @max-[32rem]:pe-0">
                      <Button
                        variant="quiet"
                        size="sm"
                        aria-label="Edit {entry.write}"
                        title="Edit {entry.write}"
                        disabled={saving || drafting}
                        onclick={() => edit(i)}
                      >
                        <Icon name="pencil" size={16} /><span class="hidden @max-[32rem]:inline">
                          Edit
                        </span>
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label="Remove {entry.write}"
                        title="Remove {entry.write}"
                        disabled={saving || drafting}
                        onclick={() => save(entries!.filter((_, j) => j !== i))}
                      >
                        <Icon name="trash" size={16} /><span class="hidden @max-[32rem]:inline">
                          Remove
                        </span>
                      </Button>
                    </div>
                  </td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else if !error}
    <p class="text-small text-content-muted px-4 py-3" role="status">Loading vocabulary…</p>
  {/if}
  {#if error}
    <div class="card flex items-center justify-between gap-2 px-4 py-3">
      <p role="alert" class="text-small text-status-danger-label">{error}</p>
      {#if !entries}<Button size="sm" variant="secondary" onclick={load}>Retry</Button>{/if}
    </div>
  {/if}
</div>
