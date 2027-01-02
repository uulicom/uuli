<script lang="ts">
  import { tick } from 'svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import { starterFaces } from '#lib/chats/starter-faces.ts';
  import Tick from '#lib/ui/Tick.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Drawer from '#lib/ui/Drawer.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { land } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { learning, saveProgress, showLearning } from './learning.svelte.ts';
  import { lessons, packingPrompt, perspectives, toggleLesson, type LessonId } from './lessons.ts';

  let { suggest }: { suggest?: (text: string) => void } = $props();
  const agents = starterFaces();
  let selected = $state(-1);
  const lesson = $derived(lessons[selected]);
  let speaker = $state(0);
  let first = $state(false);
  let second = $state(false);
  let drawer = $state<Drawer>();
  let heading = $state<HTMLHeadingElement>();
  const items = ['Tent', 'Flashlight', 'Sleeping bag'];
  let packed = $state([false, true, true]);
  const left = $derived(packed.filter((value) => !value).length);
  const progress = $derived(learning.progress);
  const count = $derived(progress.completed.length);
  function hide() {
    showLearning(false);
    toast('Learn Uuli hidden. Turn it back on in Settings → Overview.', () => showLearning(true));
  }
  async function mark(id: LessonId) {
    const before = progress;
    if (!before.visible) return;
    const next = toggleLesson(before, id);
    if (!next.visible) {
      await drawer?.close();
      if (progress !== before) return;
      toast('All lessons complete. Bring Learn Uuli back in Settings → Overview.', () => {
        if (!learning.progress.visible) saveProgress(before);
      });
    }
    saveProgress(next);
  }
  async function show(i: number) {
    const moving = !!lesson;
    selected = i;
    speaker = 0;
    first = second = false;
    packed = [false, true, true];
    if (moving) {
      await tick();
      drawer?.resetScroll();
      heading?.focus({ preventScroll: true });
    }
  }
  async function tryIt() {
    if (!suggest || !lesson) return;
    const prompt = lesson.id === 'prompt' ? packingPrompt(first, second) : lesson.prompt;
    await drawer?.close();
    await tick();
    suggest?.(prompt);
  }
</script>

<section
  aria-label="Learn Uuli"
  class="@container min-w-0 rounded-16 border border-accent-line bg-linear-to-br from-accent-surface to-surface-card p-3"
