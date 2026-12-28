<script lang="ts">
  import AlertSettings from './AlertSettings.svelte';
  import PhoneTerminalSettings from '#lib/chats/PhoneTerminalSettings.svelte';
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { phoneRequest as request, type DeviceChange, type DeviceView } from './phone.ts';

  let { close }: { close: () => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  let view = $state<DeviceView>();
  let busy = $state(false);
  let qr = $state('');
  let expired = $state(false);
  let issue = $state('');
  let connected = $state('');
  let stop = false;
  let started = false;
  let generation = 0;
  let expiration: ReturnType<typeof setTimeout>;
  let hosted = $state(false);
  const staging = $derived(view?.relayKind === 'staging');
  const relayName = $derived(staging ? 'Staging relay' : 'Uuli relay');
  function relayRequest(command: Extract<DeviceChange, { command: unknown }>['command']) {
    if (!view?.relayKind) throw Error();
    return request({ action: view.relayKind, command });
  }
  let email = $state('');
  let sent = $state('');
  let code = $state('');
  const ready = $derived(
    hosted
      ? view?.mode === 'relay' && view.relayOnline
      : view?.mode === 'direct' && view.directAvailable
  );
  function phoneRequest(input?: Exclude<DeviceChange, { command: unknown }>) {
    if (!hosted) return request(input);
    const command =
      input?.action === 'configure'
        ? { ...input, mode: input.mode === 'off' ? ('off' as const) : ('relay' as const) }
        : (input ?? { action: 'status' as const });
    return relayRequest(command);
  }
  async function select(next: boolean) {
    if (busy || hosted === next || stop) return;
    await apply(async () => {
      await cancel();
      clearTimeout(expiration);
      started = false;
      qr = connected = sent = email = code = '';
      expired = false;
      hosted = next;
      view = await phoneRequest();
    }, 'Couldn’t switch connections. Close this window and try again.');
    if (!issue) await start();
  }
  function signIn() {
    return apply(
      async () => {
        if (!view || view.paused || !hosted) return;
        if (view.mode === 'off') {
          view = await relayRequest({ action: 'configure', mode: 'relay', offlineDrops: false });
          if (view.signedIn) {
            if (view.relayOnline && !view.peers.length) await showCode();
            return;
          }
          started = true;
        }
        if (!sent) {
          const address = email.trim();
          view = await relayRequest({ action: 'email', email: address });
          sent = address;
          code = '';
        } else {
          view = await relayRequest({ action: 'verify', email: sent, code: code.trim() });
          code = sent = email = '';
          if (!view.signedIn) throw Error();
          started = false;
          if (view.relayOnline && !view.peers.length) await showCode();
        }
      },
      sent
        ? 'Check the six digits or request a new email.'
        : 'Couldn’t send a code. Check the email address and try again.'
    );
  }
  const pending = $derived(view?.pending);

  async function apply(task: () => Promise<void>, problem: string) {
    if (busy || stop) return;
    generation++;
    issue = '';
    busy = true;
    try {
      await task();
    } catch {
      issue = problem;
    } finally {
      busy = false;
    }
  }

  async function showCode() {
    clearTimeout(expiration);
    qr = '';
    expired = false;
    if (view?.pairingLimit) return;
    const offer = await phoneRequest({ action: 'offer' });
    if (stop) return;
    view = offer;
    if (offer.pairingLimit) return;
    if (!offer.qr) throw Error();
    qr = offer.qr;
    expiration = setTimeout(() => {
      if (busy || stop) return;
      generation++;
      qr = '';
      expired = true;
      void phoneRequest({ action: 'reject' }).catch(() => {});
    }, 115000);
  }

  async function enable() {
    if (view?.paused || !view?.available) throw Error();
    if (hosted) {
      if (view.mode === 'off')
        view = await relayRequest({ action: 'configure', mode: 'relay', offlineDrops: false });
      return;
    }
    if (!view.directAvailable) {
      started ||= view.mode === 'off';
      view = await phoneRequest({ action: 'configure', mode: 'direct', offlineDrops: false });
    }
    if (!view.directAvailable) throw Error();
  }
  function start(pair = false) {
    return apply(
      async () => {
        view = await phoneRequest();
        if (!view.available || view.paused) return;
        if (hosted && !pair && (!view.signedIn || !view.relayOnline)) return;
        if (!pair && view.mode === 'off' && (view.instance === 'Uuli' || view.peers.length)) return;
        await enable();
        if (hosted && !view?.relayOnline) return;
        if (pair || !view?.peers.length) await showCode();
        else started = false;
      },
      hosted
        ? 'Check your internet connection and try again.'
        : 'Check that Tailscale is connected on this computer, then try again.'
    );
  }
  function disable() {
    return apply(async () => {
      view = await phoneRequest({ action: 'configure', mode: 'off', offlineDrops: false });
      started = false;
      qr = '';
      expired = false;
    }, 'Couldn’t turn off phone access. Try again.');
  }
  function revoke(deviceId: string) {
    return apply(async () => {
      view = await phoneRequest({ action: 'revoke', deviceId });
      if (!view.peers.length) {
        view = await phoneRequest({ action: 'configure', mode: 'off', offlineDrops: false });
      }
    }, 'Couldn’t unlink this phone. Try again.');
  }
  function resume() {
    return apply(
      async () => {
        await enable();
        started = false;
      },
      hosted
        ? 'Check your internet connection and try again.'
        : 'Check that Tailscale is connected on this computer, then try again.'
    );
  }
  function confirm() {
    const phone = pending;
    if (!phone || expired) return;
    return apply(async () => {
      view = await phoneRequest({ action: 'confirm', deviceId: phone.deviceId, code: phone.code });
      clearTimeout(expiration);
      connected = phone.label;
      qr = '';
    }, 'The pairing request changed or expired. Try scanning a new code.');
  }

  async function cancel() {
    if (started) {
      await phoneRequest({ action: 'configure', mode: 'off', offlineDrops: false }).catch(() => {});
    } else if (qr || pending) await phoneRequest({ action: 'reject' }).catch(() => {});
  }

  async function dismiss() {
    if (busy || stop) return;
    stop = true;
    clearTimeout(expiration);
    if (!connected) await cancel();
    dialog?.close();
    close();
  }

  onMount(() => {
    dialog?.showModal();
    void start();
    let reading = false;
    const timer = setInterval(async () => {
      if (
        (!qr && !ready && !(hosted && view?.signedIn)) ||
        busy ||
        stop ||
        reading ||
        connected ||
        issue
      )
        return;
      const current = generation;
      reading = true;
      try {
        const next = await phoneRequest();
        if (busy || stop || connected || generation !== current) return;
        view = next;
        if (next.pairingLimit) {
          clearTimeout(expiration);
          qr = '';
          expired = false;
        }
        issue = '';
        if (next.paused || next.mode === 'off') {
          qr = '';
          issue = 'Phone access is paused.';
        }
      } catch {
        if (generation === current)
          issue = 'Connection interrupted. Close this window and try again.';
      } finally {
        reading = false;
      }
    }, 850);
    return () => {
      clearInterval(timer);
      clearTimeout(expiration);
      if (!stop && !connected) {
        stop = true;
        void cancel();
      }
    };
  });
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="connect-title"
  oncancel={(e) => {
    e.preventDefault();
    void dismiss();
  }}
  class="bg-surface-card border-border-control text-content-primary shadow-3 backdrop:bg-surface-window/70 m-auto w-[min(28rem,94vw)] rounded-16 border p-6"
>
  <div class="flex items-center justify-between gap-3">
    <div class="text-accent-label text-small flex items-center gap-2 font-semibold">
      <Icon name={connected ? 'check' : 'phone'} size={18} />
      {connected
        ? 'Phone linked'
        : hosted
          ? staging
            ? 'Uuli Dev · Staging'
            : 'Uuli relay'
          : (view?.instance ?? 'Uuli') + ' over Tailscale'}
    </div>
    <button
      type="button"
      class="pressable text-content-secondary hover:bg-surface-card-hover rounded-8 p-2"
      aria-label="Close"
      title="Close"
      disabled={busy}
      onclick={dismiss}
    >
      <Icon name="x" size={16} />
    </button>
  </div>
  {#if view?.relayKind && !connected}
    <div class="mt-4 flex gap-2">
      <Button
        variant={hosted ? 'quiet' : 'secondary'}
        aria-pressed={!hosted}
        disabled={busy || !!pending}
        onclick={() => select(false)}
      >
        Tailscale
      </Button>
      <Button
        variant={hosted ? 'secondary' : 'quiet'}
        aria-pressed={hosted}
        disabled={busy || !!pending}
        onclick={() => select(true)}
      >
        {staging ? 'Staging' : 'Uuli relay'}
      </Button>
    </div>
  {/if}
  <div class="mt-3 grid gap-4">
    <h2
      id="connect-title"
      class="text-title font-bold"
      class:in-turn={!!connected}
      aria-live="polite"
    >
      {connected
        ? 'Connected to ' + connected
        : pending && !expired
          ? 'Do the codes match?'
          : qr
            ? 'Scan with Uuli on your phone'
            : hosted && !view?.signedIn
              ? staging
                ? 'Sign in to staging'
                : 'Sign in to Uuli'
              : 'Phone access'}
    </h2>
    {#if connected}
      <p class="text-body text-content-secondary">
        Open a chat on your phone. Keep this computer awake with Uuli running{hosted
          ? ''
          : ' and Tailscale connected'}. Press {platform.os === 'darwin' ? '⌘⇧L' : 'Ctrl+Shift+L'} to
        manage phone access.
      </p>
      <Button onclick={dismiss}>Done</Button>
    {:else if pending && !expired}
      <p class="text-body text-content-secondary">
        Check that <bdi class="text-content-primary font-semibold">{pending.label}</bdi> shows these same
        six digits.
      </p>
      <output
        class="text-display bg-accent-surface text-accent-label rounded-12 py-6 text-center font-bold tracking-widest tabular-nums"
      >
        {pending.code.slice(0, 3)}
        {pending.code.slice(3)}
      </output>
      <p class="text-small text-content-secondary">
        Only confirm a phone you’re holding. It can see Your Day, chats and shared files, update
        tasks and notes, pause or resume day tracking, chat with agents, choose models and approve
        actions on this {platform.words.computer}.
      </p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onclick={dismiss}>Don’t connect</Button>
        <Button {busy} onclick={confirm}>Codes match</Button>
      </div>
    {:else if !view && busy}
      <p role="status">Checking phone access…</p>
    {:else if view?.paused || view?.available === false}
      <p>Phone access needs the desktop app running with Private Mode off.</p>
    {:else if hosted && view?.mode === 'off' && view.peers.length}
      <p class="text-body text-content-secondary">
        {relayName} is off. Resume the encrypted relay with your linked phone.
      </p>
      <Button {busy} onclick={resume}>Enable {relayName}</Button>
    {:else if hosted && !view?.signedIn}
      <form
        class="grid gap-4"
        onsubmit={(event) => {
          event.preventDefault();
          void signIn();
        }}
      >
        {#if sent}
          <p class="text-body text-content-secondary">
            Enter the code sent to <bdi>{sent}</bdi>. It expires in five minutes. Request a separate
            code on your phone.
          </p>
          <label class="grid gap-2 text-small font-semibold">
            Email code
            <input
              class="w-full rounded-8 border border-border-control bg-surface-window p-3 text-body"
              bind:value={code}
              required
              inputmode="numeric"
              autocomplete="one-time-code"
              pattern={'[0-9]{6}'}
              maxlength="6"
              disabled={busy}
            />
          </label>
        {:else}
          <p class="text-body text-content-secondary">
            On your phone, choose {relayName} and use the same email as on this computer. Your first sign-in
            creates your Uuli account. You’ll approve the pairing separately.
          </p>
          <label class="grid gap-2 text-small font-semibold">
            Email address
            <input
              class="w-full rounded-8 border border-border-control bg-surface-window p-3 text-body"
              bind:value={email}
              type="email"
              autocomplete="email"
              required
              maxlength="254"
              disabled={busy}
            />
          </label>
        {/if}
        <div class="flex justify-end gap-2">
          {#if sent}<Button
              variant="secondary"
              disabled={busy}
              onclick={() => {
                sent = code = issue = '';
              }}
            >
              New code
            </Button>{/if}
          <Button type="submit" {busy}>{sent ? 'Sign in' : 'Email me a code'}</Button>
        </div>
      </form>
    {:else if hosted && !ready}
      <p role="status">Waiting for {relayName}…</p>
      <Button variant="secondary" onclick={disable}>Turn off {relayName}</Button>
    {:else if qr}
      <p class="text-body text-content-secondary">
        {hosted
          ? 'Choose ' + relayName + ' on your phone, sign in and tap Scan QR code.'
          : 'Choose Tailscale on your phone, select the ' +
            view?.instance +
            ' connection for this computer and tap Scan QR code.'} Compare the six digits on both screens.
      </p>
      <img
        src={qr}
        width="336"
        height="336"
        alt="Pairing QR code for this computer"
        class="mx-auto h-auto w-[min(336px,50vh)] max-w-full rounded-12"
      />
      <p class="text-small text-content-secondary text-center" role="status">Waiting for phone…</p>
    {:else if busy}
      <p role="status">Connecting…</p>
    {:else if expired}
      <p>The code expired. Scan a new one to continue.</p>
      <Button onclick={() => start(true)}>New QR code</Button>
    {:else}
      {#if view?.pairingLimit}
        <p role="status" class="text-small text-content-secondary">
          {hosted ? relayName : 'Tailscale'} has reached its limit of {view.pairingLimit} paired phones.
          Unlink a phone you no longer use to pair another.
        </p>
      {/if}
      {#each view?.peers ?? [] as peer (peer.deviceId)}
        <div class="flex items-center justify-between gap-2">
          <div>
            <bdi>{peer.label}</bdi>
            <p class="text-small text-content-secondary">
              {ready ? (peer.connected ? 'Connected' : 'Offline') : 'Access off'}
            </p>
          </div>
          <Button variant="danger" onclick={() => revoke(peer.deviceId)}>Unlink</Button>
        </div>
      {/each}
      {#if hosted && ready && view?.peers.length && dialog}
        {#key view.peers.map((p) => p.deviceId).join(',')}<AlertSettings portal={dialog} />{/key}
      {:else if !hosted && ready && view?.peers.length}
        <p class="text-small text-content-secondary">
          Direct updates Inbox while connected. Push notifications require Relay.
        </p>
      {/if}
      {#if !ready && view?.peers.length}
        <Button onclick={resume}>Enable phone access</Button>
      {:else if !view?.pairingLimit}
        <Button onclick={() => start(true)}>
          {ready && view?.peers.length
            ? 'Link another phone'
            : !hosted && view?.mode === 'off'
              ? 'Connect with Tailscale'
              : 'Show pairing code'}
        </Button>
      {/if}
      {#if view?.mode === 'direct' || view?.mode === 'relay'}
        <Button variant="secondary" onclick={disable}>
          Turn off {hosted ? relayName : 'Tailscale access'}
        </Button>
      {/if}
    {/if}
    <PhoneTerminalSettings />
    {#if issue}<p role="alert" class="text-small text-content-secondary">{issue}</p>{/if}
  </div>
</dialog>
