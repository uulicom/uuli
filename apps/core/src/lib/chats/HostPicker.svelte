<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Drawer from '../ui/Drawer.svelte';
  import Toggle from '../ui/Toggle.svelte';

  import { send, Refused } from '../api.ts';
  let {
    chat = '',
    compact = false,
    onhost
  }: { chat?: string; compact?: boolean; onhost?: (host: View['host']) => void } = $props();
  type View = {
    host?: { alias: string; folder: string } | null;
    aliases: string[];
    status: string;
    permitted: boolean;
    ssh: boolean;
    tailscale: boolean;
  };
  let dataView = $state<View>();
  let open = $state(false);
  let alias = $state('');
  let folder = $state('~/');
  let checked = $state(false);
  let busy = $state(false);
  let issue = $state('');
  let pending = $state<{ fingerprint: string; hostname: string; port: number; user?: string }>();
  let serial = 0;
  function clear() {
    pending = undefined;
    checked = false;
    issue = '';
    alias = '';
  }
  async function read(id: string, full = false) {
    const turn = ++serial;
    try {
      const r = await fetch(
        '/api/hosts?chat=' + encodeURIComponent(id) + (full ? '' : '&status=1')
      );
      if (!r.ok) throw Error();
      const next = (await r.json()) as View;
      if (turn === serial && chat === id) {
        dataView = next;
        onhost?.(next.host);
      }
    } catch {
      if (turn === serial) issue = 'Couldn’t read your hosts.';
    }
  }
  export function show(name = '') {
    clear();
    open = true;
    alias = name;
    folder = dataView?.host?.alias === alias ? dataView.host.folder : '~/';
    void read(chat, true);
  }
  $effect(() => {
    const id = chat;
    clear();
    open = false;
    dataView = undefined;
    void read(id);
    const t = setInterval(() => {
      if (!open && dataView?.host) void read(id);
    }, 15000);
    return () => clearInterval(t);
  });
  async function change(
    action: 'sources' | 'probe' | 'connect' | 'local',
    source?: 'ssh' | 'tailscale',
    enabled?: boolean
  ) {
    if (busy) return;
    busy = true;
    issue = '';
    try {
      const data = await send<NonNullable<typeof pending>>(
        '/api/hosts',
        'POST',
        action === 'sources'
          ? {
              action,
              ssh: source === 'ssh' ? enabled : dataView?.ssh,
              tailscale: source === 'tailscale' ? enabled : dataView?.tailscale
            }
          : action === 'local'
            ? { action, chat }
            : { action, chat, alias, folder, fingerprint: pending?.fingerprint }
      );
      if (action === 'sources') {
        clear();
        await read(chat, true);
      } else if (action === 'probe') {
        pending = data;
        checked = false;
      } else location.reload();
    } catch (e) {
      if (action === 'connect') {
        pending = undefined;
        checked = false;
      }
      issue =
        e instanceof Refused && e.status === 423
          ? 'Close terminals, work sessions and previews in this chat before changing hosts.'
          : e instanceof Refused && e.status === 412
            ? 'Host key changed. Connection blocked.'
            : 'Check your sign-in, Git folder and file access. Finish active work before switching hosts.';
    } finally {
      busy = false;
    }
  }
</script>

{#if !compact || dataView?.host || issue}
  <Button
    class="max-w-44"
    variant={dataView?.host ? 'secondary' : 'quiet'}
    size="sm"
    title="Project hosts"
    onclick={() => show()}
  >
    <span class="truncate">
      {chat
        ? dataView?.host
          ? dataView.host.alias + ' · ' + dataView.status
          : compact
            ? 'Local'
            : 'This computer'
        : 'Project hosts'}
    </span>
  </Button>
{/if}
{#if open}
  <Drawer
    title={pending ? 'Trust this host?' : 'Project hosts'}
    locked={busy}
    onclose={() => (open = false)}
  >
    <div class="grid gap-4 text-small">
      <p class="text-content-secondary">
        A remote project uses the host’s login and model defaults. You approve each send. Only your
        question goes to the host.
      </p>
      {#if dataView?.host}<p class="break-all text-accent-label">
          {dataView.host.alias} · {dataView.host.folder} · {dataView.status}
        </p>
        <Button variant="secondary" disabled={busy} onclick={() => change('local')}>
          Switch to this computer
        </Button>{/if}
      {#if dataView?.permitted}
        {#if pending}
          <p>Check this fingerprint with the host administrator before you connect.</p>
          <div
            class="grid gap-2 rounded-12 border border-border-subtle bg-surface-card p-4 break-all"
          >
            <strong>
              {pending.user ? pending.user + '@' : ''}{pending.hostname} · {pending.port}
            </strong><code>{folder}</code><code>ED25519 {pending.fingerprint}</code>
          </div>
          <label class="flex items-center gap-2">
            <input type="checkbox" bind:checked /> I verified this fingerprint
          </label>
          <p>
            New messages, terminals and changes in this chat will use this host. Uuli uses your SSH
            sign-in.
          </p>
          <div class="flex justify-end gap-2">
            <Button variant="quiet" disabled={busy} onclick={() => (pending = undefined)}>
              Back
            </Button><Button disabled={!checked || busy} onclick={() => change('connect')}>
              Trust and connect
            </Button>
          </div>
        {:else}
          <div class="grid gap-4 rounded-12 border border-border-subtle p-4">
            <div class="flex items-center justify-between gap-3">
              <span>Find aliases in ~/.ssh/config</span><Toggle
                label="Find SSH aliases"
                checked={dataView.ssh}
                disabled={busy}
                onchange={(v) => change('sources', 'ssh', v)}
              />
            </div>
            <div class="flex items-center justify-between gap-3">
              <span>Find Tailscale devices</span><Toggle
                label="Find Tailscale devices"
                checked={dataView.tailscale}
                disabled={busy}
                onchange={(v) => change('sources', 'tailscale', v)}
              />
            </div>
          </div>
          {#if chat}
            {#each dataView.aliases as item}<Button
                size="sm"
                variant={alias === item ? 'secondary' : 'quiet'}
                class="justify-start break-all"
                disabled={busy}
                onclick={() => (alias = item)}
              >
                {item}
              </Button>{/each}
            {#if alias}
              <label class="grid gap-2">
                Remote Git folder<input
                  class="rounded-8 border border-border-control bg-surface-inset p-2"
                  disabled={busy}
                  bind:value={folder}
                  placeholder="~/projects/garden"
                />
              </label>
              <Button
                disabled={busy || (!folder.startsWith('/') && !folder.startsWith('~/'))}
                onclick={() => change('probe')}
              >
                Check host key
              </Button>
            {:else if (dataView.ssh || dataView.tailscale) && !dataView.aliases.length}<p>
                No hosts found. Check your SSH aliases or Tailscale connection.
              </p>{/if}
          {:else}<p>Choose a host inside a project chat.</p>{/if}
          <p class="text-content-secondary">
            Uuli records the host alias and connection count. SSH passwords aren’t stored.
          </p>
        {/if}
      {:else if dataView}<p>Remote hosts need file access and Private mode off.</p>{/if}
      {#if issue}<p role="alert" class="text-status-danger-label">{issue}</p>{/if}
    </div>
  </Drawer>
{/if}
