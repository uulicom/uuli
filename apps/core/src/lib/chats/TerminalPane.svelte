<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { Terminal } from '@xterm/xterm';
  import '@xterm/xterm/css/xterm.css';
  import { platform } from '../platform.svelte.ts';
  import {
    terminalTheme,
    terminalExcerpt,
    shortcut,
    type TerminalClient,
    type TerminalTab
  } from './terminal-client.ts';
  import Icon from '../ui/Icon.svelte';
  import { dockKey } from './workbench.ts';
  import { toast } from '../ui/toast.svelte.ts';

  let {
    client,
    tab,
    active,
    polling,
    activate,
    exited,
    onInsert
  }: {
    client: TerminalClient;
    tab: TerminalTab;
    active: boolean;
    polling: boolean;
    activate: () => void;
    exited: (code: number) => void;
    onInsert: (text: string) => void;
  } = $props();
  let container: HTMLDivElement;
  let term = $state.raw<Terminal>();
  let selected = $state(false);
  let disconnected = $state(false);
  let loading = $state(true);
  $effect(() => {
    if (active && untrack(() => polling)) term?.focus();
  });
  // A PTY grant is scoped to the chat in the address bar. Pause when focus moves to
  // another tile and resume at the last acknowledged output position.
  let generation = 0;
  let wake: (() => void) | undefined;
  let resumeFit: (() => void) | undefined;
  $effect(() => {
    generation++;
    if (polling) {
      wake?.();
      wake = undefined;
      resumeFit?.();
    }
  });
  function insert(ask: boolean) {
    const text = term?.getSelection();
    if (!text) return;
    if (text.length > 16000) return toast('Select up to 16,000 characters.');
    term?.clearSelection();
    onInsert(terminalExcerpt(text, ask));
  }

  onMount(() => {
    let stopped = false;
    const events = new AbortController();
    const resize = new ResizeObserver(() => fit());
    const theme = new MutationObserver(() => {
      if (term) term.options.theme = terminalTheme(container);
    });
    let fit = () => {};
    function fail() {
      if (stopped) return;
      disconnected = true;
      if (term) term.options.disableStdin = true;
    }
    async function connect() {
      const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-web-links')
      ]);
      if (stopped) return;
      function openLink(e: MouseEvent, url: string) {
        if (e.isTrusted && (e.metaKey || e.ctrlKey) && /^https?:\/\//i.test(url))
          window.open(url, '_blank', 'noopener,noreferrer');
      }
      const terminal = new Terminal({
        cols: tab.cols,
        rows: tab.rows,
        scrollback: 10000,
        fontFamily: getComputedStyle(container).getPropertyValue('--font-mono').trim(),
        fontSize: 13,
        lineHeight: 1.17,
        minimumContrastRatio: 4.5,
        theme: terminalTheme(container),
        disableStdin: !tab.alive,
        cursorBlink: true,
        linkHandler: { activate: openLink }
      });
      term = terminal;
      const sizing = new FitAddon();
      terminal.loadAddon(sizing);
      terminal.loadAddon(new WebLinksAddon(openLink));
      terminal.open(container);
      if (active && polling) terminal.focus();
      loading = false;
      // DOM is the default renderer. Stay there on WebKitGTK and on GPU loss.
      if (platform.os !== 'linux')
        void import('@xterm/addon-webgl')
          .then(({ WebglAddon }) => {
            if (stopped) return;
            const gpu = new WebglAddon();
            gpu.onContextLoss(() => gpu.dispose());
            terminal.loadAddon(gpu);
          })
          .catch(() => {});
      theme.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style']
      });
      terminal.onResize(({ cols, rows }) => {
        if (!tab.alive || !polling) return;
        const epoch = generation;
        void client.resize(tab.ptyId, cols, rows).catch(() => {
          if (polling && generation === epoch) fail();
        });
      });
      fit = () => {
        if (polling && container.clientHeight && container.clientWidth) sizing.fit();
      };
      resumeFit = fit;
      resize.observe(container);
      fit();
      terminal.onSelectionChange(() => (selected = terminal.hasSelection()));
      terminal.attachCustomKeyEventHandler(
        (e) =>
          e.isTrusted &&
          !shortcut(e, platform.os === 'darwin') &&
          !dockKey(e, platform.os === 'darwin') &&
          !(e.code === 'KeyK' && platform.shortcut.held(e))
      );
      // Replay and escape sequences must never produce input. Only forward data
      // while xterm is handling a genuine local keyboard, paste or mouse event.
      let input: Event | undefined;
      for (const type of [
        'keydown',
        'keypress',
        'input',
        'compositionend',
        'paste',
        'mousedown',
        'mousemove',
        'mouseup',
        'wheel'
      ]) {
        container.addEventListener(
          type,
          (event) => {
            input = event.isTrusted ? event : undefined;
          },
          { capture: true, signal: events.signal }
        );
      }
      let writes = Promise.resolve();
      terminal.onData((data) => {
        if (!polling || !input?.eventPhase || !tab.alive || stopped || disconnected) return;
        const epoch = generation;
        writes = writes
          .then(async () => {
            if (polling && epoch === generation && !stopped && !disconnected)
              await client.write(tab.ptyId, data);
          })
          .catch(() => {
            if (polling && generation === epoch) fail();
          });
      });
      let since = 0;
      while (!stopped && !disconnected) {
        if (!polling) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        const epoch = generation;
        let frame;
        try {
          frame = await client.attach(tab.ptyId, since);
        } catch (error) {
          if (!polling || epoch !== generation) continue;
          throw error;
        }
        if (stopped) return;
        if (frame.reset) terminal.reset();
        if (frame.data) {
          const bytes = Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0));
          await new Promise<void>((done) => terminal.write(bytes, done));
        }
        if (stopped) return;
        since = frame.next;
        if (frame.exitCode !== null) {
          terminal.options.disableStdin = true;
          exited(frame.exitCode);
          break;
        }
      }
    }
    void connect().catch(fail);
    return () => {
      stopped = true;
      wake?.();
      resumeFit = undefined;
      events.abort();
      theme.disconnect();
      resize.disconnect();
      term?.dispose();
    };
  });
