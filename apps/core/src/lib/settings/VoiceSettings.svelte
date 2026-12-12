<script lang="ts">
  import { onMount } from 'svelte';
  import { api, KeychainRefused } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * Uuli's voice: Uuli's own voice, made on this computer by the bundled model, first and the
   * default wherever it is bundled; the Mac's own voice, free and on this Mac; or the user's own
   * ElevenLabs key for a richer one. The key goes to the Keychain and is only ever sent to
   * ElevenLabs.
   */
  interface MacVoice {
    name: string;
    lang: string;
    quality: 'premium' | 'enhanced' | 'standard';
  }
  interface Choice {
    provider: 'uuli' | 'mac' | 'elevenlabs';
    macVoice?: string;
    elevenVoiceId?: string;
    elevenVoiceName?: string;
    nameAs?: string;
  }
  interface ElevenVoice {
    id: string;
    name: string;
    category: string;
    description: string;
  }

  let choice = $state<Choice>({ provider: 'mac' });
  let hasKey = $state(false);
  /** Uuli's own voice is bundled in this copy. */
  let uuliVoice = $state(false);
  let macVoices = $state<MacVoice[]>([]);
  let eleven = $state<ElevenVoice[] | null>(null);
  let key = $state('');
  let saving = $state(false);
  let note = $state('');
  let playing = $state(false);

  async function load() {
    const r = await fetch('/api/voice');
    if (!r.ok) return;
    const j = (await r.json()) as {
      choice: Choice;
      uuliVoice?: boolean;
      hasKey: boolean;
      macVoices: MacVoice[];
    };
    choice = j.choice;
    uuliVoice = j.uuliVoice === true;
    hasKey = j.hasKey;
    macVoices = j.macVoices;
    if (hasKey) await loadEleven();
  }

  async function loadEleven() {
    const r = await fetch('/api/voice/eleven');
    eleven = r.ok ? ((await r.json()) as { voices: ElevenVoice[] }).voices : null;
  }

  onMount(load);

  /** How many voices the person has picked, so a late refusal never undoes a newer pick. */
  let picks = 0;

  /** Shows the new voice at once and puts the old one back when the core refuses it. */
  async function save(next: Choice) {
    const was = choice;
    const pick = ++picks;
    choice = next;
    const saved = await runSave(() => api.setVoice({ choice: next }), toast);
    if (!saved && pick === picks) choice = was;
  }

  async function saveKey() {
    saving = true;
    note = '';
    // Only the Keychain's own refusal comes back as false and shows the Keychain's line. Any other
    // failure, a refused request included, throws on to runSave, which says it did not save.
    const saved = await runSave(
      () =>
        api.setVoice({ key }).then(
          () => true,
          (e: unknown) => {
            if (e instanceof KeychainRefused) return false;
            throw e;
          }
        ),
      toast
    );
    key = '';
    saving = false;
    if (saved?.value === false) note = `The ${w.keychain} did not take the key.`;
    if (!saved?.value) return;
    hasKey = true;
    await loadEleven();
    if (!eleven)
      note = 'ElevenLabs did not accept that key. Check it has Text to Speech and Voices access.';
    else await save({ provider: 'elevenlabs' });
  }

  /** The voice is read again either way: the core saves the Mac voice even when the key stays. */
  async function removeKey() {
    const removed = await runSave(
      () => api.setVoice({ key: '', choice: { provider: 'mac', macVoice: macVoices[0]?.name } }),
      toast
    );
    if (removed) {
      hasKey = false;
      eleven = null;
    }
    await load();
  }

  const PREVIEW_FAILED = 'Uuli could not play the preview.';

  /**
   * Plays a sample. Any failure says so and brings Listen back, so the button is never stuck busy.
   * A rejected play() and an `error` event may both fire; `toast` keeps one at a time.
   */
  async function preview(c: Choice) {
    playing = true;
    const failed = () => {
      toast(PREVIEW_FAILED);
      playing = false;
    };
    try {
      const audio = new Audio(URL.createObjectURL(await api.previewVoice(c)));
      audio.addEventListener('ended', () => (playing = false));
      audio.addEventListener('error', failed);
      await audio.play();
    } catch {
      // Any failure, from the request to play(), says so in a toast: Listen is in both cards,
      // and the key's note is under one.
      failed();
    }
  }

  const MORE_VOICES =
    'Premium voices sound best. Add more in System Settings, Accessibility, Spoken Content, System voice, Manage Voices.';
  const PICKED = 'rounded-14 border border-accent-line bg-accent-surface';
  /** The system's own voices, and a keychain to keep the key in: each may not exist here yet. */
  const systemVoice = $derived(platform.can('system-voice'));
  const keychain = $derived(platform.can('secrets'));
