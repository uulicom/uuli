<script lang="ts">
  import { onMount } from 'svelte';
  import {
    choices,
    defaults,
    discoverApps,
    launchers,
    launcherOptions,
    loadDefaults,
    setDefault
  } from '../chats/worktree-apps.svelte.ts';
  import Dropdown from '../ui/Dropdown.svelte';
  import Icon from '../ui/Icon.svelte';
  onMount(() => {
    loadDefaults();
    discoverApps();
  });
</script>

<section id="developer-tools" tabindex="-1" class="grid gap-3">
  <h2 class="text-heading font-semibold">Developer tools</h2>
  <div class="card p-4">
    <h3 class="font-semibold">Default apps</h3>
    <p class="text-small text-content-secondary mt-1">
      Choose which apps open your isolated worktree. Other chats use Uuli’s built-in terminal.
    </p>
    <div class="flex flex-wrap gap-4 border-t border-border-subtle mt-4 pt-4">
      {#each launchers as kind}
        {const label = $derived(kind === 'terminal' ? 'Terminal' : 'Code editor')}
        {const list = $derived(launcherOptions(kind))}
        {const saved = $derived(defaults[kind] || (choices.apps ? 'None found' : 'Checking…'))}
        {const options = $derived(list.map((value) => ({ value, label: value })))}
        <div class="flex flex-1 basis-60 items-center gap-2">
          <Icon name={kind === 'terminal' ? 'terminal' : 'code'} class="text-content-secondary" />
          <span class="me-auto text-small font-medium">{label}</span>
          <Dropdown
            label={'Default ' + label.toLowerCase()}
            class="w-40"
            value={saved}
            options={list.includes(saved)
              ? options
              : [
                  {
                    value: saved,
                    label:
                      choices.apps && defaults[kind] && saved !== 'Finder'
                        ? saved + ' (missing)'
                        : saved,
                    disabled: true
                  },
                  ...options
                ]}
            disabled={!list.length}
            onchange={(value) => setDefault(kind, value)}
          />
        </div>
      {/each}
    </div>
    {#if choices.failed}
      <p class="mt-3 text-small" role="status">
        Couldn’t check installed apps. <button class="text-accent-label" onclick={discoverApps}>
          Try again
        </button>
      </p>
    {:else if choices.apps && !choices.apps.editor.length}
      <p class="mt-3 text-small" role="status">No supported code editors found.</p>
    {/if}
  </div>
</section>
