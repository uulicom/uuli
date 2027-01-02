<script lang="ts">
  import Page from '#lib/ui/Page.svelte';
  import SubscriptionCard from '#lib/usage/SubscriptionCard.svelte';
  import {
    asRestored,
    asUnread,
    FEES,
    sampleReport,
    withFee
  } from '#lib/usage/subscriptions-fixture.ts';
  import type { SavedFee, SubscriptionReport } from '#lib/usage/subscriptions.ts';

  /**
   * Subscription value on invented plans, for designing and checking the card without anyone's
   * fees. Adding, changing and removing work, and a reload starts over.
   *
   *   /dev/subscriptions                   a whole month, a running one, a year and an old one
   *   /dev/subscriptions?state=unpriced    with no estimate for any fee
   *   /dev/subscriptions?state=empty       no fees yet
   *   /dev/subscriptions?state=none        no AI plan connected
   *   /dev/subscriptions?state=failed      the fees could not be read
   *   /dev/subscriptions?state=refused     a save or a removal that does not go through
   *   /dev/subscriptions?state=stale       a change that is kept while the list is not read again
   *   /dev/subscriptions?state=restored    a fee from an export, for a login never connected here
   *   /dev/subscriptions?state=unread      past logins that could not be read
   */
  const state_ = new URLSearchParams(window.location.search).get('state');
  let fees = $state<SavedFee[]>(state_ === 'empty' ? [] : FEES);
  let stale = $state<'save' | 'remove'>();
  const report = $derived.by((): SubscriptionReport | undefined => {
    if (state_ === 'failed') return undefined;
    const made = sampleReport(fees, { priced: state_ !== 'unpriced' });
    if (state_ === 'restored') made.fees = [asRestored(made.fees[0])];
    if (state_ === 'unread') made.fees = made.fees.map(asUnread);
    return state_ === 'none' ? { ...made, accounts: [], fees: [] } : made;
  });
</script>

<Page title="Usage" width="wide" lede="Sample data. Every plan, fee and amount here is invented.">
  <SubscriptionCard
    {report}
    failed={state_ === 'failed'}
    {stale}
    onsave={async (fee) => {
      if (state_ === 'refused') return 'Uuli keeps up to 200 fees. Remove an old one first.';
      if (state_ === 'stale') stale = 'save';
      else fees = withFee(fees, fee);
    }}
    onremove={async (id) => {
      if (state_ === 'refused') return 'Uuli couldn’t remove this fee. Try again.';
      if (state_ === 'stale') stale = 'remove';
      else fees = fees.filter((f) => f.id !== id);
    }}
    onreload={() => window.location.reload()}
  />
</Page>
