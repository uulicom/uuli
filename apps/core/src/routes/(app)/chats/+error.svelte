<script lang="ts">
  import { page } from '$app/state';
  import Button from '#lib/ui/Button.svelte';
</script>

<div
  role="alert"
  class="grid h-full place-content-center justify-items-center gap-3 p-5 text-center text-small text-content-secondary"
>
  <h1 class="text-title font-semibold text-content-primary">
    {page.status === 404 ? 'Chat not found' : 'This chat couldn’t load'}
  </h1>
  <p>Choose another chat in the sidebar or try again.</p>
  <Button variant="secondary" onclick={() => location.reload()}>Reload</Button>
</div>
