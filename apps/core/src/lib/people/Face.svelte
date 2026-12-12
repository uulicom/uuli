<script lang="ts">
  import { initial } from './words.ts';

  /**
   * One person's face in a circle. It fills the box it is given. When there is
   * no picture, or the picture fails, the person's initial stands in.
   */
  let { src, name }: { src: string | null; name: string } = $props();

  let failed = $state<string | null>(null);
</script>

<span class="pf">
  {#if src && failed !== src}
    <img {src} alt="" draggable="false" onerror={() => (failed = src)} />
  {:else}
    <span class="initial" aria-hidden="true">{initial(name)}</span>
  {/if}
</span>

<style>
  .pf {
    display: grid;
    place-items: center;
    inline-size: 100%;
    block-size: 100%;
    overflow: hidden;
    border-radius: 999px;
    background: radial-gradient(
      circle at 50% 35%,
      var(--color-surface-card-hover),
      var(--color-surface-sunken)
    );
    container-type: inline-size;
  }
  img {
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
  }
  .initial {
    font-size: 42cqi;
    font-weight: 700;
    line-height: 1;
    color: var(--color-content-secondary);
  }
</style>