>
  <div class="flex items-center gap-1">
    <h2 class="min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={!progress.collapsed}
        class="row pressable flex w-full items-center gap-2 px-2 py-1.5 text-start font-display text-heading font-semibold"
        onclick={() => saveProgress({ ...progress, collapsed: !progress.collapsed })}
      >
        Learn Uuli
        <span class="text-caption font-sans font-normal text-content-secondary tabular-nums">
          {#if count}{count} of {lessons.length} done{:else}{lessons.length} lessons{/if}
        </span>
        <Icon
          name={progress.collapsed ? 'chevron-right' : 'chevron-down'}
          size={16}
          class="ms-auto text-content-secondary"
        />
      </button>
    </h2>
    <button
      type="button"
      aria-label="Hide Learn Uuli"
      title="Hide Learn Uuli"
      class="pressable row grid size-8 shrink-0 place-items-center text-content-secondary hover:text-content-primary"
      onclick={hide}
    >
      <Icon name="x" size={17} />
    </button>
  </div>
  {#if !progress.collapsed}
    <div class="mt-1">
      {#each lessons as item, i (item.id)}
        {const checked = $derived(progress.completed.includes(item.id))}
        <div class="row flex items-center ps-2">
          <Tick
            label={'Mark “' + item.name + '” complete'}
            {checked}
            onpick={() => mark(item.id)}
          />
          <button
            type="button"
            class={[
              'pressable group flex min-w-0 flex-1 items-center gap-2.5 rounded-8 px-2 py-2.5 text-start text-body font-medium',
              { 'text-content-secondary': checked }
            ]}
            onclick={() => show(i)}
          >
            {item.name}
            {#if item.id === 'agents'}
              <span class="hidden @[14.5rem]:flex -space-x-1.5" aria-hidden="true">
                {#each agents as face}
                  <span
                    class="grid @[14.5rem]:@max-[16.5rem]:last:hidden rounded-full ring-2 ring-surface-card motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5"
                  >
                    <AgentFace agent={face} size={23} />
                  </span>
                {/each}
              </span>
            {/if}
            <Icon
              name="chevron-right"
              size={15}
              class="ms-auto shrink-0 text-content-muted motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
            />
          </button>
        </div>
      {/each}
    </div>
  {/if}
</section>

{#if lesson}
  <Drawer
    bind:this={drawer}
    title={lesson.name}
    eyebrow={'Learn Uuli · ' + (selected + 1) + ' of ' + lessons.length}
    onclose={() => (selected = -1)}
  >
    {#key selected}
      <div class="grid gap-5" in:land={{ duration: 170 }}>
        <div>
          <h3 tabindex="-1" bind:this={heading} class="text-title font-semibold outline-none">
            {lesson.title}
          </h3>
          <p class="mt-2 text-reading text-content-secondary">{lesson.body}</p>
        </div>
        <div class="card grid gap-4 p-4 text-body">
          <span class="flex items-center gap-2 text-caption font-semibold text-accent-label">
            <Icon name={lesson.icon} size={16} /> Practice · Nothing is sent
          </span>
          {#if lesson.id === 'agents'}
            <div class="grid grid-cols-4" role="group" aria-label="Choose a teammate">
              {#each agents as face, i}
                <button
                  type="button"
                  aria-pressed={speaker === i}
                  class="pressable group mx-0.5 flex min-w-0 flex-col items-center rounded-12 py-2.5 transition-colors duration-(--motion-fast) hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
                  onclick={() => (speaker = i)}
                >
                  <span
                    class="grid motion-safe:transition-transform duration-(--motion-base) ease-spring motion-safe:group-aria-pressed:-translate-y-0.5"
                  >
                    <AgentFace agent={face} size={52} />
                  </span>
                  <span class="mt-2 font-semibold">{face.name}</span>
                  <span class="mt-0.5 text-small text-content-secondary text-balance">
                    {perspectives[face.id].role}
                  </span>
                </button>
              {/each}
            </div>
            <div
              class="relative grid items-center rounded-12 bg-surface-inset px-4 py-3 text-reading text-pretty"
              role="status"
              aria-atomic="true"
            >
              <span
                aria-hidden="true"
                class="absolute -inset-bs-1.5 -ms-1.5 size-3 rotate-45 bg-surface-inset motion-safe:transition-[inset-inline-start] duration-(--motion-base) ease-out-soft"
                style:inset-inline-start={((speaker + 0.5) / agents.length) * 100 + '%'}
              ></span>
              <!-- Reserve the tallest reply so switching speakers never moves the actions below. -->
              {#each agents as face, i}
                {const quote = $derived('“' + perspectives[face.id].answer + '”')}
                {#if speaker === i}
                  <blockquote class="col-start-1 row-start-1" in:land={{ duration: 150 }}>
                    <span class="sr-only">{face.name} says </span>{quote}
                  </blockquote>
                {:else}
                  <span class="invisible col-start-1 row-start-1" aria-hidden="true">{quote}</span>
                {/if}
              {/each}
            </div>
          {:else if lesson.id === 'prompt' || lesson.id === 'context'}
            {const asking = $derived(lesson.id === 'prompt')}
            {#if !asking}<p class="font-semibold">What should I bring to the cabin?</p>{/if}
            <div class="flex flex-wrap gap-2">
              <Chip pressed={first} onclick={() => (first = !first)}>
                <Icon name={first ? 'check' : 'plus'} size={14} />{asking
                  ? 'Who it’s for'
                  : 'Rain forecast'}
              </Chip>
              <Chip pressed={second} onclick={() => (second = !second)}>
                <Icon name={second ? 'check' : 'plus'} size={14} />{asking
                  ? 'Format'
                  : 'No bedding'}
              </Chip>
            </div>
            <p class="rounded-12 bg-surface-inset p-3" role="status">
              {#if asking}
                {packingPrompt(first, second)}
              {:else if first && second}
                Bring rain jackets and waterproof bags to keep your sleeping bags and pillows dry.
              {:else if first}
                Pack a rain jacket and boots for muddy trails.
              {:else if second}
                Pack a sleeping bag and pillow for each person.
              {:else}
                Do you know what the cabin provides or what the weather will be like?
              {/if}
            </p>
          {:else if lesson.id === 'revise'}
            <p class="font-medium">
              “Keep the same items. Add a checkbox to each one and count what’s left.”
            </p>
            <div class="flex flex-wrap gap-2">
              <Chip pressed={!first} onclick={() => (first = false)}>First draft</Chip>
              <Chip pressed={first} onclick={() => (first = true)}>After feedback</Chip>
            </div>
            {#if first}
              <ul class="grid gap-2.5">
                {#each items as item, i}
                  <li class="flex items-center gap-2.5">
                    <Tick
                      label={item}
                      checked={packed[i]}
                      onpick={() => {
                        packed[i] = !packed[i];
                      }}
                    />
                    <span class={{ 'line-through': packed[i], 'text-content-muted': packed[i] }}>
                      {item}
                    </span>
                  </li>
                {/each}
              </ul>
              <p class="font-semibold text-accent-label" role="status">
                {left ? (left === 1 ? '1 item left' : left + ' items left') : 'All packed'}
              </p>
            {:else}
              <p>{items.join(', ')}</p>
            {/if}
          {:else}
            <div class="flex flex-wrap items-center gap-2">
              <Chip pressed={!first} onclick={() => (first = false)}>Build</Chip><Icon
                name="arrow-right"
                size={16}
              />
              <Chip pressed={first} onclick={() => (first = true)}>Review</Chip>
            </div>
            <p role="status">
              {first
                ? 'The reviewer tries the working list, checks whether the count stays accurate and reports any problems.'
                : 'The builder takes your brief and makes a checklist in a separate working copy for the reviewer to try.'}
            </p>
          {/if}
        </div>
        <p class="flex items-start gap-2.5 text-body text-content-secondary">
          <Icon name="sparkle" size={18} class="mt-0.5 shrink-0 text-accent-label" />{lesson.tip}
        </p>
        {#if suggest}
          <div class="border-t border-border-subtle pt-4">
            <Button variant="secondary" onclick={tryIt}>
              Use example on Home <Icon name="arrow-right" size={16} />
            </Button>
            <p class="mt-2 text-small text-content-muted">
              You can edit the question before sending.
            </p>
          </div>
        {/if}
      </div>
    {/key}
    {#snippet footer()}
      {const current = $derived(lesson.id)}
      {const checked = $derived(progress.completed.includes(current))}
      <div class="flex flex-wrap items-center justify-between gap-2">
        {#key current}
          <label class="flex cursor-pointer items-center gap-2 py-1.5 text-body font-medium">
            <Tick label="Mark complete" {checked} onpick={() => mark(current)} />
            {checked ? 'Completed' : 'Mark complete'}
          </label>
        {/key}
        <div class="ms-auto flex items-center gap-2">
          <Button variant="quiet" disabled={!selected} onclick={() => show(selected - 1)}>
            Previous
          </Button>
          {#if selected + 1 === lessons.length}
            <Button onclick={() => drawer?.close()}>Close</Button>
          {:else}
            <Button onclick={() => show(selected + 1)}>
              Next lesson <Icon name="arrow-right" size={15} />
            </Button>
          {/if}
        </div>
      </div>
    {/snippet}
  </Drawer>
{/if}
