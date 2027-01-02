<script lang="ts">
  import type { Reveal, ScriptBeat } from '@uuli/contract';
  import { onMount, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import type { RevealPeople } from '#lib/people/types.ts';
  import { peopleLine } from '#lib/people/words.ts';
  import Logo from '#lib/brand/Logo.svelte';
  import { beatGroups, chapterGroups, readChapters, stageScript } from './chapters.ts';
  import { RESOLVE_MS, createField, type Field } from './field.ts';
  import './reveal.css';
  import RevealAnswer from './RevealAnswer.svelte';
  import RevealCaption from './RevealCaption.svelte';
  import RevealChapter from './RevealChapter.svelte';
  import RevealExplore from './RevealExplore.svelte';
  import RevealGate from './RevealGate.svelte';
  import RevealGathering from './RevealGathering.svelte';
  import RevealMirror from './RevealMirror.svelte';
  import RevealProgress from './RevealProgress.svelte';
  import RevealReceipts from './RevealReceipts.svelte';
  import SourceGlyph from './SourceGlyph.svelte';
  import { readHeroes } from './sources.ts';
  import { paceMs, splitWords, wordStarts, type RevealClip, type RevealVoice } from './voice.ts';

  /**
   * The reveal: Uuli tells the person who they are, beat by beat, and shows its
   * proof as it goes. This component is the conductor. It owns the clock, the
   * voice and the one animation loop; the pieces beside it only draw what the
   * current beat and cue tell them to.
   *
   * How time works. Each beat has its own clock, in milliseconds, that stops
   * when the reveal is paused. Three things hang off it: which word is being
   * said (`spoken`), which stage of the beat's choreography has been reached
   * (`cue`), and when the beat is over. Entrances are CSS animations started by
   * a cue, so the loop writes almost nothing per frame.
   *
   */
  let {
    reveal,
    voice = undefined,
    onfinish,
    onanswer = undefined,
    onhelp = undefined,
    people = undefined,
    onplayed = undefined,
    resumeBeat = '',
    onbeat,
    start = undefined
  }: {
    reveal: Reveal;
    /** Absent: the reveal is read, never spoken. */
    voice?: RevealVoice;
    onfinish: () => void;
    /** The person's answer to the question. Kept nowhere by this component. */
    onanswer?: (text: string) => void;
    onhelp?: () => void;
    /** The people the owner named in Photos. Absent or empty: the reveal has no people scene. */
    people?: RevealPeople;
    /** Once, when the reveal stops playing: it finished or the stage closed. */
    onplayed?: () => void;
    resumeBeat?: string;
    onbeat?: (id: string) => void;
    /**
     * Development: skip the gate and begin, silently, at this beat (0-based),
     * or inside a chapter (both 0-based).
     */
    start?: number | 'people' | { chapter: number; observation?: number };
  } = $props();

  type Phase = 'gate' | 'playing' | 'finished' | 'explore';
  type Scene =
    | 'mirror'
    | 'gate'
    | 'open'
    | 'chapter'
    | 'receipts'
    | 'people'
    | 'ask'
    | 'close'
    | 'finished'
    | 'explore';

  let phase = $state<Phase>('gate');
  // The host hears once that the reveal stopped playing, so the run's work held for it starts.
  let saidPlayed = false;
  const sayPlayed = () => {
    if (saidPlayed) return;
    saidPlayed = true;
    onplayed?.();
  };
  $effect(() => {
    if (phase === 'explore') untrack(sayPlayed);
  });
  onMount(() => () => sayPlayed());
  let index = $state(0);
  let paused = $state(false);
  /** How far the current beat's choreography has come. What each number means is the beat's own. */
  let cue = $state(0);
  let spoken = $state(0);
  /** The person is typing an answer: the beat waits for them. */
  let waiting = $state(false);
  let answered = $state<string | undefined>(undefined);
  /** Exploring: which chapter is open and which of its observations is on the stage. */
  let at = $state({ chapter: 0, observation: 0 });

  let slot: HTMLElement | undefined = $state();
  let canvas: HTMLCanvasElement | undefined = $state();
  let fill: HTMLElement | undefined = $state();
  let field = $state<Field | undefined>(undefined);

  const gathered = $derived(people?.people.length ? people : undefined);
  /** The reveal's beats, with the people scene in its place when there are people. */
  const script = $derived(
    stageScript(reveal, gathered ? peopleLine(gathered.people.length) : undefined)
  );
  const beat = $derived(script[Math.min(index, script.length - 1)]);
  const words = $derived(beat ? splitWords(beat.text) : []);
  const observation = $derived(
    beat?.observationId ? reveal.observations.find((o) => o.id === beat.observationId) : undefined
  );
  const proving = $derived(
    !!observation && (beat?.kind === 'observation' || beat?.kind === 'contrast')
  );
  const chapters = $derived(readChapters(reveal));
  /** The chapter a title-card beat opens. A card naming no known chapter is said as a plain line. */
  const card = $derived(
    beat?.kind === 'chapter' ? chapters.find((c) => c.id === beat.chapterId) : undefined
  );
  const mirror = $derived(
    card?.id === 'mirror'
      ? card
      : proving && observation?.chapterId === 'mirror'
        ? chapters.find((c) => c.id === 'mirror')
        : undefined
  );
  const runs = $derived(beatGroups(script, chapters));
  const run = $derived(runs.findIndex((g) => index >= g.start && index < g.start + g.count));
  const shelves = $derived(chapterGroups(chapters));
  /** Where the person is among everything found, counted across the chapters. */
  const spot = $derived((shelves[at.chapter]?.start ?? 0) + at.observation);

  /** The time a beat's choreography takes around its words, for the gate's estimate. */
  // Each beat lingers after it lands so it can be taken in.
  const room = (kind: string) => {
    if (!chapters.length) return 5000;
    if (kind === 'chapter') return 3600;
    if (kind === 'people') return 6000;
    return kind === 'observation' || kind === 'contrast' ? 3900 : 4300;
  };

  /** Roughly how long the whole reveal runs, in words, for the gate: an honest "about". */
  const about = $derived.by(() => {
    // Each beat is its words plus the room the choreography takes around them.
    const ms = script.reduce((sum, b) => sum + paceMs(b.text) + room(b.kind), 0);
    const halves = Math.max(1, Math.round(ms / 30000));
    if (import.meta.env?.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV) {
      const count = reveal.script.reduce((n, b) => n + splitWords(b.text).length, 0);
      const n = reveal.observations.length;
      return `${count} words · ${n} ${n === 1 ? 'observation' : 'observations'} · about ${Math.max(1, Math.round(ms / 60000))} min`;
    }
    if (halves === 1) return 'About half a minute';
    if (halves === 2) return 'About a minute';
    if (halves === 3) return 'About a minute and a half';
    return `About ${Math.round(halves / 2)} minutes`;
  });

  const scene: Scene = $derived.by(() => {
    if (phase !== 'playing') return phase;
    if (mirror) return 'mirror';
    if (proving) return 'receipts';
    if (card) return 'chapter';
    if (beat?.kind === 'people') return 'people';
    if (beat?.kind === 'question' || beat?.kind === 'help') return 'ask';
    if (beat?.kind === 'close') return 'close';
    return 'open';
  });

  /**
   * Where the mark sits in each scene. It leads when it has the stage to itself
   * and steps up out of the way, small, when the receipts need the room.
   */
  const POSITIONS: Record<
    Exclude<Scene, 'finished'>,
    { top: string; size: string; start?: string }
  > = {
    gate: { top: '13vh', size: 'min(36vh, 19rem)' },
    open: { top: '12vh', size: 'min(34vh, 18rem)' },
    mirror: { top: '5vh', size: 'min(9vh, 5rem)' },
    chapter: { top: '8vh', size: 'min(15vh, 7.5rem)' },
    receipts: { top: '2.75rem', size: '5.5rem' },
    // The middle of the gathering (see `RevealGathering`).
    people: { top: 'calc(50% - 2.5rem)', size: '7.5rem' },
    ask: { top: '10vh', size: 'min(16vh, 8rem)' },
    close: { top: '8vh', size: 'min(28vh, 15rem)' },
    explore: { top: '3rem', size: '5rem', start: 'clamp(2rem, 4vw, 4rem)' }
  };
  const place = (s: Scene) => {
    if (s === 'finished') return '';
    const o = POSITIONS[s];
    const startAt = o.start ?? `calc(50% - ${o.size} / 2)`;
    return `--mark-top:${o.top};--mark-size:${o.size};--mark-start:${startAt}`;
  };

  // ---- The clock. Plain variables: the loop reads and writes them every frame. ----
  let sound = false;
  let audioStatus = $state<'preparing' | 'failed' | null>(null);
  let beatT = 0;
  let speechAt = 0;
  let speechMs = 0;
  let starts: number[] = [];
  let cueAt: number[] = [];
  let endAt = 0;
  let ready = false;
  let clip: RevealClip | null = null;
  let speaking = false;
  let speechDone = false;
  let restartOnResume = false;
  /** Bumped whenever the beat changes, so a late clip or a late promise knows it is stale. */
  let token = 0;
  let raf = 0;
  let last = 0;
  const prepared = new Map<string, Promise<RevealClip | null>>();

  const reduced =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function prepare(i: number): Promise<RevealClip | null> {
    const b = script[i];
    if (!b || !sound || !voice) return Promise.resolve(null);
    let p = prepared.get(b.id);
    if (!p) {
      // A voice that fails is a voice that is absent: the beat is paced from its words instead.
      // The stage's own beat is said like any other line: a voice only reads its words.
      const line: ScriptBeat = b.kind === 'people' ? { ...b, kind: 'open' } : (b as ScriptBeat);
      p = voice.prepare(line).catch(() => null);
      prepared.set(b.id, p);
    }
    return p;
  }

  /** When each cue of a beat fires, and when the beat may end, in milliseconds on the beat's clock. */
  function plan(i: number) {
    const b = script[i];
    const obs = b.observationId
      ? reveal.observations.find((o) => o.id === b.observationId)
      : undefined;
    const said = speechAt + speechMs;
    if (mirror) {
      // Let the title settle before Uuli speaks. Leave space after the last word.
      cueAt = card ? [500] : [150, Math.max(1200, said - 1000)];
      endAt = said + (card ? 1900 : 3100);
    } else if (obs && (b.kind === 'observation' || b.kind === 'contrast')) {
      const heroes = readHeroes(obs.highlights).length;
      const cards = Math.min(3, obs.evidence.length);
      // Anticipation: the words begin, a beat of nothing, then the number.
      const number = 1100;
      const receipts = heroes ? number + RESOLVE_MS + 450 + (heroes - 1) * 320 : number;
      const thread = receipts + cards * 380 + 450;
      const seal = thread + 560;
      cueAt = [number, receipts, thread, seal];
      // The sources are names now, not sentences, so the seal needs a look, not a read.
      endAt = Math.max(said + 2600, seal + (chapters.length ? 3000 : 3400));
    } else if (b.kind === 'chapter' && chapters.some((c) => c.id === b.chapterId)) {
      // The mark has all but arrived; its dots write the title, then the measure, then the count.
      const title = 650;
      const measure = title + RESOLVE_MS + 150;
      cueAt = [title, measure, measure + 350];
      // A turn of the page, held long enough to read the title, the line and the measure.
      endAt = Math.max(said + 1800, measure + 3200);
    } else if (b.kind === 'people') {
      // The faces leave the mark one after another, then the lines draw in behind them.
      const n = gathered?.people.length ?? 0;
      const gather = 500;
      const arrived = gather + 260 + Math.min(n * 130, 1700) + 1150;
      cueAt = [gather, arrived];
      // Held long enough to find each face and see who stands with whom.
      endAt = Math.max(said + 2400, arrived + 4300);
    } else if (b.kind === 'question') {
      cueAt = [Math.max(600, said - 500)];
      // Long enough to answer without hurrying; an answer or a keypress ends it sooner. Choices
      // to read take longer than a yes.
      endAt = said + (b.choices?.length ? 15000 : 6500);
    } else if (b.kind === 'help') {
      cueAt = [1500, Math.max(1900, said - 400)];
      endAt = said + 5400;
    } else {
      cueAt = [250];
      endAt = said + 2200;
    }
  }

  function stopClip() {
    const c = clip;
    clip = null;
    speaking = false;
    c?.stop();
  }

  function startBeat(i: number) {
    const mine = ++token;
    stopClip();
    field?.release();
    index = i;
    cue = 0;
    spoken = 0;
    waiting = false;
    beatT = 0;
    ready = false;
    speechDone = false;
    restartOnResume = false;
    const b = script[i];
    onbeat?.(b.id);
    speechAt = mirror && card ? 2100 : 550;
    starts = wordStarts(splitWords(b.text));
    audioStatus = sound ? 'preparing' : null;
    void prepare(i).then((c) => {
      if (mine !== token) return;
      audioStatus = sound && !c ? 'failed' : null;
      if (!c) prepared.delete(b.id);
      clip = c;
      speechMs = c?.durationMs ?? paceMs(b.text);
      plan(i);
      ready = true;
      // While this one plays, the next one is made.
      void prepare(i + 1);
    });
    kick();
  }

  function next() {
    if (index + 1 < script.length) startBeat(index + 1);
    else finish();
  }

  async function finish() {
    if (phase === 'finished') return;
    token++;
    stopClip();
    field?.release();
    phase = 'finished';
    paused = false;
    sayPlayed();
    if (!reduced && player) {
      await player
        .animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 180,
          easing: 'ease-out',
          fill: 'forwards'
        })
        .finished.catch(() => {});
      if (!player?.isConnected) return;
    }
    onfinish();
  }

  /** Open a chapter, or move to another place while exploring. */
  function explore(chapter: number, observation = 0) {
    const c = Math.max(0, Math.min(chapters.length - 1, chapter));
    const inside = chapters[c]?.observations.length ?? 0;
    if (!inside) return;
    token++;
    stopClip();
    field?.release();
    at = { chapter: c, observation: Math.max(0, Math.min(inside - 1, observation)) };
    phase = 'explore';
    paused = false;
    kick();
  }

  /** One observation on or back; the end of a chapter runs on into the next one. */
  function step(by: number) {
    const to = spot + by;
    const c = shelves.findIndex((g) => to >= g.start && to < g.start + g.count);
    if (c >= 0) explore(c, to - shelves[c].start);
  }

  function replay() {
    answered = undefined;
    paused = false;
    phase = 'playing';
    startBeat(0);
  }

  // Match by id because the people scene and the lines allowed by current rules can change.
  const savedIndex = $derived(script.findIndex((b) => b.id === resumeBeat));

  function choose(withSound: boolean) {
    if (!script.length) return finish();
    sound = withSound;
    if (sound) voice?.activate?.();
    phase = 'playing';
    startBeat(Math.max(0, savedIndex));
  }

  function retrySound() {
    voice?.activate?.();
    prepared.delete(script[index].id);
    paused = false;
    startBeat(index);
  }

  function pause() {
    if (phase !== 'playing' || paused) return;
    paused = true;
    if (clip && speaking) {
      if (clip.pause && clip.resume) clip.pause();
      else {
        // This clip cannot pause, so it stops, and the beat is said again from its start on resume.
        speaking = false;
        clip.stop();
        restartOnResume = true;
      }
    }
  }

  function resume() {
    if (!paused) return;
    paused = false;
    if (restartOnResume) startBeat(index);
    else if (clip && speaking) clip.resume?.();
    kick();
  }

  function answer(text: string) {
    answered = text;
    waiting = false;
    onanswer?.(text);
    // Heard: a moment to see it noted, then on.
    if (phase === 'playing' && beat?.kind === 'question') endAt = beatT + 1500;
  }

  function help() {
    // The host is about to show something, so the reveal holds its place until asked to go on.
    pause();
    onhelp?.();
  }

  function kick() {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    raf = 0;
    // A frame can be late (a hidden window); the clock never jumps more than a quarter second.
    const dt = Math.min(250, now - last);
    last = now;
    const running = phase === 'playing' && !paused;

    if (running && ready) {
      beatT += dt;
      while (cue < cueAt.length && beatT >= cueAt[cue]) {
        cue += 1;
      }

      if (!speaking && !speechDone && beatT >= speechAt) {
        speaking = true;
        const mine = token;
        const c = clip;
        if (c) {
          const over = () => {
            if (mine === token && c === clip && speaking) {
              speaking = false;
              speechDone = true;
            }
          };
          c.play().then(over, () => {
            if (mine === token && c === clip) audioStatus = 'failed';
            over();
          });
        }
      }
      const p = speechMs > 0 ? (beatT - speechAt) / speechMs : 1;
      if (speaking && !clip && p >= 1) {
        speaking = false;
        speechDone = true;
      }
      let n = 0;
      while (n < starts.length && starts[n] <= p) n++;
      if (p < 0) n = 0;
      spoken = n;

      // A clip that never reports its end is given two and a half seconds of grace, then left.
      const voiced = !clip || speechDone || beatT > speechAt + speechMs + 2500;
      if (beatT >= endAt && voiced && !waiting) next();
      if (fill) fill.style.scale = `${Math.min(1, beatT / endAt)} 1`;
    }

    const alive = paused ? false : (field?.frame(dt) ?? false);
    // The loop stops itself when there is nothing left to move: paused or finished.
    if (running || alive) raf = requestAnimationFrame(tick);
  }

  let player: HTMLDivElement;

  // Hold the current caption while the person copies it. Play resumes from here.
  function holdSelection() {
    if (phase !== 'playing' || paused) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && player.contains(selection.anchorNode)) pause();
  }

  function onkey(event: KeyboardEvent) {
    if (phase === 'gate' || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
    if (event.key === 'Escape') {
      if (phase === 'playing') {
        event.preventDefault();
        finish();
      } else if (phase === 'explore') {
        event.preventDefault();
        finish();
      }
      return;
    }
    if (phase === 'explore' && !typing) {
      // Exploring is at the person's own speed: the arrows step, and nothing plays.
      const by =
        event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? -1
            : 0;
      if (by) {
        event.preventDefault();
        step(by);
      }
      return;
    }
    if (typing || phase !== 'playing') return;
    if (event.key === ' ') {
      // On a focused button, Space already presses that button.
      if (target?.tagName === 'BUTTON' || target?.tagName === 'A') return;
      event.preventDefault();
      if (paused) resume();
      else pause();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      paused = false;
      next();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      paused = false;
      startBeat(Math.max(0, index - 1));
    }
  }

  onMount(() => {
    // An effect fired while the loop sleeps while exploring starts it again.
    if (canvas) field = createField(canvas, reduced, kick);
    if (start === 'people') {
      phase = 'playing';
      startBeat(
        Math.max(
          0,
          script.findIndex((b) => b.kind === 'people')
        )
      );
    } else if (typeof start === 'object') {
      if (chapters.length) explore(start.chapter, start.observation);
      else finish();
    } else if (typeof start === 'number') {
      phase = 'playing';
      startBeat(Math.max(0, Math.min(script.length - 1, start)));
    }
    return () => {
      token++;
      stopClip();
      voice?.close?.();
      cancelAnimationFrame(raf);
      field?.destroy();
    };
  });
</script>

<svelte:window onkeydown={onkey} />
<svelte:document onselectionchange={holdSelection} />

<div
  class="rv"
  bind:this={player}
  inert={phase === 'finished'}
  data-paused={paused}
  data-scene={scene}
>
  <canvas class="dots" bind:this={canvas} aria-hidden="true"></canvas>

  {#if phase !== 'finished'}
    <div class="stage-mark" bind:this={slot} style={place(scene)} aria-hidden="true">
      <Logo class="w-full" label="" />
    </div>
  {/if}

  {#if phase === 'gate'}
    <div class="layer" style={place('gate')} out:fade={{ duration: 350 }}>
      <RevealGate
        name={reveal.name}
        fellBack={reveal.fellBack}
        claudeFailure={reveal.claudeFailure}
        {about}
        continuing={savedIndex >= 0}
        hasVoice={!!voice}
        onchoose={choose}
        onshort={finish}
      />
    </div>
  {:else if phase === 'playing' && beat}
    {#key beat.id}
      <div
        class={[
          'view',
          {
            mirror: !!mirror,
            receipts: proving && !mirror,
            titled: !!card && !mirror,
            gathering: beat.kind === 'people'
          }
        ]}
        style={place(scene)}
        in:fade={{ duration: 450, delay: 300 }}
        out:fade={{ duration: 300 }}
      >
        {#if mirror}
          <RevealMirror chapter={mirror} {observation} {words} {spoken} {cue} />
        {:else}
          <RevealCaption
            {words}
            {spoken}
            name={beat.kind === 'open' ? reveal.name : undefined}
            size={proving || card || beat.kind === 'people' ? 'stage' : 'hero'}
          />

          {#if proving && observation}
            <RevealReceipts
              {observation}
              {cue}
              {field}
              mark={slot}
              playful={beat.kind === 'contrast'}
            />
          {:else if card}
            <RevealChapter chapter={card} {chapters} {cue} {field} mark={slot} />
          {:else if beat.kind === 'people' && gathered}
            <RevealGathering people={gathered} {cue} {paused} />
          {:else if beat.kind === 'question'}
            <div class={['extra rv-wait', { 'rv-a-rise': cue >= 1 }]}>
              <RevealAnswer
                {answered}
                choices={beat.choices}
                onanswer={answer}
                onfocus={() => (waiting = true)}
              />
              {#if answered === undefined && !waiting}
                <!-- Says, without a clock face, that Uuli will go on by itself if left alone. -->
                <span class={['patience', { 'rv-a-drain': cue >= 1 }]} aria-hidden="true"></span>
              {/if}
            </div>
          {:else if beat.kind === 'help' && reveal.help}
            <div class="extra">
              {#if reveal.help.evidence[0]}
                <p class={['found rv-wait', { 'rv-a-rise': cue >= 1 }]}>
                  <span class="mark"><SourceGlyph source={reveal.help.evidence[0].source} /></span>
                  {reveal.help.evidence[0].detail}
                </p>
              {/if}
              <button
                type="button"
                class={['show rv-wait', { 'rv-a-rise': cue >= 2 }]}
                tabindex={cue >= 2 ? 0 : -1}
                onclick={help}
              >
                Show me
              </button>
            </div>
          {/if}
        {/if}
      </div>
    {/key}
  {:else if phase === 'explore'}
    <div class="layer" style={place('explore')} in:fade={{ duration: 260 }}>
      <RevealExplore
        {chapters}
        chapter={at.chapter}
        observation={at.observation}
        {field}
        mark={slot}
        onpick={explore}
        onback={finish}
      />
    </div>
  {/if}

  {#if phase === 'explore'}
    <div class="controls" role="group" aria-label="Step through" in:fade={{ duration: 300 }}>
      <button
        type="button"
        class="icon"
        aria-label="Previous"
        title="Previous (Left arrow)"
        disabled={spot === 0}
        onclick={() => step(-1)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="m14.5 6-6 6 6 6"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <RevealProgress
        groups={shelves}
        index={spot}
        label="{spot + 1} of {reveal.observations.length}, in {chapters[at.chapter]?.title}"
      />
      <button
        type="button"
        class="icon"
        aria-label="Next"
        title="Next (Right arrow)"
        disabled={spot >= reveal.observations.length - 1}
        onclick={() => step(1)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="m9.5 6 6 6-6 6"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button type="button" class="skip" title="Go Home (Esc)" onclick={finish}> Go Home </button>
    </div>
  {/if}

  {#if phase === 'playing'}
    <div class="controls" role="group" aria-label="Playback" transition:fade={{ duration: 300 }}>
      <button
        type="button"
        class="icon"
        aria-label={paused ? 'Play' : 'Pause'}
        title={paused ? 'Play (Space)' : 'Pause (Space)'}
        onclick={() => (paused ? resume() : pause())}
      >
        {#if paused}
          <svg class="rv-swap" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5.5v13l11-6.5L8 5.5Z" fill="currentColor" />
          </svg>
        {:else}
          <svg class="rv-swap" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" />
            <rect x="13.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" />
          </svg>
        {/if}
      </button>

      <RevealProgress
        groups={runs}
        {index}
        timed
        bind:fill
        label={runs.length > 1
          ? `Beat ${index + 1} of ${script.length}, part ${run + 1} of ${runs.length}: ${runs[run]?.label}`
          : `Beat ${index + 1} of ${script.length}`}
      />
      <span class="state" aria-live="polite">
        {paused ? 'Paused' : audioStatus === 'preparing' ? 'Preparing audio' : ''}
      </span>
      {#if audioStatus === 'failed'}
        <button type="button" class="skip" onclick={retrySound}>Retry sound</button>
      {/if}

      <button
        type="button"
        class="icon"
        aria-label="Replay from the start"
        title="Replay"
        onclick={replay}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4.5v4.5h4.5"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button type="button" class="skip" title="Skip to Home (Esc)" onclick={finish}>
        Skip to Home
      </button>
    </div>
  {/if}
</div>

<style>
  .rv {
    position: relative;
    block-size: 100%;
    overflow: hidden;
    isolation: isolate;
  }

  /* Not `field`: that is the app-wide text-box utility, whose solid ground would cover the mark. */
  .dots {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    pointer-events: none;
  }

  /* The elephant moves between the scene positions. */
  .stage-mark {
    display: grid;
    align-items: center;
    position: absolute;
    inset-block-start: var(--mark-top);
    inset-inline-start: var(--mark-start);
    inline-size: var(--mark-size);
    block-size: var(--mark-size);
    pointer-events: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .stage-mark {
      transition:
        inset-block-start 1100ms var(--ease-out-soft),
        inset-inline-start 1100ms var(--ease-out-soft),
        inline-size 1100ms var(--ease-out-soft),
        block-size 1100ms var(--ease-out-soft);
    }
  }

  .layer {
    position: absolute;
    inset: 0;
  }

  .view {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-block: calc(var(--mark-top) + var(--mark-size) + 3rem) 5.5rem;
    padding-inline: clamp(1.5rem, 5vw, 5rem);
  }
  .view.mirror {
    padding-block-start: calc(var(--mark-top) + var(--mark-size) + 0.5rem);
    background:
      radial-gradient(
        ellipse 47% 62% at 35% 50%,
        color-mix(in oklab, var(--color-band-1) 11%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 47% 62% at 65% 50%,
        color-mix(in oklab, var(--color-band-3) 11%, transparent),
        transparent
      );
  }
  .view.receipts,
  .view.titled {
    padding-block-start: calc(var(--mark-top) + var(--mark-size) + 1.25rem);
  }
  /* The gathering: the line sits at the top and the people have the rest of the stage. */
  .view.gathering {
    padding-block-start: 4.25rem;
  }
  .view.gathering > :global(.caption) {
    min-block-size: 1.2em;
  }
  /* A title card's line is short: one line is held for it. */
  .view.titled > :global(.caption) {
    min-block-size: 1.2em;
    color: var(--color-content-secondary);
  }
  /* Two lines are held for the caption, so the receipts never move as the words arrive. */
  .view.receipts > :global(.caption) {
    min-block-size: 2.4em;
  }

  .extra {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1.25rem;
    margin-block-start: 2.5rem;
  }
  .patience {
    inline-size: 7rem;
    block-size: 2px;
    border-radius: 999px;
    background: var(--color-border-control);
    transform-origin: center;
  }
  @keyframes -global-rv-drain {
    from {
      scale: 1 1;
      opacity: 1;
    }
    to {
      scale: 0 1;
      opacity: 1;
    }
  }
  .patience.rv-a-drain {
    animation: rv-drain 6000ms linear both;
    animation-delay: 600ms;
  }

  .found {
    display: inline-flex;
    align-items: center;
    gap: 0.75rem;
    margin: 0;
    padding: 0.5rem 1.1rem 0.5rem 0.5rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    font-size: var(--text-level-4);
    color: var(--color-content-secondary);
  }
  .found .mark {
    display: grid;
    place-items: center;
    inline-size: 2.25rem;
    block-size: 2.25rem;
    border-radius: 999px;
    background: var(--color-surface-sunken);
    color: var(--color-band-1);
  }
  .show {
    block-size: 3.25rem;
    padding-inline: 2rem;
    border-radius: 999px;
    border: 1px solid var(--color-action-primary);
    background: var(--color-action-primary);
    color: var(--color-action-primary-label);
    font: inherit;
    font-size: var(--text-level-4);
    font-weight: 700;
    cursor: pointer;
    box-shadow: 0 0 2.5rem -0.6rem color-mix(in oklab, var(--color-band-2) 75%, transparent);
  }
  .show:hover {
    background: var(--color-action-primary-hover);
    box-shadow: 0 0 3rem -0.4rem color-mix(in oklab, var(--color-band-2) 90%, transparent);
  }

  /* One small capsule, bottom centre. Its own dark glass keeps it readable over anything behind. */
  .controls {
    position: absolute;
    inset-block-end: 1.25rem;
    inset-inline-start: 50%;
    translate: -50% 0;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.3rem 0.4rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-sunken) 72%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .controls:dir(rtl) {
    translate: 50% 0;
  }
  .controls button {
    display: inline-grid;
    place-items: center;
    block-size: 2.25rem;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--color-action-quiet-label);
    font: inherit;
    font-size: var(--text-level-6);
    font-weight: 600;
    cursor: pointer;
    transition:
      color var(--motion-fast) ease-out,
      background-color var(--motion-fast) ease-out;
  }
  .controls .icon {
    inline-size: 2.25rem;
  }
  .controls .skip {
    padding-inline: 0.8rem;
    white-space: nowrap;
  }
  .controls button:hover {
    color: var(--color-content-primary);
    background: color-mix(in oklab, var(--color-content-primary) 9%, transparent);
  }
  .controls button:disabled {
    opacity: 0.35;
    cursor: default;
    background: transparent;
    color: var(--color-action-quiet-label);
  }
  .state:empty {
    display: none;
  }
  .state {
    padding-inline-end: 0.3rem;
    font-size: var(--text-level-6);
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--color-content-secondary);
  }
</style>
