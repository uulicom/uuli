<script lang="ts">
  import { untrack } from 'svelte';
  import { send } from '../api.ts';
  import { resources, refresh, controlPreview } from './pulls.svelte.ts';
  import { logId, logService, serviceLabel, type PreviewActivity } from './resources.ts';
  import { readLog } from './server-output.ts';
  import ServerLogsTab from './ServerLogsTab.svelte';

  let { id, active, modal = false }: { id: string; active: boolean; modal?: boolean } = $props();
  const row = $derived(logService(resources, id));
  const token = $derived(row?.token);
  const endpoint = $derived(resources.servers.find((s) => logId(s) === id && s.ready));
  let previous: string | undefined;
  let restarted = $state<number>();
  let text = $state('');
  let offset = $state(0);
  let exit = $state<string>();
  let error = $state<string>();
  let connectionError = $state<string>();
  let busy = $state(false);

  // Don't poll background tabs. A new launch has its own revision counter and port.
  $effect(() => {
    const target = untrack(() => row);
    if (!active || !token || !target) return;
    if (previous !== token) {
      if (previous) restarted = Date.now();
      previous = token;
      text = '';
      offset = 0;
      exit = target.exit;
      error = undefined;
      connectionError = undefined;
    }
    let revision: number | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(service: PreviewActivity) {
      try {
        const output = await readLog(service, undefined, revision, signal);
        if (signal.aborted) return;
        connectionError = undefined;
        if (!output.unchanged) {
          if (output.text === undefined) {
            connectionError = 'Waiting for the service…';
            await refresh();
          } else {
            text = output.text;
            offset = output.offset ?? 0;
            revision = output.revision;
          }
        }
        if (output.exit) {
          exit = output.exit;
          if (!service.exit) void refresh().catch(() => {});
          return;
        }
      } catch {
        if (!signal.aborted) connectionError = 'Waiting for the service…';
      }
      if (!signal.aborted) timer = setTimeout(() => void poll(service), 650);
    }
    void poll(target);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  });

  async function change(action: 'restart' | 'stop') {
    if (busy || !row) return;
    busy = true;
    error = undefined;
    const target = row;
    try {
      if (action === 'stop') await readLog(target, 'stop');
      else {
        const result = await send<{ ok: boolean; message?: string }>(
          '/api/chats/' + encodeURIComponent(target.chat) + '/work',
          'POST',
          { session: target.session, restartPreview: target.token }
        );
        if (!result.ok) error = result.message || 'Couldn’t restart this preview.';
      }
      await refresh();
    } catch {
      error = 'Couldn’t confirm the change. Check the service list.';
    } finally {
      busy = false;
    }
  }
</script>

{#if row}
  <ServerLogsTab
    {active}
    name={serviceLabel(row) || 'Development server'}
    {text}
    {offset}
    {restarted}
    {busy}
    error={error ?? connectionError}
    exit={exit ?? row.exit}
    port={endpoint?.port}
    open={endpoint
      ? (path) => {
          if (endpoint) void controlPreview(endpoint, 'openPreview', path);
        }
      : undefined}
    restart={modal ? undefined : () => void change('restart')}
    stop={exit || row.exit ? undefined : () => void change('stop')}
  />
{:else}
  <p role="status" class="m-auto text-small text-content-muted">
    {busy ? 'Restarting…' : 'This server log is no longer available.'}
  </p>
{/if}
