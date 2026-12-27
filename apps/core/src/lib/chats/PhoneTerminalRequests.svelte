<script lang="ts">
  import { phoneTerminals, terminalPermission } from './terminal-starts.svelte.ts';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';

  let review = $state('');
  let busy = $state(false);
  let problem = $state('');
  async function decide(e: MouseEvent, id: string, allow: boolean) {
    if (!e.isTrusted || busy || id !== review || !phoneTerminals.requests.some((r) => r.id === id))
      return;
    busy = true;
    problem = '';
    try {
      await terminalPermission(id, allow);
      review = '';
    } catch {
      problem = 'This request may have expired. Try again from the phone.';
    } finally {
      busy = false;
    }
  }
</script>

{#each phoneTerminals.requests.slice(0, 1) as phone (phone.id)}
  <section
    aria-label="Phone terminal request"
    class="grid gap-3 rounded-16 border border-border-control bg-surface-card p-4 text-body text-content-primary shadow-3"
  >
    <div class="flex items-center gap-3">
      <span class="shrink-0 rounded-10 bg-accent-surface p-2 text-accent-label">
        <Icon name="terminal" size={18} />
      </span>
      <div class="min-w-0 flex-1">
        <h2 class="font-semibold">Allow terminal access?</h2>
        <bdi class="text-small break-words text-content-secondary">{phone.label}</bdi>
      </div>
      {#if review !== phone.id}
        <Button
          size="sm"
          variant="secondary"
          onclick={(e) => {
            if (e.isTrusted) {
              review = phone.id;
              problem = '';
            }
          }}
        >
          Review
        </Button>
      {/if}
    </div>
    {#if review === phone.id}
      <p>
        This phone could start a terminal in any accessible Git project chat, even while you’re
        away. Commands run with your account’s full permissions and can change files outside the
        project.
      </p>
      <p class="text-small text-content-secondary">
        Each start requires a biometric check or passcode on the phone. Revoke access anytime in
        this computer’s phone pairing window. Only allow a request you just made.
      </p>
      {#if problem}<p role="alert" class="text-small text-status-danger-label">{problem}</p>{/if}
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onclick={(e) => decide(e, phone.id, false)}>
          Deny
        </Button>
        <Button disabled={busy} onclick={(e) => decide(e, phone.id, true)}>
          Allow terminal starts
        </Button>
      </div>
    {/if}
  </section>
{/each}

{#each phoneTerminals.running as session (session.id)}
  <div
    role="group"
    aria-label="Active phone terminal"
    class="flex items-center gap-3 rounded-12 border border-border-control bg-surface-card p-3 text-small text-content-primary shadow-3"
  >
    <span class="text-accent-label"><Icon name="terminal" size={18} /></span>
    <div class="min-w-0 flex-1">
      <p class="font-semibold">Phone terminal active</p>
      <bdi class="block truncate text-content-secondary">{session.label}</bdi>
    </div>
    <Button
      variant="secondary"
      size="sm"
      onclick={(e) => {
        if (e.isTrusted) session.stop();
      }}
    >
      Stop
    </Button>
  </div>
{/each}
