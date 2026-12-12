<script lang="ts">
  import { READ_FAILED, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Change your calendar when you ask": a chat may add, move, rename and remove events of the
   * user's own, at once with Undo when they asked for it, otherwise on their Yes. On until they turn it off.
   * Below it, what macOS lets Uuli do, the button that asks macOS once, and who sees each
   * calendar, as the person says it. No event is held: the user's AI is told who sees each
   * calendar and leaves out what a rule keeps from those people
   * (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
   * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
   * docs/decisions/2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md
   */
  type Access = 'full' | 'write-only' | 'not-asked' | 'denied' | 'restricted' | 'none';
  let checked = $state(true);
  let calendar = $state(false);
  let reads = $state(false);
  let access = $state<Access>('none');
  let why = $state('');
  let failed = $state(false);
  let asking = $state(false);
  /** Each calendar and who sees it: null when never said, empty for only the person. */
  let calendars = $state<{ title: string; seen: string[] | null }[]>([]);

  async function load() {
    try {
      const r = await fetch('/api/calendar');
      if (!r.ok) throw new Error(`calendar: ${r.status}`);
      const j = (await r.json()) as {
        on: boolean;
        calendar: boolean;
        reads: boolean;
        access: Access;
        why?: string;
        calendars?: { title: string; seen: string[] | null }[];
      };
      checked = j.on;
      calendar = j.calendar;
      reads = j.reads;
      access = j.access;
      why = j.why ?? '';
      calendars = j.calendars ?? [];
      failed = false;
    } catch {
      failed = true;
    }
  }

  $effect(() => {
    void load();
  });

  async function changed(on: boolean) {
    if (!(await runSave(() => send('/api/calendar', 'POST', { on }), toast))) checked = !on;
  }

  async function ask() {
    asking = true;
    const r = await runSave(
      () => send<{ ok: boolean; why?: string }>('/api/calendar', 'POST', { ask: true }),
      toast
    );
    if (r && !r.value.ok && r.value.why) toast(r.value.why);
    await load();
    asking = false;
  }

  const GROUPS: { id: string; label: string }[] = [
    { id: 'family', label: 'Family' },
    { id: 'work', label: 'Work' },
    { id: 'clients', label: 'Clients' },
    { id: 'friends', label: 'Friends' }
  ];

  /**
   * Who sees one calendar: "Only me" clears the groups; a group adds or takes itself away; with no
   * group left, Uuli does not know again and asks when it matters.
   */
  async function seeBy(title: string, seen: string[] | null, pick: string) {
    let groups: string[] | null;
    if (pick === 'me') groups = seen?.length === 0 ? null : [];
    else {
      const had = seen ?? [];
      const next = had.includes(pick) ? had.filter((g) => g !== pick) : [...had, pick];
      groups = next.length ? next : null;
    }
    const r = await runSave(
      () => send('/api/calendar', 'POST', { seen: { calendar: title, groups } }),
      toast
    );
    if (r) await load();
  }

  /** What macOS lets Uuli do, in one line. */
  const ACCESS: Record<Access, string> = {
    full: 'macOS lets Uuli change your calendar.',
    'write-only':
      'macOS lets Uuli only add events. For moves and renames: System Settings, Privacy & Security, Calendars, Full Access for Uuli.',
    'not-asked': 'macOS has not been asked yet. It asks the first time you want a change.',
    denied:
      'macOS keeps Uuli out of your calendar. To let it in: System Settings, Privacy & Security, Calendars, then turn on Uuli.',
    restricted: 'This Mac does not allow apps to change the calendar.',
    none: ''
  };
</script>

<div class="flex flex-col gap-2 px-4 py-3">
  <div class="flex items-center gap-4">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Change your calendar when you ask</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if failed}
          {READ_FAILED}
        {:else}
          A chat can add, move, rename or remove an event of yours when you ask in your own words.
          It happens at once and shows under your message with Undo. A change you did not ask for
          waits for your Yes. Uuli never changes an event someone else organised and never opens
          Calendar. Your calendar stays on this Mac.{calendar && reads
            ? ''
            : ' Needs your calendar and "Let Uuli open files when you ask" on.'}
        {/if}
      </div>
      {#if !failed && (why || ACCESS[access])}
        <div class="text-content-secondary text-small mt-1 max-w-[34rem]">
          {why || ACCESS[access]}
        </div>
      {/if}
    </div>
    <Toggle
      bind:checked
      disabled={failed}
      label="Change your calendar when you ask"
      onchange={changed}
    />
  </div>
  {#if !failed && calendars.length}
    <div class="flex flex-col gap-1.5">
      <div class="text-small text-content-secondary max-w-[34rem]">
        Who sees each calendar. Your AI is told this, and leaves out of an event what a rule of
        yours keeps from those people.
      </div>
      {#each calendars as c (c.title)}
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-small text-content-primary me-1 min-w-24">{c.title}</span>
          <Chip pressed={c.seen?.length === 0} onclick={() => void seeBy(c.title, c.seen, 'me')}>
            Only me
          </Chip>
          {#each GROUPS as g (g.id)}
            <Chip
              pressed={!!c.seen?.includes(g.id)}
              onclick={() => void seeBy(c.title, c.seen, g.id)}
            >
              {g.label}
            </Chip>
          {/each}
          {#if c.seen === null}
            <span class="text-small text-content-muted">Not said yet</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
  {#if !failed && !why && access === 'not-asked' && checked}
    <div>
      <Button size="sm" variant="secondary" disabled={asking} onclick={() => void ask()}>
        {asking ? 'Waiting for macOS' : 'Let Uuli into Calendar'}
      </Button>
    </div>
  {/if}
</div>
