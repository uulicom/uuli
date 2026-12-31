<script lang="ts">
  import { streamingMarkdown } from '#lib/ui/markdown.ts';

  let { text, complete }: { text: string; complete: boolean } = $props();
  const render = streamingMarkdown();
  const blocks = $derived(render(text, complete));
</script>

<div class="markdown" aria-hidden="true">
  {#each blocks as block}
    {#if 'html' in block}
      {@html block.html}
    {:else}
      <div class="markdown-table">
        <table>
          <thead><tr>{@html block.header}</tr></thead>
          <tbody>
            {#each block.rows as row}
              <tr>{@html row}</tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/each}
</div>