</script>

<div
  class="relative min-h-0 min-w-0 flex-1 p-2 border-t-2 {active
    ? 'border-accent-line'
    : 'border-transparent'}"
  onfocusin={activate}
  onpointerdown={activate}
  role="group"
  aria-label={tab.title}
>
  <div
    class="isolate h-full w-full overflow-hidden [contain:size]"
    dir="ltr"
    bind:this={container}
  ></div>
  {#if disconnected || loading || !tab.alive}
    <span
      role="status"
      class="absolute bottom-2 end-3 rounded-8 bg-surface-card px-2 py-1 text-caption text-content-secondary"
    >
      {disconnected
        ? 'Disconnected. Reopen the terminal to try again.'
        : loading
          ? 'Opening terminal…'
          : 'Exited with code ' + tab.exitCode}
    </span>
  {/if}
  {#if selected}
    <div
      class="absolute bottom-3 end-4 z-10 flex items-center rounded-12 border border-border-subtle bg-surface-card p-1 text-small shadow-lg"
      onpointerdown={(e) => e.preventDefault()}
      role="group"
      aria-label="Selected output"
    >
      <button
        class="flex h-8 items-center gap-1.5 rounded-8 px-2.5 font-semibold text-accent-label hover:bg-accent-surface"
        onclick={() => insert(true)}
      >
        <Icon name="sparkle" size={16} />Ask Uuli
      </button>
      <button class="h-8 rounded-8 px-2.5 hover:bg-surface-inset" onclick={() => insert(false)}>
        Send to chat
      </button>
    </div>
  {/if}
</div>
