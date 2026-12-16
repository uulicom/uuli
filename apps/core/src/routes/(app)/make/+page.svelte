<script lang="ts">
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { takeMakeIdea, type MakeIdea } from '#lib/ideas/ideas.ts';
  import KeptPiece from '#lib/make/KeptPiece.svelte';
  import MakeDoor from '#lib/make/MakeDoor.svelte';
  import {
    makeLede,
    onList,
    repliesShown,
    type ChatPiece,
    type KeptPiece as Kept,
    type Replyable
  } from '#lib/make/lines.ts';
  import { api, READ_FAILED } from '#lib/api.ts';
  import Page from '#lib/ui/Page.svelte';

  /**
   * Make something: the front door to anything Uuli writes for you. Its box opens a chat, where the
   * piece comes back as a card you keep changing. The screen answers what is waiting to be written
   * (replies owed) and what is under way (pieces in a chat, pieces kept as files). `?draft=<id>`
   * opens one kept piece.
   */
  const draft = $derived(page.url.searchParams.get('draft'));

  let replies = $state<Replyable[]>([]);
  let pieces = $state<ChatPiece[]>([]);
  let kept = $state<Kept[]>([]);
  let local = $state<boolean | null>(null);
  let aiPicked = $state(true);
  let idea = $state<MakeIdea>();
  let loaded = $state(false);
  /** A read that failed: the lede says so instead of counting what it could not read. */
  let failed = $state(false);

  async function read<T>(url: string): Promise<T | null> {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`status ${r.status}`);
      return (await r.json()) as T;
    } catch (e) {
      console.error(`uuli: Make could not read ${url}`, e);
      failed = true;
      return null;
    }
  }

  onMount(async () => {
    idea = takeMakeIdea();
    const [r, p, k, where, picked] = await Promise.all([
      read<{ replyables: Replyable[] }>('/api/draft?replyable'),
      read<{ pieces: ChatPiece[] }>('/api/chats/pieces'),
      read<{ drafts: Kept[] }>('/api/draft?saved'),
      read<{ local?: boolean }>('/api/draft'),
      // Which AI answers is a convenience here: the chat says so too when none is picked.
      api.aiPicked().catch(() => true)
    ]);
    replies = r?.replyables ?? [];
    pieces = p?.pieces ?? [];
    kept = k?.drafts ?? [];
    local = typeof where?.local === 'boolean' ? where.local : null;
    aiPicked = picked;
    loaded = true;
  });

  const waiting = $derived(repliesShown(replies).filter(onList).length);
  const lede = $derived(!loaded ? '' : failed ? READ_FAILED : makeLede(waiting, pieces.length));
</script>

{#if draft}
  <Page title="Make something" width="mid">
    {#key draft}<KeptPiece id={draft} />{/key}
  </Page>
{:else}
  <Page title="Make something" {lede} width="wide">
    {#if loaded || idea}<MakeDoor {idea} {replies} {pieces} {kept} {local} {aiPicked} />{/if}
  </Page>
{/if}