</script>

<div class="grid grid-cols-1 items-start gap-3 md:grid-cols-2" role="radiogroup" aria-label="Voice">
  <div
    class="flex flex-col gap-3 p-4 md:col-span-2 {choice.provider === 'uuli' && uuliVoice
      ? PICKED
      : 'card'}"
  >
    <label
      class="text-body flex h-6 items-center gap-2.5 font-medium {uuliVoice
        ? ''
        : 'text-content-secondary'}"
    >
      <input
        type="radio"
        name="voice-provider"
        class="size-4 shrink-0 accent-(--color-accent)"
        disabled={!uuliVoice}
        checked={choice.provider === 'uuli' && uuliVoice}
        onchange={() => save({ provider: 'uuli', nameAs: choice.nameAs })}
      />
      Uuli's own voice
    </label>
    {#if uuliVoice}
      <p class="text-content-muted text-small">
        Made on this {w.computer} by a small open model that comes with Uuli. Free, and nothing is sent
        anywhere.
      </p>
      <div>
        <Button
          size="sm"
          variant="secondary"
          class="h-8"
          busy={playing}
          onclick={() => preview({ provider: 'uuli', nameAs: choice.nameAs })}
        >
          {#if !playing}<Icon name="play" size={13} />{/if}
          Listen
        </Button>
      </div>
    {:else}
      <p class="text-content-muted text-small">This copy of Uuli was built without its voice.</p>
    {/if}
  </div>

  <div class="flex flex-col gap-3 p-4 {choice.provider === 'mac' && systemVoice ? PICKED : 'card'}">
    <div class="flex h-6 items-center gap-1">
      <label
        class="text-body flex min-w-0 flex-1 items-center gap-2.5 font-medium {systemVoice
          ? ''
          : 'text-content-secondary'}"
      >
        <input
          type="radio"
          name="voice-provider"
          class="size-4 shrink-0 accent-(--color-accent)"
          disabled={!systemVoice}
          checked={choice.provider === 'mac' && systemVoice}
          onchange={() =>
            save({ provider: 'mac', macVoice: choice.macVoice ?? macVoices[0]?.name })}
        />
        Your {w.computer}'s voice
      </label>
      <button
        type="button"
        class="pressable text-content-muted hover:text-content-primary grid size-6 shrink-0 place-items-center rounded-6"
        aria-label="More about this: {MORE_VOICES}"
        title={MORE_VOICES}
      >
        <Icon name="info" size={14} />
      </button>
    </div>
    <Unavailable feature="system-voice" />
    <p class="text-content-muted text-small">
      Free, and made on this {w.computer}. Nothing is sent anywhere.
    </p>
    <div class="flex gap-2">
      <select
        class="field text-small h-8 min-w-0 flex-1 px-2 disabled:opacity-45"
        disabled={!systemVoice}
        value={choice.macVoice ?? macVoices[0]?.name}
        onchange={(e) => save({ provider: 'mac', macVoice: (e.target as HTMLSelectElement).value })}
        aria-label="{w.computer} voice"
      >
        {#each macVoices as v (v.name)}
          <option value={v.name}>
            {v.name}{v.quality === 'standard' ? '' : ''} · {v.lang.replace('_', '-')}
          </option>
        {/each}
      </select>
      <Button
        size="sm"
        variant="secondary"
        class="h-8"
        busy={playing}
        disabled={!systemVoice}
        onclick={() =>
          preview({
            provider: 'mac',
            macVoice: choice.macVoice ?? macVoices[0]?.name,
            nameAs: choice.nameAs
          })}
      >
        {#if !playing}<Icon name="play" size={13} />{/if}
        Listen
      </Button>
    </div>
    <div class="flex flex-col gap-1.5">
      <label class="text-content-muted text-caption" for="name-as">
        How it says "Uuli". Spell it the way it should sound.
      </label>
      <div class="flex gap-2">
        <input
          id="name-as"
          disabled={!systemVoice}
          value={choice.nameAs ?? 'Oolee'}
          onchange={(e) =>
            save({
              ...choice,
              // The name is said the same way by Uuli's own voice, so choosing it keeps that voice.
              provider: choice.provider === 'uuli' ? 'uuli' : 'mac',
              nameAs: (e.target as HTMLInputElement).value.trim() || undefined
            })}
          class="field copyable text-small h-8 min-w-0 flex-1 px-2.5 disabled:opacity-45"
        />
        <Button
          size="sm"
          variant="secondary"
          class="h-8"
          busy={playing}
          disabled={!systemVoice}
          onclick={() =>
            preview({
              provider: 'mac',
              macVoice: choice.macVoice ?? macVoices[0]?.name,
              nameAs: choice.nameAs
            })}
        >
          {#if !playing}<Icon name="play" size={13} />{/if}
          Listen
        </Button>
      </div>
    </div>
  </div>

  <div class="flex flex-col gap-3 p-4 {choice.provider === 'elevenlabs' ? PICKED : 'card'}">
    <label
      class="text-body flex h-6 items-center gap-2.5 font-medium {hasKey
        ? ''
        : 'text-content-secondary'}"
    >
      <input
        type="radio"
        name="voice-provider"
        class="size-4 shrink-0 accent-(--color-accent)"
        disabled={!hasKey}
        checked={choice.provider === 'elevenlabs'}
        onchange={() => save({ provider: 'elevenlabs', elevenVoiceId: choice.elevenVoiceId })}
      />
      ElevenLabs, with your own key
    </label>
    {#if hasKey}
      <p class="text-content-muted text-small">
        Your key is in your {w.keychain}. Only the words Uuli speaks go to ElevenLabs, on your
        account.
      </p>
      {#if eleven?.length}
        <div class="flex gap-2">
          <select
            class="field text-small h-8 min-w-0 flex-1 px-2"
            value={choice.elevenVoiceId ?? ''}
            aria-label="ElevenLabs voice"
            onchange={(e) => {
              const id = (e.target as HTMLSelectElement).value;
              void save({
                provider: 'elevenlabs',
                elevenVoiceId: id || undefined,
                elevenVoiceName: eleven?.find((v) => v.id === id)?.name
              });
            }}
          >
            <option value="">Uuli's default voice</option>
            {#each eleven as v (v.id)}
              <option value={v.id}>{v.name}{v.description ? ` · ${v.description}` : ''}</option>
            {/each}
          </select>
          <Button
            size="sm"
            variant="secondary"
            class="h-8"
            busy={playing}
            onclick={() => preview({ provider: 'elevenlabs', elevenVoiceId: choice.elevenVoiceId })}
          >
            {#if !playing}<Icon name="play" size={13} />{/if}
            Listen
          </Button>
        </div>
      {:else}
        <p class="text-status-danger-label text-small">
          ElevenLabs did not list your voices. The key may be wrong or limited.
        </p>
      {/if}
      <div>
        <Button size="sm" variant="danger" class="-ms-2.5" onclick={removeKey}>
          Remove my key
        </Button>
      </div>
    {:else}
      <p class="text-content-muted text-small">A richer voice. Four steps to set it up:</p>
      <ol class="text-content-secondary text-small flex flex-col gap-1.5">
        {#snippet step(n: number, words: string)}
          <li class="flex items-start gap-2.5">
            <span
              class="bg-surface-inset text-content-secondary text-caption grid size-5 shrink-0 place-items-center rounded-full font-semibold tabular-nums"
              aria-hidden="true"
            >
              {n}
            </span>
            <span class="min-w-0 pt-px">{words}</span>
          </li>
        {/snippet}
        {@render step(1, 'Make a free account at elevenlabs.io.')}
        {@render step(2, 'Open your profile, then API Keys, then Create API key.')}
        {@render step(3, 'Give it Text to Speech and Voices (read) access, then copy it.')}
        {@render step(4, `Paste it here. Uuli keeps it in your ${w.computer}'s ${w.keychain}.`)}
      </ol>
      <form
        class="flex gap-2"
        onsubmit={(e) => {
          e.preventDefault();
          void saveKey();
        }}
      >
        <input
          type="password"
          bind:value={key}
          autocomplete="off"
          placeholder="Your ElevenLabs API key"
          aria-label="Your ElevenLabs API key"
          disabled={!keychain}
          class="field copyable text-small h-8 min-w-0 flex-1 px-2.5 disabled:opacity-45"
        />
        <Button
          size="sm"
          variant="secondary"
          type="submit"
          class="h-8"
          busy={saving}
          disabled={!key.trim() || !keychain}
        >
          Save key
        </Button>
      </form>
      <Unavailable feature="secrets" />
    {/if}
    {#if note}<p class="text-status-danger-label text-small">{note}</p>{/if}
  </div>
</div>
