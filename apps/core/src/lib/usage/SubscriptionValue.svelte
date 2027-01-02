<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '#lib/api.ts';
  import { changeFee, type FeeChange } from './fee-change.ts';
  import { latest } from './latest.ts';
  import SubscriptionCard from './SubscriptionCard.svelte';
  import type { SubscriptionReport } from './subscriptions.ts';

  /** The card with the fees kept on this computer. */
  const PATH = '/api/usage/subscriptions';
  let report = $state<SubscriptionReport>();
  let failed = $state(false);
  /** The last change was kept, but `report` is from before it. */
  let stale = $state<FeeChange['action']>();
  let editing = $state(false);
  let saving = false;
  const request = latest();
  const refresh = () =>
    request.run(
      (signal) => get<SubscriptionReport>(PATH, signal),
      (next) => {
        report = next;
        failed = false;
        stale = undefined;
      },
      () => (failed = true)
    );
  /** Undefined when the change was kept, or why it was not. */
  async function post(change: FeeChange) {
    // An older read must not land on top of what this change answers.
    request.stop();
    saving = true;
    const outcome = await changeFee(PATH, change);
    saving = false;
    if (outcome.kept && outcome.report) {
      report = outcome.report;
      failed = false;
      stale = undefined;
      return;
    }
    if (outcome.kept) stale = change.action;
    // The list may be older than what the answer is about, such as a fee these days clash with.
    void refresh();
    return outcome.kept ? undefined : outcome.problem;
  }
  /** Reads again, such as after new prices. Never while a fee is being typed or saved. */
  export function check() {
    if (!document.hidden && !editing && !saving) void refresh();
  }
  onMount(() => {
    void refresh();
    const poll = setInterval(check, 60_000);
    window.addEventListener('focus', check);
    return () => {
      request.stop();
      clearInterval(poll);
      window.removeEventListener('focus', check);
    };
  });
</script>

<SubscriptionCard
  {report}
  {failed}
  {stale}
  bind:editing
  onsave={(fee) => post({ action: 'save', fee })}
  onremove={(id) => post({ action: 'remove', id })}
  onreload={() => void refresh()}
/>
