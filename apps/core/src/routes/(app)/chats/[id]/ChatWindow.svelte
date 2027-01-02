<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { messageSpelling } from '#lib/settings/spelling.svelte.ts';
  import RestoreChat from '#lib/chats/RestoreChat.svelte';
  import CommandDrawer from './CommandDrawer.svelte';
  import ChatProject from '#lib/chats/ChatProject.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import FirstChatSetup from '#lib/chats/FirstChatSetup.svelte';
  import { folders, archiveChats, unarchiveChats } from '#lib/chats/folders.svelte.ts';
  import {
    openClips,
    asksForFrames,
    includeFrames,
    FrameTimeError,
    frameLabel
  } from '#lib/chats/video-frames.ts';
  import GeneratedImages from '#lib/chats/GeneratedImages.svelte';
  import HostedVideo from '#lib/chats/HostedVideo.svelte';
  import { hostedVideos } from '#lib/chats/hosted-video.ts';
  import StreamingAnswer from '#lib/chats/StreamingAnswer.svelte';
  import AnswerText from '#lib/chats/AnswerText.svelte';
  import TextActions from '#lib/chats/TextActions.svelte';
  import PassagePills from '#lib/chats/PassagePills.svelte';
  import { withPassages, type Target } from '#lib/chats/passages.ts';
  import ChatMenu from '#lib/chats/ChatMenu.svelte';
  import ChatFind from '#lib/chats/ChatFind.svelte';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import Coordination from '#lib/chats/Coordination.svelte';
  import ChatTitle from '#lib/chats/ChatTitle.svelte';
  import DeleteWork, { deletionWork } from '#lib/chats/DeleteWork.svelte';
  import PromptNav from '#lib/chats/PromptNav.svelte';
  import ChatParticipants from '#lib/chats/ChatParticipants.svelte';
  import ChatRecipient from '#lib/chats/ChatRecipient.svelte';
  import ChatInvitation from '#lib/chats/ChatInvitation.svelte';
  import AgentEditor from '#lib/chats/AgentEditor.svelte';
  import { Participants } from '#lib/chats/participants.svelte.ts';
  import AgentInvite from '#lib/chats/AgentInvite.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import { roleLabel, agentsLink, limitedGuest } from '#lib/chats/team.ts';
  import StageHandoff from '#lib/chats/StageHandoff.svelte';
  import StageStrip from '#lib/chats/StageStrip.svelte';
  import WorkResults from '#lib/chats/WorkResults.svelte';
  import {
    groupHandoffs,
    handoffId,
    teamReviews,
    runActivityLink
  } from '#lib/chats/sidebar-runs.ts';
  import { teamNotice } from '#lib/chats/workflow-ui.ts';
  import RunAlerts from '#lib/chats/RunAlerts.svelte';
  import {
    refreshRuns,
    resourceChildren,
    runForChat,
    runsByParent,
    sidebar
  } from '#lib/chats/sidebar-runs.svelte.ts';
  import MissionControl from '#lib/chats/MissionControl.svelte';
  import TeamPanel from '#lib/chats/TeamPanel.svelte';
  import { teamDraftsKey } from '#lib/chats/team-feed.ts';
  import WatchWork from '#lib/chats/WatchWork.svelte';
  import ChatResources from '#lib/chats/ChatResources.svelte';
  import DiffWorkbench from '#lib/chats/DiffWorkbench.svelte';
  import {
    appendExcerpt,
    insertDiffComment,
    reviewKey,
    type OpenChanges
  } from '#lib/chats/diff-review.ts';
  import TerminalDrawer from '#lib/chats/TerminalDrawer.svelte';
  import WorkspaceTools from '#lib/chats/WorkspaceTools.svelte';
  import CheckoutFile from '#lib/chats/CheckoutFile.svelte';
  import PullBar from '#lib/chats/PullBar.svelte';
  import ModelPicker from '#lib/chats/ModelPicker.svelte';
  import { restoreCaret, watchComposer } from '#lib/voice/composer-dictation.ts';
  import Attachments from '#lib/chats/Attachments.svelte';
  import { checkMarkedFiles, withMarkers } from '#lib/chats/attachments.ts';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { suggestedPreference } from '#lib/settings/preferences.ts';
  import { dateWords, isDay, messageTime, longDayWords, type AgentCli } from '@uuli/contract';
  import { platform } from '#lib/platform.svelte.ts';
  import { goto, replaceState } from '$app/navigation';
  import { DropdownMenu } from 'bits-ui';
  import { page } from '$app/state';
  import { onMount, tick, untrack, setContext } from 'svelte';
  import { creationComposer, type CreationComposer } from '#lib/chats/creations.ts';
  import { sessionComposer, splitReference } from '#lib/chats/project-discovery.ts';
  import type { RevealClip } from '#lib/reveal/voice.ts';
  import { slide } from 'svelte/transition';
  import { reviewTrees } from '#lib/chats/cleanup.svelte.ts';
  import { askBeforeDelete, mayDelete, saysKept, type DeleteAsk } from '#lib/chats/delete.ts';
  import {
    answerAsking,
    chats,
    followAnswer,
    forgetNote,
    openChat,
    mountedThread,
    removeChat,
    send,
    sendNow,
    takeBackReaction,
    tryAgain,
    type Line
  } from '#lib/chats/store.svelte.ts';
  import { reportError } from '#lib/report-error.ts';
  import { MEANING } from '#lib/chats/reactions.ts';
  import {
    AI_NAME,
    activityName,
    signInMessage,
    ACTIVITY_PAGE,
    activityRows,
    liveActivityRows,
    controlApproval,
    took,
    type ActivityRow
  } from '#lib/chats/progress.ts';
  import {
    bubbleText,
    doneButton,
    heldLink,
    lineActions,
    FOLLOW_UP,
    followUpReceipts,
    threadLines,
    sentTime,
    type ThreadLine,
    refresh,
    answeringGuests,
    repeatPrompt,
    undoQueued,
    type DoneButton,
    type LineAction
  } from '#lib/chats/thread.ts';
  import { api, CORRECTION_NOT_SAVED, get, send as postChat, type Learned } from '#lib/api.ts';
  import { TOLD } from '#lib/cares/told-words.ts';
  import type { LineSaveResult } from '#lib/server/truth/chat-line-saves.ts';
  import { heldLine as heldSave } from '#lib/keepers/remember.ts';
  import { saveItem } from '#lib/keepers/nudge.ts';
  import { NO_AI, NO_AI_LINE } from '#lib/no-ai.ts';
  import Button from '#lib/ui/Button.svelte';
  import { refreshWatch, watch } from '#lib/shell/watch.svelte.ts';
  import { followTail } from '#lib/chats/follow-tail.ts';
  import { unseenPosts, atChatTail } from '#lib/chats/activity.ts';
  import ChatOffers from '#lib/chats/ChatOffers.svelte';
  import { startChat, newestChatPath, noteCard, updateReads } from '#lib/chats/store.svelte.ts';
  import PermissionCard from '#lib/chats/PermissionCard.svelte';
  import { permissionsIn, postTurn } from '#lib/chats/permissions.ts';
  import LiveReadsAsk from '#lib/chats/LiveReadsAsk.svelte';
  import LiveWritesAsk from '#lib/chats/LiveWritesAsk.svelte';
  import SaveCsv from '#lib/chats/SaveCsv.svelte';
  import FileSaving from '#lib/chats/FileSaving.svelte';
  import { draftInFile, saveReceipt } from '#lib/chats/change-head.ts';
  import { withCards, peerText } from '#lib/chats/timeline.ts';
  import ChangeSummary from '#lib/chats/ChangeSummary.svelte';
  import ReadAskCard from '#lib/chats/ReadAskCard.svelte';
  import { readAsksIn } from '#lib/chats/read-asks.ts';
  import PlanMeters from '#lib/chats/PlanMeters.svelte';
  import type { PlanUsage } from '#lib/chats/models.ts';
  import ContextMeter from '#lib/chats/ContextMeter.svelte';
  import WorkBar from '#lib/chats/WorkBar.svelte';
  import { workFor } from '#lib/chats/work.svelte.ts';
  import InstallCard from '#lib/chats/InstallCard.svelte';
  import PermitCard from '#lib/permits/PermitCard.svelte';
  import { permits, reviewTarget } from '#lib/permits/permits.svelte.ts';
  import { installs } from '#lib/chats/installs.svelte.ts';
  import RuleMade from '#lib/chats/RuleMade.svelte';
  import DraftCard from '#lib/chats/DraftCard.svelte';
  import { draftsIn, draftSlot, endsOnPiece, olderVersions } from '#lib/draft-cards.ts';
  import { QUICK_CHANGES } from '#lib/make/lines.ts';
  import CalendarCard from '#lib/chats/CalendarCard.svelte';
  import MoveTooCard from '#lib/chats/MoveTooCard.svelte';
  import ChatSignIn from '#lib/chats/ChatSignIn.svelte';
  import InterruptedAnswer from '#lib/chats/InterruptedAnswer.svelte';
  import TurnTraceLink from '#lib/chats/TurnTraceLink.svelte';
  import Asides from '#lib/chats/Asides.svelte';
  import ScamSteps from '#lib/chats/ScamSteps.svelte';
  import { scamStepsIn } from '#lib/chats/scam-steps.ts';
  import Chip from '#lib/ui/Chip.svelte';
  import type { IconName } from '#lib/ui/Icon.svelte';
  import PreviewPanel from '#lib/chats/PreviewPanel.svelte';
  import BottomPanel from '#lib/chats/BottomPanel.svelte';
  import WorkbenchFrame from '#lib/chats/WorkbenchFrame.svelte';
  import ToolbarMenu from '#lib/chats/ToolbarMenu.svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import { grid, type Tile } from '#lib/chats/multi.svelte.ts';
  import { readWorkbenchLayout, type RightTab, type ChatView } from '#lib/chats/workbench.ts';
  import CoordinationRow from './CoordinationRow.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import StillRightChip from '#lib/truth/StillRightChip.svelte';
  import { askingQuestion } from '#lib/truth/asking.ts';
  import { land, ms, settle, still } from '#lib/ui/motion.ts';
  import { answerParts, plainText, renderMarkdown } from '#lib/ui/markdown.ts';
  import { toast, toasts } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { elevenVoice } from '#lib/voice/eleven.ts';
  import { MicrophoneError } from '#lib/voice/inputs.ts';
  import { Listener, SpeechModelError } from '#lib/voice/listen.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * One chat with Uuli. Many can be going at once: each line is sent on its own, and leaving a chat
   * while Uuli is answering never stops the answer. Your lines sit at the end in a bubble; Uuli's
   * answers are reading text, with what they took folded under them. Its steps show as they
   * happen, then the answer as the AI writes it. Uuli answers one
   * turn at a time: what you send while it answers waits under
   * the thinking line. Send now restarts the reply with all queued messages.
   */
  import HostPicker from '#lib/chats/HostPicker.svelte';
  import ProjectActions from '#lib/chats/ProjectActions.svelte';
  import { library as projectLibrary, refreshProjects } from '#lib/chats/projects.svelte.ts';
  import { palette } from '#lib/shell/palette.svelte.ts';
  import type { Command } from '#lib/ui/commands.ts';
  import type { DiffPage } from '#lib/chats/diff-types.ts';
  import { linkedApp, takeRequestedPreviews } from '#lib/chats/app-preview.ts';
  import { terminalActivity } from '#lib/chats/terminal-activity.svelte.ts';
  import { resources, refresh as refreshResources } from '#lib/chats/pulls.svelte.ts';
  import { PreviewTabs, setPreviewTabs } from '#lib/chats/preview-tabs.svelte.ts';
  const previews = new PreviewTabs();
  setPreviewTabs(previews);
  function previewLinks(node: HTMLElement) {
    const open = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !event.isTrusted
      )
        return;
      const link =
        event.target instanceof Element &&
        event.target.closest<HTMLAnchorElement>('a[href]:not([data-uuli-browser]):not([download])');
      if (!link) return;
      const view = linkedApp(
        link.getAttribute('href') ?? '',
        id,
        resources.servers,
        resourceChildren(id)
      );
      if (!view) return;
      event.preventDefault();
      previews.openView(view);
    };
    node.addEventListener('click', open, true);
    return { destroy: () => node.removeEventListener('click', open, true) };
  }
  let {
    tile,
    slotIndex,
    memberThread,
    memberOf,
    focused,
    visible,
    multi,
    zoomed,
    expand,
    close,
    enter
  }: {
    tile: Tile;
    slotIndex: number;
    memberThread?: import('svelte').Snippet<[Tile]>;
    memberOf?: string;
    focused: boolean;
    visible: boolean;
    multi: boolean;
    zoomed: boolean;
    expand: () => void;
    close: (deleted?: string) => void;
    enter: () => void;
  } = $props();
  const id = $derived(tile.id);
  const uid = $props.id();
  const work = $derived(workFor(id));
  const teamDrafts = untrack(() => tile.drafts);
  setContext(teamDraftsKey, teamDrafts);
  let missionOpen = $state(false);
  let covered = $state(false);
  let projectPicker = $state<ChatProject>();
  let hosts = $state<HostPicker>();
  let viewMenu = $state(false);
  const projectId = $derived(projectLibrary.chats.find((c) => c.id === id)?.project);
  let savingPanel = $state('');
  // This chat's tool asks show here, in the chat; the layer over the screen shows the rest.
  $effect(() => {
    if (!focused) return;
    const shown = covered ? null : id;
    permits.shownIn = shown;
    return () => {
      if (permits.shownIn === shown) permits.shownIn = null;
    };
  });
  const chat = $derived(chats.list.find((c) => c.id === id));
  // Keep a blank editor alive across a long session. Start its grace period on departure.
  const placeholder = $derived(
    chat?.count === 0 && !chat.title_renamed && !chat.retained ? id : ''
  );
  $effect(() => {
    const active = placeholder;
    if (!active) return;
    const touch = () => {
      void fetch('/api/chats/' + encodeURIComponent(active), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ viewingPlaceholder: true }),
        keepalive: true
      }).catch(() => {});
    };
    touch();
    const timer = setInterval(touch, 60 * 60 * 1000);
    window.addEventListener('pagehide', touch);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', touch);
      touch();
    };
  });
  // Request history before the provider settings and the long-lived progress stream.
  // On a warm open keep displaying the cached thread during the refresh.
  const historyReady = $derived(chats.lines[id] !== undefined);
  let videoOpenedAt = $state(Date.now());
  let loadFailed = $state('');
  async function loadThread(current: string) {
    loadFailed = '';
    if (!(await openChat(current)) && id === current) loadFailed = current;
  }
  $effect(() => {
    const current = id;
    videoOpenedAt = Date.now();
    if (!current) return;
    void loadThread(current);
    return mountedThread(current);
  });

  const all = $derived(chats.lines[id] ?? []);
  const thinking = $derived(!!chats.thinking[id]);
  $effect(() => {
    previews.answering = thinking;
  });
  /**
   * What the answer being made is doing: its real steps as they happen, and the answer as the AI
   * writes it. Once the answer is in, the steps fold into one line under it.
   */
  const progress = $derived(thinking ? chats.progress[id] : undefined);
  const waiting = (l: ThreadLine) => l.queued && !progress?.followUps?.some((f) => f.line === l.id);
  const isPrompt = (l: Line) => l.role === 'you' && !l.trail?.handoff && !l.trail?.internalPrompt;
  const handoffs = $derived(groupHandoffs(all));
  const lines = $derived(
    all.filter((l) => {
      if (l.blocked) return false;
      if (l.trail?.handoff) return !handoffs.repeated.has(l.id);
      return !waiting(l) && !(l.role === 'you' && l.trail?.internalPrompt);
    })
  );
  const queued = $derived(
    all.filter((l) => waiting(l) && !l.trail?.handoff && !l.trail?.internalPrompt)
  );
  let undoing = $state(false);
  async function restoreQueued(line: Line) {
    if (undoing) return;
    const chat = id;
    undoing = true;
    try {
      const result = await undoQueued(chats, chat, line, composer);
      if (!result) {
        toast('Couldn’t undo this message. Check the queue before trying again.');
        return;
      }
      if (result.reattach) toast('Reattach the files before sending this message again.');
      await tick();
      if (chat === id) box?.focus();
    } catch {
      toast('Couldn’t confirm Undo. Check the queue before sending again.');
      void refresh(chats, chat);
    } finally {
      undoing = false;
    }
  }
  async function stopAnswer(stopLine: string) {
    const result = await runSave(
      () => postChat<{ ok: boolean }>('/api/chats/' + encodeURIComponent(id), 'POST', { stopLine }),
      toast
    );
    if (result && !result.value.ok) toast('This answer has already stopped.');
  }
  // The current turn knows which AI was asked. Between turns show the next selection.
  type Selection = { agent: AgentCli | null; privateMode: boolean };
  let selected = $state<Selection>();
  let signInId = $state<string>();
  let chatAI = $state<AgentCli>();
  let limitedChat = $state<string>();
  let plan = $state<{ chat: string; usage: PlanUsage }>();

  let savingModel = $state(false);
  let modelPicker = $state<ReturnType<typeof ModelPicker>>();
  const missingChoice = $derived(modelPicker?.missingChoice(id));
  const setup = $derived(watch.view?.chatSetup);
  const activeAsk = $derived(progress?.steps.findLast((s) => s.provider));
  const currentAI = $derived(activeAsk?.provider ?? chatAI ?? selected?.agent);
  $effect(() => {
    void id;
    let generation = 0;
    const refreshProvider = async () => {
      const version = ++generation;
      const choice = await get<Selection>('/api/agent-tools?selection').catch(() => undefined);
      if (version === generation) selected = choice;
    };
    void refreshProvider();
    window.addEventListener('focus', refreshProvider);
    return () => {
      generation++;
      window.removeEventListener('focus', refreshProvider);
    };
  });
  const lastLine = $derived(lines.findLast((l) => !l.trail?.handoff));
  const checkSet = $derived.by(() => {
    if (thinking || lastLine?.role !== 'uuli' || lastLine.failed || lastLine.trail?.stopped) return;
    const unfinished = lastLine.sets?.filter((set) =>
      set.items.some((item) => item.state !== 'applied')
    );
    if (unfinished?.length === 1 && unfinished[0].checksWaiting) return unfinished[0].id;
  });
  const liveLine = $derived(progress?.stopLine);
  let showAll = $state(false);
  const chatAsks = $derived(permits.asks.filter((a) => a.chat === id));
  const liveInstalls = $derived(
    new Set(chatAsks.flatMap((a) => (a.local?.installId ? [a.local.installId] : [])))
  );
  const controlWait = $derived(controlApproval(chatAsks));
  const activities = $derived(liveActivityRows(progress?.steps ?? [], true, controlWait));
  const liveRows = $derived(showAll ? activities : activities.slice(-ACTIVITY_PAGE));
  const messages = $derived(threadLines(lines, progress?.updates, chats.active[id]?.started));
  const receipts = $derived(followUpReceipts(lines, progress?.followUps));
  // Use stable post ids so a read live update stays read when the final answer arrives.
  const updateIds = $derived.by(() => {
    const trail = lastLine?.trail;
    const count = thinking
      ? (progress?.updates?.length ?? 0)
      : (trail?.updates?.length ?? 0) + (trail?.postIds?.length ?? 0);
    return count
      ? messages
          .filter((l) => l.post)
          .slice(-count)
          .map((l) => l.id)
      : [];
  });
  const unseen = $derived(unseenPosts(updateIds, updateReads[id]));
  const updateCount = $derived(unseen.length);
  let tail: ReturnType<typeof followTail> | undefined;
  function jumpToUpdates() {
    const posts = scroller?.querySelectorAll<HTMLElement>('[data-chat-update]');
    const first = Array.from(posts ?? []).find((p) => p.dataset.chatUpdate === unseen[0]);
    if (first) first.scrollIntoView({ block: 'start' });
    else scroller?.scrollTo({ top: scroller.scrollHeight });
    tail?.jumped();
  }
  function readTail() {
    if (
      !scroller ||
      !atChatTail(scroller) ||
      document.hidden ||
      !document.hasFocus() ||
      !focused ||
      covered ||
      chats.open !== id
    )
      return;
    const last = updateIds.at(-1);
    if (!last || !updateCount) return;
    updateReads[id] = {
      last,
      count: updateIds.length,
      started: progress?.started ?? chats.active[id]?.started
    };
  }
  $effect(() => {
    if (!scroller || !updateCount) return;
    const frame = requestAnimationFrame(readTail);
    const resize = new ResizeObserver(readTail);
    resize.observe(scroller);
    window.addEventListener('focus', readTail);
    document.addEventListener('visibilitychange', readTail);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener('focus', readTail);
      document.removeEventListener('visibilitychange', readTail);
    };
  });
  $effect(() => {
    void id;
    void liveLine;
    showAll = false;
  });
  let earlierSteps = $state<Record<string, number>>({});
  const current = $derived(liveRows.at(-1));
  // The HUD points to one decision, including when its chat is already open.
  $effect(() => {
    const request = reviewTarget.current;
    const panel = scroller;
    if (!focused || !request || request.id !== id || !panel || !historyReady) return;
    let frame = 0;
    const find = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const card = panel.querySelector<HTMLElement>(
          '[data-approval="' + CSS.escape(request.target) + '"]'
        );
        if (!card) return;
        card.scrollIntoView({ block: 'center', behavior: 'instant' });
        tail?.jumped();
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
        reviewTarget.current = undefined;
      });
    };
    const observer = new MutationObserver(find);
    observer.observe(panel, { childList: true, subtree: true });
    find();
    const timer = setTimeout(() => {
      reviewTarget.current = undefined;
    }, 3000);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  });
  const delegatedRuns = $derived(runsByParent(id));
  const teamCount = $derived(
    chat && !chat.private && !chat.archived_at && !chat.context?.startsWith('handoff:')
      ? delegatedRuns.length
      : 0
  );
  const teamDecisions = $derived(
    teamCount
      ? teamReviews(
          delegatedRuns,
          new Set(
            permits.asks.flatMap((ask) => (ask.chat && !ask.local?.workflowInput ? [ask.chat] : []))
          )
        )
      : []
  );
  let teamButton = $state<HTMLButtonElement>();

  $effect.pre(() => {
    const visible = new Set(teamCount ? delegatedRuns.map((run) => run.id) : []);
    for (const run of teamDrafts.keys()) if (!visible.has(run)) teamDrafts.delete(run);
    if (!teamCount && previews.teams && sidebar.loadedFor === id) {
      if (previews.layout.right.tab === 'teams' && previews.layout.right.secondary === 'teams')
        previews.closeRight();
      else closeTeams();
    }
  });
  function closeTeams() {
    if (!previews.teams) return;
    previews.closeTab('teams');
    teamButton?.focus({ preventScroll: true });
  }
  function watchTeam(event: MouseEvent, run: string) {
    if (
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !teamCount ||
      !delegatedRuns.some((r) => r.id === run)
    )
      return;
    event.preventDefault();
    missionOpen = false;
    previews.watchTeam(run);
  }
  async function toggleTeams() {
    if (previews.teams) return closeTeams();
    if (!teamCount) return;
    missionOpen = false;
    show('teams');
    await tick();
    previews.active.teamPanel?.focus({ preventScroll: true });
  }
  let coordination = $state<Coordination>();
  const snapshot = $derived(coordination?.snapshot());
  const inbox = $derived(snapshot?.id === id ? snapshot?.data : undefined);
  const timeline = $derived(
    withCards(
      messages,
      thinking ? chats.liveSets?.[id] : undefined,
      chatAsks,
      thinking ? progress?.decisions : undefined,
      thinking ? progress?.followUps : undefined,
      historyReady ? delegatedRuns : undefined,
      historyReady ? progress?.images : undefined,
      inbox?.items
    )
  );
  const awaitingApproval = $derived(
    chatAsks.length > 0 ||
      !!progress?.workApproval ||
      !!chats.liveSets?.[id]?.some((set) => set.items.some((item) => item.state === 'waiting'))
  );
  const waitingForSetup = $derived(chatAsks.some((ask) => ask.setup));
  /** The clock for "so far", ticking while Uuli answers. */
  let clock = $state(0);
  const elapsed = $derived(progress ? progress.ms + Math.max(0, clock - progress.heard) : 0);
  const quiet = $derived.by(() => {
    const latest = chats.active[id]?.last;
    // The sidebar snapshot can be several seconds behind the stream.
    const sinceProgress = elapsed - (progress?.lastActivity ?? progress?.ms ?? 0);
    return latest ? Math.min(sinceProgress, Date.now() - latest) : sinceProgress;
  });
  /** The answers whose steps are open. */
  let trailOpen = $state<Record<string, boolean>>({});
  /** The chat whose answer was showing as it was written: that answer is already there, so it does not rise in. */
  const written = { chat: '' };

  const workerRun = $derived(
    chat?.context?.startsWith('handoff:') && !chat.private ? runForChat(id) : undefined
  );
  const retryPending = $derived(
    workerRun?.stages.some((stage) =>
      stage.attempts.some(
        (a) => a.child === id && (a.status === 'queued' || a.status === 'running')
      )
    )
  );
  async function retryAnswer(answer: string) {
    const worker = workerRun;
    await tryAgain(id, answer);
    if (worker) void refreshRuns();
  }
  // A run-only identity is for display. It is never a saved participant or a grant.
  const temporaryId = $derived(
    chat?.context?.startsWith('handoff:') && chat.agentId?.startsWith('standin-')
      ? chat.agentId
      : undefined
  );
  const temporary = $derived.by(() => {
    if (!temporaryId || !chat || chat.private || chat.archived_at) return;
    const parent = chats.list.find((c) => 'handoff:' + c.id === chat.context);
    if (parent?.private || parent?.archived_at || (!parent && !workerRun)) return;
    const face = handoffs.recipient;
    if (face) return face.id === temporaryId ? face : undefined;
    // The sidebar can arrive before the first incoming handoff.
    const stage = workerRun?.stages.find((s) => s.children.includes(id));
    if (
      stage &&
      !stage.spec &&
      stage.icon &&
      stage.attempts.some((a) => a.child === id && a.agent === stage.agent)
    )
      return { id: temporaryId, name: stage.agent, icon: stage.icon };
  });

  let invite = $state<AgentInvite>();
  const roomContext = $derived(
    chat?.agentId && !chat.agentId.startsWith('inline-') ? 'agent:' + chat.agentId : chat?.context
  );
  const roomFolder = $derived(chat?.folder_id ?? '');
  const room = $derived(
    roomContext?.startsWith('agent:')
      ? new Participants(id, roomFolder, roomContext, teamDrafts)
      : undefined
  );
  $effect(() => {
    const current = room;
    if (!current || temporaryId) return;
    const reload = () => void current.load();
    reload();
    window.addEventListener('uuli-chat-models', reload);
    return () => window.removeEventListener('uuli-chat-models', reload);
  });
  const discussion = $derived(room ?? new Participants(id, roomFolder, '', teamDrafts));
  const specialist = $derived(room?.host);
  const members = $derived(room?.members ?? []);
  const guest = $derived(members.find((a) => a.id === room?.selected && a.id !== specialist?.id));
  const presenter = $derived(temporary ?? specialist);
  const identity = $derived(presenter ?? room?.inactive);
  const recipient = $derived(guest ?? identity);
  const invitation = $derived(room?.invitation);
  function visibleDraft(draft: string) {
    return room ? draft.replace(/(?:^|\n)@ask(?: [^\n]*)?$/, '') : draft;
  }
  const addressed = $derived(invite?.addresses().agents ?? []);
  const restrictedGuest = $derived(
    guest
      ? limitedGuest(room?.library, [guest])
      : limitedGuest(invite?.addresses().library, addressed)
  );
  async function approveGuest(always: boolean, brief: string) {
    const current = room;
    const proposal = invitation;
    if (!current || !proposal) return;
    if ((await current.request('invite', proposal.to.id, brief, always)) && current === room) {
      current.selected = '';
      box?.focus();
    }
  }
  const composer = $derived(sessionComposer(unfinished('chat:' + id)));
  const text = $derived(composer.text);
  const passages = $derived(composer.entry?.passages ?? []);
  const message = $derived(withPassages(text, passages));
  setContext<CreationComposer>(creationComposer, (chat, kind, file) => {
    if (chat !== id) return;
    if (message.trim() || composer.files.length) {
      toast('Finish your message first. Your draft is still here.');
    } else {
      composer.text =
        kind === 'team'
          ? `Propose a team to build on ${file} in this project. Have one person make changes and another review them. My goal is `
          : 'Make a different version of the draft, keeping the same title so I can compare both. ';
    }
    box?.focus();
  });
  type WorkerContext = {
    id: string;
    spec?: import('#lib/permits/types.ts').WorkerSpec;
    child: string;
    private: boolean;
    idx: number;
    chain: string[];
    stage: string;
    specialist?: string;
    agent?: string;
    cli: string;
    effort?: string;
  };
  let workerContext = $state<WorkerContext>();
  const workerSpec = $derived(
    chat?.private
      ? undefined
      : (workerRun?.stages.flatMap((s) => s.attempts).find((a) => a.child === id)?.spec ??
          (workerContext?.child === id ? workerContext.spec : undefined) ??
          (chat?.context?.startsWith('handoff:') ? handoffs.spec : undefined))
  );
  $effect(() => {
    const parent = chat?.context?.startsWith('handoff:') && chat.context.slice(8);
    const child = id;
    workerContext = undefined;
    if (!parent || chat?.private) return;
    let stale = false;
    void get<WorkerContext[]>('/api/agents?parent=' + encodeURIComponent(parent))
      .then((rows) => {
        if (!stale) workerContext = rows.find((r) => !r.private && r.child === child);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  });
  let drawer = $state<ReturnType<typeof CommandDrawer>>();
  // File errors stay with the attachment even when the user edits the message.
  const composerWarning = $derived(
    checkMarkedFiles(composer.files) ?? all.findLast((l) => l.blocked)?.failed
  );
  const queueHint = $derived(
    queued.some((l) => l.trail?.teamRun) ||
      all.find((l) => l.id === progress?.stopLine)?.trail?.teamRun
      ? 'Queue a follow-up (Enter)'
      : 'Queue a follow-up (Enter) or send now (' + platform.shortcut.label('Enter') + ')'
  );
  const sendLabel = $derived(
    addressed.length
      ? 'Send to ' + addressed.map((a) => a.name).join(', ')
      : thinking
        ? 'Send after this answer'
        : 'Send'
  );
  let content = $state<HTMLElement>();
  let scroller = $state<HTMLElement | undefined>();
  let box = $state<HTMLTextAreaElement | undefined>();
  let boxWidth = $state(0);
  let form = $state<HTMLFormElement | undefined>();
  let voicePrompt = $state(false);
  let transcript = $state('');
  let transcribing = $state(false);
  let recordingId = 0;
  let speakAloud = $state(false);
  let listening = $state(false);
  let confirming = $state(false);
  /** What the first click on Delete read of what this chat taught that Uuli holds. */
  let ask = $state<DeleteAsk | null>(null);

  let listener: Listener | null = null;

  /** Show feedback on the message that was copied. */
  let copied = $state('');
  let savingLine = $state<Record<string, boolean>>({});
  let offer = $state<{ chat: string; words: string } | null>(null);
  let edit = $state('');
  let editingNote = $state(false);
  let noteBusy = $state(false);
  let requestNo = 0;
  async function offerNote(chat: string, words: string) {
    const seq = ++requestNo;
    offer = null;
    if (!suggestedPreference(words)) return;
    const choice = await get<{ learning: string }>('/api/settings').catch(() => null);
    if (seq !== requestNo || choice?.learning !== 'ask' || chat !== id) return;
    editingNote = false;
    edit = words;
    offer = { chat, words };
  }
  async function keepPreference(line: Line) {
    if (noteBusy || !edit.trim()) return;
    const before = offer;
    noteBusy = true;
    try {
      const saved = await saveLine(id, line.id, 'savedNote', undefined, edit.trim());
      if (before === offer && saved) offer = null;
    } finally {
      noteBusy = false;
    }
  }
  /** The answer whose "That's wrong" field is open, and what is typed in it. */
  let wrong = $state('');
  let correctionField = $state<HTMLInputElement>();
  async function toggleCorrection(line: string) {
    wrong = wrong === line ? '' : line;
    await tick();
    if (wrong === line) correctionField?.focus();
  }
  const truth = $derived(unfinished('correction:' + id + ':' + wrong));
  let saving = $state(false);
  /** Answers corrected since the chat opened: their row says so. */
  let corrected = $state<string[]>([]);
  /** The Mark done a correction brought, by answer, until it is pressed and saved. */
  let offers = $state<Record<string, DoneButton>>({});
  let marking = $state(false);
  /** "Show what each chat turn saw (debug)" from Settings: each answer offers its trace. */
  let debugOn = $state(false);
  /** Covered lines the user clicked open, by key: shown until the page is left. */
  /** "Still right" chips shown under a note before "and N more" (decision 9 of round 2). */
  const STILL_SHOWN = 3;
  /** Notes whose "Still right" chips the user opened in full, by note id. */
  let stillOpen = $state<Record<string, boolean>>({});

  onMount(() => {
    // A failed read leaves the debug link off: it is a developer's view, never the answer.
    get<{ on: boolean }>('/api/chat-debug')
      .then((j) => (debugOn = j.on))
      .catch(() => {});
  });

  // Lines that are simply here when a chat opens do not play in; later ones are news.
  $effect(() => {
    void id;
    return settle(700);
  });
  /**
   * A reaction that arrives while you watch is thought about for a moment first: a small, quiet
   * turning ring, then the emoji: one picked at once reads as no thought at all. Reactions already
   * there when the chat opens just show.
   */
  const THINK_MS = 1100;
  let seenReactions = new Set<string>();
  let openedAt = 0;
  let mulling = $state<Record<string, boolean>>({});
  $effect(() => {
    void id;
    seenReactions = new Set();
    openedAt = performance.now();
  });
  $effect(() => {
    for (const l of all) {
      const k = l.key ?? l.id;
      if (!l.reaction || seenReactions.has(k)) continue;
      seenReactions.add(k);
      if (performance.now() - openedAt < 900) continue;
      mulling[k] = true;
      setTimeout(() => delete mulling[k], THINK_MS);
    }
  });

  /** The newest answer when last looked, and in which chat: a new one there has landed. */
  // Snapshot the current answer when reading is enabled. Only later replies may play.
  const newest = $derived(lines.findLast((l) => l.role === 'uuli' && !l.trail?.handoff));
  let readThrough = '';
  function toggleReading() {
    readThrough = newest?.id ?? '';
    speakAloud = !speakAloud;
    if (lastLine && !lastLine.id.startsWith('local-'))
      void noteCard(id, lastLine.id, speakAloud ? 'readingOn' : 'readingOff');
    voicePrompt = false;
  }

  // While Uuli answers, hear its steps.
  $effect(() => {
    if (!thinking || !id || !historyReady) return;
    return followAnswer(id);
  });
  $effect(() => {
    if (!thinking) return;
    clock = performance.now();
    const t = setInterval(() => (clock = performance.now()), 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    if (progress?.draft) written.chat = id;
  });
  // Follow actual layout, including late cards, image loads and composer height changes.
  $effect(() => {
    void id;
    if (!scroller || !content) return;
    tail = followTail(scroller, content);
    return () => {
      tail?.destroy();
      tail = undefined;
    };
  });

  // Wait for a reused chat's history, including a pass added since the last open.
  const passAnchor = $derived.by(() => {
    const hash = (page.shallow?.url ?? page.url).hash;
    if (!hash.startsWith('#handoff-')) return;
    for (const line of lines) {
      const card = line.trail?.handoff;
      if (
        card?.direction === 'incoming' &&
        '#' + encodeURIComponent(handoffId(card.taskId)) === hash
      )
        return handoffId(card.taskId);
    }
  });
  $effect(() => {
    const anchor = passAnchor;
    if (!anchor || !scroller) return;
    const frame = requestAnimationFrame(() => {
      scroller
        ?.querySelector<HTMLElement>('#' + CSS.escape(anchor))
        ?.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
      tail?.jumped();
    });
    return () => cancelAnimationFrame(frame);
  });

  /** An answer that was showing as it was written takes its place without rising in again. */
  function landFor(l: Line): number {
    if (written.chat === id && l.id === newest?.id) {
      written.chat = '';
      return 0;
    }
    return 380;
  }

  // The box is ready the moment a chat opens.
  $effect(() => {
    void id;
    voicePrompt = false;
    speakAloud = false;
    transcript = '';
    transcribing = false;
    listening = false;
    cancelConfirm();
    return () => {
      recordingId++;
      listener?.cancel();
      listener = null;
    };
  });

  $effect(() => {
    void id;
    const field = box;
    if (!field) return;
    const stop = watchComposer(field);
    let active = true;
    void tick().then(() => {
      if (!active || !focused || covered) return;
      field.focus({ preventScroll: true });
      restoreCaret(field);
    });
    return () => {
      active = false;
      stop();
    };
  });

  // A toast sits above the message box, so it never covers what is being typed.
  $effect(() => {
    if (!focused || covered) return;
    const el = form;
    if (!el) return;
    toasts.above = el;
    return () => {
      if (toasts.above === el) toasts.above = null;
    };
  });

  // The box grows with what is typed, up to about six lines.
  $effect(() => {
    void text;
    void composer.files.length;
    void boxWidth;
    if (!box) return;
    box.style.blockSize = 'auto';
    box.style.blockSize = `${Math.min(box.scrollHeight, 152)}px`;
  });

  const replyId = $derived(newest?.id);
  $effect(() => {
    if (!speakAloud || !replyId || replyId === readThrough) return;
    readThrough = replyId;
    const line = untrack(() => newest);
    if (!line || line.failed || !line.text.trim()) return;
    let stopped = false;
    let clip: RevealClip | null = null;
    void (async () => {
      const words = plainText(line.text);
      // The speech endpoint accepts 1,200 characters at a time.
      for (let start = 0; start < words.length && !stopped;) {
        let end = Math.min(start + 1200, words.length);
        if (end < words.length) {
          const space = words.lastIndexOf(' ', end);
          if (space > start + 600) end = space;
          else if (/[\uD800-\uDBFF]/.test(words[end - 1])) end--;
        }
        clip = await elevenVoice().prepare({
          id: line.id,
          kind: 'open',
          text: words.slice(start, end)
        });
        if (stopped) return;
        if (!clip) {
          toast('Uuli couldn’t read this answer aloud.');
          return;
        }
        await clip.play();
        start = end;
      }
    })();
    return () => {
      stopped = true;
      clip?.stop();
    };
  });

  function visibleReply(node: HTMLElement, line: Line) {
    if (
      !line.inbox_unread &&
      (!line.created_at || Date.now() - Date.parse(line.created_at) > 120000)
    )
      return;
    let visible = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function cancel() {
      clearTimeout(timer);
      timer = undefined;
    }
    function finish() {
      done = true;
      cancel();
      observer.disconnect();
      window.removeEventListener('focus', watch);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', watch);
    }
    function watch() {
      cancel();
      if (done || !focused || !visible || document.hidden || !document.hasFocus()) return;
      timer = setTimeout(() => {
        if (!focused || !visible || !document.hasFocus() || document.hidden) return;
        finish();
        void fetch('/api/remote', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-uuli-devices': '1' },
          body: JSON.stringify({ action: 'seen', replyId: line.id })
        })
          .then((response) => {
            if (response.ok) window.dispatchEvent(new Event('uuli-inbox-read'));
          })
          .catch(() => {});
      }, 900);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible =
          entry.isIntersecting &&
          entry.intersectionRect.height >= Math.min(36, entry.boundingClientRect.height);
        watch();
      },
      { threshold: [0, 0.01, 0.1, 0.5, 1] }
    );
    // A background grid card can be on screen without being the chat in use.
    $effect(() => {
      if (focused) watch();
      else cancel();
    });
    observer.observe(node);
    window.addEventListener('focus', watch);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', watch);
    return { destroy: finish };
  }
  const dailyTiming = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV === 'daily';
  function composerEvent(
    chatId: string,
    event: 'warm' | 'visible',
    timing?: { phase: string; ms: number }
  ) {
    void postChat('/api/chats/' + encodeURIComponent(chatId), 'POST', timing ?? {}, {
      'x-uuli-composer': event
    }).catch(() => {});
  }
  let warmedAt = -Infinity;
  let warmedChat = '';
  function prepareReply(event?: Event) {
    clearWarning();
    if (
      !(platform.macDesktop || (platform.os !== 'darwin' && platform.interactiveSignIn)) ||
      currentAI !== 'claude' ||
      thinking ||
      !id ||
      selected?.privateMode ||
      !((event?.target as HTMLTextAreaElement | undefined)?.value ?? text).trim()
    )
      return;
    const now = performance.now();
    if (warmedChat === id && now - warmedAt < 20000) return;
    warmedAt = now;
    warmedChat = id;
    composerEvent(id, 'warm');
  }
  type Timing = { chat: string; start: number; previous?: string; seen: Set<string> };
  let timing = $state.raw<Timing>();
  function markAfterPaint(run: Timing, phase: 'text' | 'draft' | 'complete', element: Element) {
    if (run.seen.has(phase)) return;
    run.seen.add(phase);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (run !== timing || id !== run.chat || document.hidden) return;
        if (
          !element.isConnected &&
          phase === 'text' &&
          scroller?.querySelector('[data-latest-answer] .markdown')
        ) {
          composerEvent(run.chat, 'visible', {
            phase,
            ms: Math.round(performance.now() - run.start)
          });
          return;
        }
        if (!element.isConnected) {
          run.seen.delete(phase);
          return;
        }
        composerEvent(run.chat, 'visible', {
          phase,
          ms: Math.round(performance.now() - run.start)
        });
        if (phase === 'complete') timing = undefined;
      })
    );
  }
  $effect(() => {
    const run = timing;
    if (!run) return;
    if (id !== run.chat) {
      timing = undefined;
      return;
    }
    const final = lastLine?.role === 'uuli' && lastLine.id !== run.previous ? lastLine : null;
    const element = final
      ? scroller?.querySelector('[data-latest-answer]')
      : progress?.draft?.trim()
        ? scroller?.querySelector('[data-streaming-answer]')
        : null;
    if (!element || document.hidden) return;
    if (final) {
      if (draftsIn(final.trail).length) markAfterPaint(run, 'draft', element);
      if (final.text.trim()) markAfterPaint(run, 'text', element);
      markAfterPaint(run, 'complete', element);
    } else if (element.textContent?.trim()) markAfterPaint(run, 'text', element);
  });
  function clearWarning() {
    if (all.some((l) => l.blocked)) chats.lines[id] = all.filter((l) => !l.blocked);
  }

  const clips = $derived([...openClips.values()].filter((c) => c.chat === id));
  let selectedClip = $state<{ owner: string; url: string } | undefined>();
  let sampling = $state(false);
  let checkingLogin = $state(false);
  const clipForSend = $derived(
    selectedClip?.owner === id
      ? clips.find((c) => c.url === selectedClip?.url)
      : clips.length === 1 && !composer.files.length && asksForFrames(text)
        ? clips[0]
        : undefined
  );

  /** Sends what is typed. While Uuli answers it waits its turn, unless `now`. */
  async function submit(q?: string, now = false) {
    if (chat?.archived_at) return;
    const reference = q === undefined ? composer.reference?.line : undefined;
    let files = q === undefined ? composer.files : [];
    let t = withMarkers(q ?? message, files);
    if (!t || !id || savingModel || sampling || checkingLogin) return;
    if (platform.sample) {
      toast('The garden sample keeps this as a draft until you close it.');
      return;
    }
    if (setup) {
      toast(
        setup === 'private-mode'
          ? 'Chat is off in Private mode. Your draft is still here.'
          : 'Choose an AI in Settings to send your draft.'
      );
      return;
    }
    if (discussion.busy) return;
    if (restrictedGuest && (q === undefined || guest)) {
      toast('Guest questions need full text access. Your message is still here.');
      return;
    }
    if (q === undefined && invite) {
      const targets = invite.addresses();
      if (targets.loading) {
        toast('Wait for the agent list before sending.');
        return;
      }
      if (targets.agents.length && targets.library) {
        if (files.length || clipForSend) {
          toast('Guests can answer text questions. Remove the attachments or the mentions first.');
          return;
        }
        if (t.length > 3000) {
          toast('Shorten the guest question to 3,000 characters.');
          return;
        }
        const current = discussion;
        current.library = targets.library;
        tail?.resume();
        const done = composer.submit();
        const ok = await current.request(
          'mention',
          targets.agents[0].id,
          t,
          undefined,
          targets.agents.map((a) => a.id)
        );
        done?.(ok);
        if (ok) current.selected = '';
        if (current === discussion) box?.focus();
        return;
      }
    }
    if (room && room.selected && room.selected !== room.hostId) {
      if (!guest || chat?.private) {
        toast('Review the recipient before sending.');
        return;
      }
      if (files.length || clipForSend) {
        toast('Send attachments to the main agent. Guests can answer text questions.');
        return;
      }
      if (t.length > 3000) {
        toast('Shorten the guest question to 3,000 characters.');
        return;
      }
      const current = room;
      if (q === undefined) tail?.resume();
      const done = q === undefined ? composer.submit() : undefined;
      const ok = await current.request('message', guest.id, t);
      done?.(ok);
      if (current === room) box?.focus();
      return;
    }
    if (missingChoice) {
      toast('Choose an available AI profile in the message box before sending.');
      return;
    }
    if (reference && (signInId || limitedChat === id)) {
      toast('Choose a signed-in AI with full text access to continue this session.');
      return;
    }
    if (platform.linuxDesktop && modelPicker && (!lastLine || lastLine.failed || signInId)) {
      const draft = composer;
      const picker = modelPicker;
      const target = id;
      const originalClip = clipForSend;
      checkingLogin = true;
      try {
        if (!(await picker.checkLogin())) return;
        if (
          id !== target ||
          picker !== modelPicker ||
          composer !== draft ||
          savingModel ||
          originalClip !== clipForSend ||
          (q === undefined &&
            (t !== withMarkers(message, composer.files) || guest || addressed.length))
        )
          return;
      } finally {
        checkingLogin = false;
      }
    }
    const clip = q === undefined ? clipForSend : undefined;
    if (clip) {
      const draft = composer;
      sampling = true;
      try {
        const frames = await includeFrames(clip, t, files);
        if (
          clip !== clipForSend ||
          composer !== draft ||
          id !== clip.chat ||
          t !== withMarkers(message, composer.files) ||
          savingModel
        ) {
          toast('The question or video changed. Check it and send again.');
          return;
        }
        files = frames.files;
        t = frames.text;
      } catch (error) {
        toast(
          error instanceof FrameTimeError
            ? error.message
            : 'Couldn’t read this video. Reopen the clip or turn off frames to send just your question.'
        );
        return;
      } finally {
        sampling = false;
      }
    }
    if (q === undefined) {
      selectedClip = undefined;
      tail?.resume();
    }
    if (q === undefined && reference !== composer.reference?.line) return;
    const done = q === undefined ? composer.submit() : undefined;
    if (!clip && !reference) void offerNote(id, t);
    if (reference) t += reference;
    if (dailyTiming) {
      warmedAt = -Infinity;
      timing = thinking
        ? undefined
        : { chat: id, previous: lastLine?.id, start: performance.now(), seen: new Set() };
    }
    void send(id, t, now, files).then((ok) => done?.(ok));
    box?.focus();
  }

  let textActions = $state<TextActions>();
  function showPassage(target: Target) {
    void textActions?.open(target);
  }
  const hasWorkspace = $derived(work.chat === id && !!(work.view?.session || work.view?.project));
  const changesAvailable = $derived(platform.projectDesktop && hasWorkspace);
  const reviewSpace = $derived(
    changesAvailable ? JSON.stringify([id, work.view?.session?.id, work.view?.project?.path]) : ''
  );
  const openReview: OpenChanges = (request = {}) => {
    if (!reviewSpace) return toast('Open a project to review changes.');
    show('changes');
    previews.active.review = { space: reviewSpace, request };
  };
  setContext<OpenChanges>(reviewKey, openReview);
  $effect(() => {
    for (const pane of previews.panes) {
      if (pane.review && pane.review.space !== reviewSpace) pane.review = undefined;
      if (reviewSpace && previews.view(pane) === 'changes' && !pane.review)
        pane.review = { space: reviewSpace, request: {} };
    }
  });

  setContext(insertDiffComment, async (value: string) => {
    if (tile.member) await goto('/chats/' + encodeURIComponent(id), { reset: false });
    await insertExcerpt(value);
  });
  async function insertExcerpt(value: string) {
    const current = id;
    if (covered) revealChat();
    composer.text = appendExcerpt(text, value);
    await tick();
    if (!box || id !== current) return;
    box.focus();
    box.setSelectionRange(text.length, text.length);
    box.scrollTop = box.scrollHeight;
  }
  function quoteText(value: string, comment = '') {
    composer.setPassages([...passages, { text: value, comment }]);
    box?.focus();
    clearWarning();
  }

  function typing(e: KeyboardEvent) {
    if (invite?.keydown(e)) return;
    if (drawer?.keydown(e)) return;
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (!e.repeat) submit(undefined, e.metaKey || e.ctrlKey);
  }

  async function holdStart() {
    if (listener || transcribing || transcript) return;
    const mic = new Listener(platform.os);
    listener = mic;
    try {
      await mic.start();
      if (listener !== mic) {
        mic.cancel();
        return;
      }
      listening = true;
    } catch (error) {
      mic.cancel();
      if (listener === mic) {
        listener = null;
        toast(
          error instanceof MicrophoneError ? error.message : 'Uuli couldn’t start the microphone.'
        );
      }
    }
  }

  async function holdEnd() {
    const mic = listener;
    listener = null;
    if (!mic || !listening) return mic?.cancel();
    listening = false;
    transcribing = true;
    const current = ++recordingId;
    try {
      const heard = await mic.stop();
      if (current === recordingId) transcript = heard.trim();
    } catch (error) {
      if (current === recordingId) {
        transcript = '';
        toast(
          error instanceof SpeechModelError
            ? error.message
            : 'Couldn’t transcribe this recording. Try again.'
        );
      }
    } finally {
      mic.cancel();
      if (current === recordingId) transcribing = false;
    }
  }

  function useTranscript() {
    composer.text = [text, transcript.trim()].filter(Boolean).join(' ');
    transcript = '';
    box?.focus();
  }

  /** Holding Space or Enter on the mic is the same as holding the pointer down. */
  function micKey(e: KeyboardEvent, down: boolean) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (down && !e.repeat) void holdStart();
    if (!down) void holdEnd();
  }

  async function remove() {
    const target = id;
    if (!(await reviewTrees([target], 'Delete')) || id !== target) return;
    if (!(await runSave(() => removeChat(target), toast))) return;
    if (multi) close(target);
    else await goto(newestChatPath());
  }

  function cancelConfirm() {
    confirming = false;
    ask = null;
  }

  /**
   * The first click asks what the chat taught that Uuli holds; the second deletes once that
   * read has answered. Cancel or a click elsewhere takes it back.
   */
  function askRemove() {
    if (confirming) {
      // Before cancelConfirm, which clears `ask`.
      if (!mayDelete(ask, id)) return;
      cancelConfirm();
      void remove();
      return;
    }
    confirming = true;

    const chat = id;
    ask = { chat, answer: 'asking' };
    void askBeforeDelete(chat).then((a) => {
      if (ask?.chat === a.chat) ask = a;
    });
  }

  function repeat(line: Line) {
    const guests = answeringGuests(lines, line.id);
    if (guests.length) {
      void discussion.askAgain(guests);
      return;
    }
    const answer = lines
      .slice(lines.findIndex((l) => l.id === line.id) + 1)
      .find((l) => l.role === 'uuli' && !l.trail?.handoff);
    const prompt = repeatPrompt(line, answer);
    if (!prompt.attach) {
      submit(prompt.text);
      return;
    }
    if (message.trim() || composer.files.length) {
      toast('Finish your draft first, then reattach the files to run this prompt again.');
      return;
    }
    composer.text = prompt.text;
    box?.focus();
    toast('Reattach the original files before sending this prompt again.');
  }

  async function saveLine(
    chatId: string,
    line: string,
    kind: 'savedNote' | 'savedTask',
    undo?: string,
    edit?: string,
    post?: ThreadLine['post']
  ) {
    const key = kind + line;
    if (savingLine[key]) return;
    savingLine[key] = true;
    try {
      const result = await runSave(
        () =>
          postChat<LineSaveResult>('/api/chats/' + encodeURIComponent(chatId), 'POST', {
            saveLine: { line: post?.line ?? line, update: post?.update, kind, undo, edit }
          }),
        toast
      );
      if (!result) return;
      const r = result.value;
      if (r.held) {
        toast(heldSave(r.held));
        return;
      }
      const note = kind === 'savedNote';
      if (r.already) {
        toast(note ? 'You already have this note.' : 'This task is already in Tasks.');
        return;
      }
      if (r.changed) {
        toast('This task has changed. You can review it in Tasks.');
        return;
      }
      await refresh(chats, chatId);
      if (!note) void refreshWatch();
      if (r.removed) toast(note ? 'Note removed.' : 'Task removed.');
      if (r.saved)
        toast(
          r.limit
            ? `Saved the first ${r.limit} characters ${note ? 'as a note' : 'to Tasks'}.`
            : note
              ? 'Note saved.'
              : 'Added to Tasks.',
          async () => {
            await saveLine(chatId, line, kind, r.saved, undefined, post);
          }
        );
      return !!r.saved;
    } finally {
      delete savingLine[key];
    }
  }

  let forking = $state(false);
  async function fork(line: string) {
    const choice = modelPicker?.choiceForFork();
    if (!choice || !chat || forking) return;
    forking = true;
    try {
      await startChat(
        '',
        undefined,
        { folder: chat.folder_id ?? undefined, title: 'Fork of ' + chat.title, forkLine: line },
        choice
      );
    } finally {
      forking = false;
    }
  }
  async function copy(lineId: string, t: string) {
    try {
      await navigator.clipboard.writeText(t);
    } catch {
      toast('Couldn’t copy this message.');
      return;
    }
    copied = lineId;
    setTimeout(() => copied === lineId && (copied = ''), 1600);
  }

  /**
   * "That's wrong": the user's words go to Uuli, bound by what the answer cited. When the answer
   * cited one open item and the words say it is done, the row offers Mark done for it.
   */
  async function sayWrong(lineId: string) {
    const target = id;
    const field = truth;
    const words = field.text.trim();
    if (!words) return;
    saving = true;
    try {
      const button = doneButton(await api.correct({ message: lineId, action: 'answer', words }));
      if (button) offers[lineId] = button;
      corrected = [...corrected, lineId];
      void noteCard(target, lineId, 'corrected');
      if (field.text.trim() === words) field.clear();
      if (wrong === lineId) wrong = '';
    } catch {
      toast(CORRECTION_NOT_SAVED);
    } finally {
      saving = false;
    }
  }

  /** Closes the offered item with the list's own Done: its words, its Undo. */
  async function markDone(lineId: string, button: DoneButton) {
    const view = { reload: () => {}, toast, busy: (on: boolean) => (marking = on) };
    const target = id;
    if (await saveItem(button.save, view)) {
      delete offers[lineId];
      void noteCard(target, lineId, 'completed');
    }
  }

  /** The day a "tell me about my day" chat is about, when its context names one. */
  const sourceChat = $derived(
    chat?.context?.startsWith('handoff:')
      ? chats.list.find((row) => row.id === chat?.context?.slice(8))
      : undefined
  );
  const delegated = $derived(
    chats.list.filter((row) => row.context === 'handoff:' + id && !runForChat(row.id))
  );
  const day = $derived(chat?.context?.startsWith('day:') ? chat.context.slice(4) : '');
  const SUGGEST =
    new Date().getHours() < 12
      ? ["What's on today?", 'What do I owe people?', "What's coming up this week?"]
      : ['Tell me about my day', 'What do I owe people?', "What's coming up this week?"];

  let finder = $state<ReturnType<typeof ChatFind>>();
  // "Uuli has not studied how you write" is said once a chat, under its first card written so.
  const firstUnstudied = $derived(
    lines.find((l) => l.role === 'uuli' && draftsIn(l.trail).some((d) => d.unstudied))?.id ?? null
  );
  $effect(() => {
    if (
      lastLine?.role === 'uuli' &&
      !thinking &&
      (lastLine.failed || untrack(() => watch.view?.provider))
    )
      void refreshWatch();
  });
  const requested = $derived.by(() => {
    if (lastLine?.role !== 'uuli' || lastLine.failed || thinking) return [];
    const ids = permissionsIn(lastLine.text, lastLine.trail?.permissions);
    if (lastLine.id === firstUnstudied && !ids.includes('writingStudy')) ids.push('writingStudy');
    return ids;
  });
  // A piece a later answer wrote again folds to one line, so the newest version is the one in view.
  const older = $derived(olderVersions(lines));
  // One press asks for a change to the newest piece; it is sent as the person's own line.
  const quickChanges = $derived(
    !thinking &&
      !queued.length &&
      !lastLine?.failed &&
      endsOnPiece(lines, (line, n) => !!unfinished(draftSlot(id, line, n)).entry)
  );
  const reviewable = $derived(
    !thinking &&
      !queued.length &&
      lastLine?.role === 'uuli' &&
      !lastLine.failed &&
      !lastLine.trail?.guest &&
      !lastLine.trail?.handoff &&
      (quickChanges ||
        (lastLine.text.includes('```') &&
          answerParts(lastLine.text, false).some((part) => 'page' in part || 'drawing' in part)))
  );
  let workspaceOpen = $state(false);
  let optionsOpen = $state(false);
  let workspaceTools = $state<WorkspaceTools>();
  let workBar = $state<WorkBar>();
  let terminalDrawer = $state<TerminalDrawer>();
  const terminalAvailable = $derived(
    platform.projectDesktop &&
      work.chat === id &&
      !!chat &&
      !chat.archived_at &&
      !!(work.view?.session || work.view?.project)
  );
  let projectActions = $state<ReturnType<typeof ProjectActions>>();
  let hostChoice = $state.raw<{ chat: string; alias?: string }>();
  $effect.pre(() => {
    id;
    if (!terminalAvailable) hostChoice = undefined;
  });
  const hostReady = $derived(hostChoice?.chat === id);
  const remote = $derived(terminalAvailable && hostReady && !!hostChoice?.alias);
  let permissionCard = $state<PermissionCard>();
  const cards = $derived.by(() => {
    const line = lastLine;
    const view = localProject && work.chat === id ? work.view : null;
    const session = view?.session;
    const workCount = session
      ? Number(!!session.grant && !session.requestId && session.grant.answerId === line?.id)
      : (view?.offers ?? []).filter((o) => !!o.answerId && !o.requestId && o.answerId === line?.id)
          .length;
    const folders = readAsksIn(line?.trail).filter((ask) => !ask.answer).length;
    const waiting = line
      ? installs.for(id, line.id).filter((i) => i.state === 'waiting' && !liveInstalls.has(i.id))
          .length
      : 0;
    const checks =
      line?.sets?.filter((set) => set.items.some((i) => i.state === 'waiting')).length ?? 0;
    return postTurn(
      {
        permissions: requested.length ? (permissionCard?.count() ?? requested.length) : 0,
        folders,
        installs: waiting,
        checks,
        work: workCount
      },
      thinking || line?.role !== 'uuli' || !!line.failed || !!line.trail?.stopped
    );
  });
  const localProject = $derived(
    !platform.projectDesktop ||
      (work.chat === id && !!work.view && (!terminalAvailable || (hostReady && !remote)))
  );
  const forgetPages = $derived(modelPicker?.forgetPages());
  const owners = $derived(resourceChildren(id));
  const servers = $derived(
    resources.servers.filter((s) => s.chat === id || owners?.has(s.chat)).length
  );
  const canUseTerminal = $derived(terminalAvailable && hostReady);
  const canInspect = $derived(localProject && platform.projectDesktop);
  const owns = (r: { chat: string }) => r.chat === id || !!owners?.has(r.chat);
  const hasResources = $derived(
    !!(
      servers ||
      resources.links[id]?.length ||
      resources.activity?.some(owns) ||
      resources.notices?.some(owns) ||
      terminalActivity.rows.some(owns)
    )
  );
  const views = $derived.by(() => {
    const list: ChatView[] = ['chat'];
    if (teamCount) list.push('teams');
    if (changesAvailable) list.push('changes');
    if (canInspect || previews.tabs.some((t) => !t.log) || previews.previewing)
      list.push('preview');
    if (canUseTerminal) list.push('terminal');
    if (canInspect && (terminalAvailable || hasResources)) list.push('servers', 'checks');
    return list;
  });
  const names: Record<ChatView, string> = {
    chat: 'Chat',
    teams: 'Team',
    changes: 'Changes',
    preview: 'Preview',
    terminal: 'Terminal',
    servers: 'Servers',
    checks: 'Checks'
  };
  const icons: Record<ChatView, IconName> = {
    chat: 'chat',
    teams: 'people',
    changes: 'layers',
    preview: 'eye',
    terminal: 'terminal',
    servers: 'server',
    checks: 'activity'
  };
  const right = $derived(previews.layout.right);
  const bottom = $derived(previews.layout.bottom);
  const view = $derived<ChatView>(right.open ? right.tab : bottom.open ? bottom.tab : 'chat');
  const storage = $derived(chat && !chat.archived_at ? 'uuli.workbench.chat.' + id : '');
  let restored = $state(false);
  $effect.pre(() =>
    visible && !tile.member ? previews.registerVisible(id, slotIndex) : undefined
  );
  let wasThinking = false;
  $effect(() => {
    const finished = wasThinking && !thinking;
    wasThinking = thinking;
    if (finished && focused && canInspect) void refreshResources().catch(() => {});
  });
  $effect(() => {
    if (!visible || tile.member || !canInspect || !historyReady || !chat || chat.archived_at)
      return;
    const current = focused && (page.shallow?.params?.id ?? page.params.id) === id;
    const actions = takeRequestedPreviews(id, resources, Date.now(), (key) =>
      previews.accepts(key, current)
    );
    untrack(() => {
      for (const action of actions) {
        if (action.action === 'close') previews.closeView(action.request);
        else previews.openView(action.app);
      }
    });
  });
  let lastMulti = false;

  const initial = untrack(() => tile.view);
  $effect(() => {
    if (!multi) return;
    const current = tile;
    return () => {
      const pane = previews.active;
      const tabs = pane.tabs.filter((t) => t.app || ('file' in t && t.file));
      current.saved = {
        layout: $state.snapshot(previews.layout),
        tabs,
        preview: tabs.find((t) => t.id === pane.preview)?.id ?? tabs[0]?.id ?? ''
      };
    };
  });
  function stored(key: string) {
    try {
      return key ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  }
  function revealChat() {
    previews.closeRight();
    if (multi || bottom.expanded) previews.closeBottom();
  }
  function show(tab: ChatView) {
    viewMenu = false;
    if (tab === 'chat') revealChat();
    else if (tab === 'terminal') terminalDrawer?.show();
    else if (tab === 'servers' || tab === 'checks') previews.showBottom(tab);
    else {
      if (bottom.expanded) bottom.expanded = false;
      previews.showRight(tab);
    }
  }
  function attachProject() {
    projectPicker?.chooseProject();
  }
  function ownView(tab: ChatView) {
    if (tab === 'terminal') previews.showBottom(tab);
    else show(tab);
  }
  $effect.pre(() => {
    previews.multi = multi;
    if (lastMulti === multi) return;
    lastMulti = multi;
    untrack(() => {
      if (multi) {
        if (tile.saved) {
          const { layout, tabs, preview } = tile.saved;
          previews.layout = layout;
          previews.active.tabs = tabs;
          previews.active.preview = preview;
          tile.saved = undefined;
        } else {
          revealChat();
          if (!restored) {
            right.team = tile.team;
            right.teamView = tile.teamView;
            if (initial !== 'chat') ownView(initial);
          }
        }
        restored = true;
      }
    });
  });
  $effect.pre(() => {
    if (
      multi ||
      restored ||
      !chat ||
      (!work.view && !work.failed && platform.projectDesktop) ||
      (terminalAvailable && !hostReady)
    )
      return;
    const saved = stored(storage);
    const legacy = !saved && storage && projectId ? stored('uuli.workbench.' + projectId) : null;
    const layout = readWorkbenchLayout(saved ?? legacy, saved ? 'chat' : 'project');
    if (
      (layout.right.tab === 'teams' || layout.right.secondary === 'teams') &&
      sidebar.loadedFor !== id &&
      !teamCount &&
      !right.open &&
      !bottom.open
    )
      return;
    if (!right.open && !bottom.open && storage) {
      const savedRight = layout.right;
      if (savedRight.open && !views.includes(savedRight.tab)) {
        if (savedRight.secondary && views.includes(savedRight.secondary)) {
          savedRight.tab = savedRight.secondary;
          savedRight.team = savedRight.secondaryTeam;
          savedRight.teamView = savedRight.secondaryTeamView;
          savedRight.fileWidth = savedRight.secondaryFileWidth;
        } else savedRight.open = false;
        delete savedRight.secondary;
      }
      if (!savedRight.secondary || !views.includes(savedRight.secondary)) {
        savedRight.split = 'none';
        delete savedRight.secondary;
      }
      if (layout.bottom.open && !views.includes(layout.bottom.tab)) layout.bottom.open = false;
      previews.layout = layout;
    }
    restored = true;
  });
  $effect(() => {
    tile.available = views;
    tile.view = view;
    tile.team = right.team;
    tile.teamView = right.teamView;
    if (!memberOf) grid.inspector = !multi && right.open;
  });
  $effect(() => {
    if (multi || !storage || !restored) return;
    try {
      localStorage.setItem(storage, JSON.stringify(previews.layout));
    } catch {
      /* Window only */
    }
  });
  $effect(() => {
    if (!restored || !work.view || (terminalAvailable && !hostReady)) return;
    if (bottom.open && !views.includes(bottom.tab)) previews.closeBottom();
    if (previews.reviewing && !changesAvailable) {
      if (right.tab === 'changes' && right.secondary === 'changes') previews.closeRight();
      else previews.closeTab('changes');
    }
  });
  const inspectorChoices = $derived(
    views.filter((v): v is RightTab => v === 'teams' || v === 'changes' || v === 'preview')
  );
  function shortcut(e: KeyboardEvent) {
    if (
      !focused ||
      e.repeat ||
      e.defaultPrevented ||
      e.isComposing ||
      !e.isTrusted ||
      palette.open ||
      e.altKey ||
      (platform.os === 'darwin' ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) ||
      document.querySelector('dialog[open],[aria-modal=true],[role=menu]')
    )
      return;
    if (e.code === 'Backslash' && !e.shiftKey && !multi && inspectorChoices.length)
      previews.toggleRightSplit(window.innerWidth, inspectorChoices);
    else if (e.shiftKey && e.code === 'KeyT' && teamCount) void toggleTeams();
    else if (e.shiftKey && e.code === 'KeyD' && changesAvailable) previews.toggleRight('changes');
    else if (e.shiftKey && e.code === 'KeyP' && views.includes('preview'))
      previews.toggleRight('preview');
    else return;
    e.preventDefault();
  }
  let aliases = $state.raw<string[]>([]);
  let changed = $state.raw<DiffPage>();
  let companions = $state.raw<{ id: string; name: string; files: DiffPage['files'] }[]>([]);
  function pickHost(alias?: string) {
    hosts?.show(alias);
  }
  $effect(() => {
    changed = undefined;
    aliases = [];
    companions = [];
    if (!focused || !palette.open || !terminalAvailable || !hostReady) return;
    const abort = new AbortController();
    const options = { signal: abort.signal, cache: 'no-store' as const };
    const path = '/api/chats/' + encodeURIComponent(id) + '/diffs?scope=working';
    const local = localProject;
    void fetch('/api/hosts?chat=' + encodeURIComponent(id), options)
      .then(async (r) => {
        const result = r.ok ? ((await r.json()) as { aliases: string[] }) : undefined;
        if (!abort.signal.aborted && result) aliases = result.aliases;
      })
      .catch(() => {});
    void fetch(path, options)
      .then(async (r) => {
        if (!r.ok) return;
        const result = (await r.json()) as DiffPage;
        if (abort.signal.aborted) return;
        changed = result;
        // Read approved companion lists one at a time. Stop as soon as the palette closes.
        if (local && !result.remote)
          for (const member of result.members ?? []) {
            const response = await fetch(
              path + '&member=' + encodeURIComponent(member.id),
              options
            );
            if (!response.ok) continue;
            const page = (await response.json()) as DiffPage;
            if (abort.signal.aborted) return;
            companions = [...companions, { ...member, files: page.files }];
          }
      })
      .catch(() => {});
    return () => abort.abort();
  });
  const chatCommands = $derived.by<Command[]>(() => {
    const mac = platform.os === 'darwin';
    const rows: Command[] = [];
    if (terminalAvailable && hostReady) {
      rows.push(
        {
          id: 'toggle-terminal',
          label: 'Toggle terminal',
          icon: 'terminal',
          keys: mac ? '⌘J' : 'Ctrl+J',
          run: () => {
            if (
              work.view?.session?.isolated &&
              workspaceTools &&
              !(bottom.open && bottom.tab === 'terminal')
            )
              workspaceTools.openTerminal();
            else terminalDrawer?.toggle();
          }
        },
        {
          id: 'open-diffs',
          label: 'Open Changes',
          words: 'diffs review changes',
          icon: 'layers',
          keys: mac ? '⌘⇧D' : 'Ctrl+Shift+D',
          run: () => show('changes')
        },
        {
          id: 'hosts',
          label: 'Project hosts',
          words: 'ssh tailscale remote',
          icon: 'server',
          run: () => pickHost()
        }
      );
      for (const alias of aliases)
        rows.push({
          id: 'host-' + alias,
          label: alias,
          icon: 'server',
          hint: 'Remote host',
          run: () => pickHost(alias)
        });
      if (localProject) {
        rows.push(
          {
            id: 'open-preview',
            label: 'Open preview',
            icon: 'eye',
            keys: mac ? '⌘⇧P' : 'Ctrl+Shift+P',
            run: () => show('preview')
          },
          {
            id: 'open-checks',
            label: 'Show checks & logs',
            icon: 'activity',
            run: () => show('checks')
          }
        );
        const turnId = !changed?.remote && changed?.turns[0]?.turnId;
        if (turnId)
          rows.push({
            id: 'revert-turn',
            label: 'Revert last turn',
            hint: 'Review first',
            icon: 'undo',
            run: () => openReview({ turnId, revert: true })
          });
        for (const repo of companions)
          for (const file of repo.files)
            rows.push({
              id: 'member-' + repo.id + '-' + file.path,
              icon: 'file',
              label: file.path,
              hint: repo.name,
              words: repo.name,
              run: () => openReview({ file: file.path, member: repo.id })
            });
      }
      for (const file of changed?.files ?? [])
        rows.push({
          id: 'diff-' + file.path,
          icon: 'file',
          label: file.path,
          hint: 'Changes',
          run: () => openReview({ file: file.path })
        });
    }
    for (const option of projectActions?.commands() ?? []) {
      const task = option.id.startsWith('action:');
      rows.push({
        id: 'project-' + option.id,
        label: option.name,
        hint: task
          ? (projectActions?.project()?.name ?? 'Project action')
          : option.id === 'move'
            ? 'Review first'
            : (option.hint ??
              (option.id === 'actions' ? projectActions?.project()?.name : undefined)),
        words:
          option.id === 'new-session'
            ? 'new stacked worktree branch'
            : task
              ? 'run check'
              : undefined,
        keys: option.shortcut?.replace('CmdOrCtrl', mac ? 'Cmd' : 'Ctrl'),
        icon: task ? 'play' : 'branch',
        run: () => projectActions?.run(option.id)
      });
    }
    rows.push({
      id: 'find-in-chat',
      label: 'Find in chat',
      icon: 'search',
      run: () => {
        revealChat();
        void tick().then(() => finder?.open());
      }
    });
    if (!guest && !addressed.length) rows.push(...(modelPicker?.providerCommands() ?? []));
    return rows;
  });
  $effect(() => {
    const chatId = id;
    if (!focused) return;
    palette.context = {
      chat: chatId,
      get label() {
        return chats.titles[chatId] || chat?.title || 'New chat';
      },
      get project() {
        return terminalAvailable;
      },
      get rows() {
        return chatCommands;
      }
    };
    return () => {
      if (palette.context?.chat === chatId) palette.context = undefined;
    };
  });
  // A link from Projects opens only the review for the current chat and host.
  $effect(() => {
    if (
      !focused ||
      page.params.id !== id ||
      !projectActions ||
      (!localProject && !remote) ||
      page.url.searchParams.get('projectActions') !== '1'
    )
      return;
    const url = new URL(page.url.href);
    url.searchParams.delete('projectActions');
    replaceState(url, page.state);
    untrack(() => void projectActions?.run('actions'));
  });
  const menuTools = $derived(
    chatCommands.filter(
      ({ id }) =>
        ['hosts', 'open-preview', 'open-checks'].includes(id) ||
        (id.startsWith('project-') && id !== 'project-actions')
    )
  );
  const QUIET_ACTION =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable flex h-7 items-center gap-0.75 rounded-8 px-2 font-medium';
  const MENU_ITEM =
    'flex min-h-9 items-center gap-2 rounded-8 px-2.5 py-1.5 text-start wrap-anywhere data-highlighted:bg-surface-inset data-disabled:opacity-50';
</script>

<svelte:window
  onkeydown={(e) => {
    if (!focused) return;
    shortcut(e);
    if (e.key === 'Escape') {
      if (
        previews.teams &&
        !e.defaultPrevented &&
        !e.repeat &&
        !e.isComposing &&
        !palette.open &&
        (e.target === teamButton ||
          (e.target instanceof Node && previews.active.teamPanel?.contains(e.target)) ||
          (covered && previews.view(previews.active) === 'teams')) &&
        !document.querySelector('dialog[open],[aria-modal="true"],[role="menu"]')
      ) {
        e.preventDefault();
        closeTeams();
        return;
      }
      cancelConfirm();
      voicePrompt = false;
    }
  }}
  onpointerdown={(e) => {
    if (confirming && !(e.target as Element | null)?.closest?.('[data-confirm-delete]'))
      cancelConfirm();
  }}
/>

{#snippet timestamp(l: Line)}
  {const at = $derived(sentTime(l))}
  {#if Number.isFinite(at)}
    {const when = $derived(new Date(at))}
    <time
      class="text-caption text-content-muted whitespace-nowrap tabular-nums"
      datetime={when.toISOString()}
      title={longDayWords(when)}
    >
      {messageTime(when)}
    </time>
  {/if}
{/snippet}

{#snippet deliveryStatus(delivery?: keyof typeof FOLLOW_UP)}
  {#if delivery}
    <p
      role="status"
      class="text-caption text-content-secondary flex items-start justify-end gap-1.5"
    >
      <Icon name={delivery === 'sent' ? 'check' : 'alert'} size={14} class="shrink-0" />
      {FOLLOW_UP[delivery]}
    </p>
  {/if}
{/snippet}

{#snippet decisions(receipts?: string[], actions = false)}
  <!-- Hide routine approvals and CLI reuse on older turns too. -->
  {const visible = $derived(
    actions
      ? receipts
      : receipts?.filter(
          (text) =>
            text !== 'Used the session’s saved CLI connection.' &&
            text !== 'Codex review approved an action.' &&
            text !== 'Claude review approved an action.'
        )
  )}
  {#if visible?.length}
    <ul
      class="text-small text-content-secondary flex flex-col gap-1.5"
      aria-label={actions ? 'Your actions' : 'Your permission choices'}
    >
      {#each visible as receipt}
        <li class="flex items-start gap-2">
          <span class="mt-0.5 shrink-0"><Icon name={actions ? 'check' : 'key'} size={15} /></span>
          <span class="copyable break-words">{receipt}</span>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

{#snippet keepActions(l: ThreadLine, actions: LineAction[], reply = false)}
  {const mine = $derived(l.role === 'you')}
  {const handoff = $derived(reply && invite && chat?.folder_id && !l.failed)}
  {const correct = $derived(reply && actions.includes('wrong') && !corrected.includes(l.id))}
  {#if actions.includes('copy')}
    <button type="button" class={QUIET_ACTION} onclick={() => copy(l.id, l.text)}>
      {#if copied === l.id}
        <span class="pop-in text-status-success-label flex">
          <Icon name="check" size={14} stroke={2.4} />
        </span>
        <span aria-live="polite">Copied</span>
      {:else}
        <Icon name="copy" size={14} /> Copy
      {/if}
    </button>
  {/if}
  {const canFork = $derived(
    chat &&
      !chat.private &&
      !chat.archived_at &&
      !l.failed &&
      !l.post &&
      !l.trail?.internalPrompt &&
      !l.trail?.handoff &&
      !l.id.startsWith('local-') &&
      actions.includes('copy')
  )}
  {#if canFork || actions.some((a) => a !== 'copy' && a !== 'wrong') || correct || handoff}
    {const label = $derived(
      mine ? 'More for your message' : l.post ? 'More for this update' : 'More for this reply'
    )}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        type="button"
        aria-label={label}
        title={label}
        class="pressable grid size-7 place-items-center rounded-8 text-content-secondary hover:bg-surface-card-hover data-[state=open]:bg-accent-surface"
      >
        <Icon name="dots" size={18} stroke={3} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={mine ? 'end' : 'start'}
          onCloseAutoFocus={(event) => {
            if (wrong === l.id || document.activeElement === box) event.preventDefault();
          }}
          sideOffset={4}
          collisionPadding={10}
          class="z-50 w-52 max-h-[var(--bits-dropdown-menu-content-available-height)] overflow-y-auto rounded-12 border border-border-control bg-surface-card p-1 text-small text-content-primary shadow-2"
        >
          {#if mine && drawer && !l.trail?.internalPrompt && !l.trail?.handoff}
            <DropdownMenu.Item
              class={MENU_ITEM}
              onSelect={() => void tick().then(() => drawer?.edit(l.text))}
            >
              Save as command
            </DropdownMenu.Item>
          {/if}
          {#if canFork}
            <DropdownMenu.Item
              class={MENU_ITEM}
              disabled={forking || !modelPicker?.choiceForFork()}
              onSelect={() => void fork(l.id)}
            >
              <Icon name="plus" size={16} /> Fork chat from here
            </DropdownMenu.Item>
          {/if}
          {#if actions.includes('run')}
            <DropdownMenu.Item class={MENU_ITEM} onSelect={() => repeat(l)}>
              <Icon name="refresh" size={16} /> Run again
            </DropdownMenu.Item>
          {/if}
          {#each ['savedNote', 'savedTask'] as const as kind}
            {#if actions.includes(kind)}
              {const saved = $derived(l.trail?.[kind])}
              {const note = $derived(kind === 'savedNote')}
              <DropdownMenu.Item
                class={MENU_ITEM}
                disabled={l.id.startsWith('local-') ||
                  l.post?.line === '' ||
                  savingLine[kind + l.id]}
                onSelect={() => void saveLine(id, l.id, kind, saved?.id, undefined, l.post)}
              >
                <Icon name={saved ? 'undo' : note ? 'bookmark' : 'plus'} size={16} />
                {#if saved}{note ? 'Remembered' : 'Added to Tasks'} · Undo
                {:else}{note ? 'Remember This' : 'Add to Tasks'}{/if}
              </DropdownMenu.Item>
            {/if}
          {/each}
          {#if handoff}
            <DropdownMenu.Item class={MENU_ITEM} onSelect={() => void invite?.handoff(l.text)}>
              <Icon name="flow" size={16} /> Hand off…
            </DropdownMenu.Item>
          {/if}
          {#if correct}
            <DropdownMenu.Item class={MENU_ITEM} onSelect={() => void toggleCorrection(l.id)}>
              <Icon name="pencil" size={16} /> That's wrong
            </DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  {/if}
{/snippet}

{#snippet notedLines(l: Line)}
  <!-- What Uuli kept from your line: said quietly under it, with Undo. -->
  {#each l.noted ?? [] as n (n.id)}
    {#if n.calendar}
      <!-- A change to the calendar, with Undo, or one waiting for a Yes (2026-12-08). -->
      <CalendarCard
        chat={id}
        line={l.id}
        note={{ ...n, calendar: n.calendar }}
        spaced={!!l.reaction}
      />
    {:else if n.tool && n.waiting}
      <!-- "Move this too?" after a Yes moved an event: Move or Not now (2026-12-08). -->
      <MoveTooCard chat={id} line={l.id} note={n} spaced={!!l.reaction} />
    {:else if n.tool}
      <!-- A change a list tool made to Your list, said as it stands, with the user's own words it
        rests on and its Undo. -->
      <p
        class="text-small bg-surface-card border-border-control ms-auto flex w-fit max-w-[92%] flex-wrap items-center gap-2 rounded-12 border px-3 py-2 {l.reaction
          ? 'mt-2'
          : ''}"
      >
        <span class="text-status-success-label flex">
          <Icon name="check" size={16} stroke={2.2} />
        </span>
        <span class="text-content-muted">{n.where ?? 'Tasks'}</span>
        <span aria-hidden="true" class="text-content-muted">·</span>
        <span class="text-content-primary">{n.text}</span>
        {#if n.because}
          <span class="text-content-muted">because you said: "{n.because}"</span>
        {/if}
        <span aria-hidden="true" class="text-content-muted">·</span>
        <button
          type="button"
          class="text-accent-label pressable rounded-4 hover:underline"
          aria-label="Undo: {n.text}"
          onclick={() => void forgetNote(id, l, n.id)}
        >
          Undo
        </button>
      </p>
    {:else}
      <p
        class="text-content-secondary text-small bg-surface-card border-border-subtle ms-auto flex w-fit flex-wrap items-center gap-2 rounded-12 border px-3 py-2 {l.reaction
          ? 'mt-2'
          : ''}"
      >
        <Icon name="check" size={12} stroke={2} />
        {#if n.forgot}
          <span>Forgot: {n.text}</span>
        {:else if n.replaced}
          <!-- A later word of theirs replaced it: never shown as still noted. -->
          <span>
            <span class="line-through">Noted: {n.text}</span> · Replaced by what you said later
          </span>
        {:else}
          <span>Noted: {n.text}</span>
        {/if}
        {#if n.items?.length}
          {const title = $derived(n.items.length === 1 ? n.items[0].title : undefined)}
          <!-- Names the item it closed, so a wrong one is plain to see. -->
          <span aria-hidden="true">·</span>
          <span>
            {n.items.length > 1
              ? `${n.items.length} done on your list`
              : title && !n.text.includes(title)
                ? `Done on your list: ${title}`
                : 'Done on your list'}
          </span>
        {/if}
        <span aria-hidden="true">·</span>
        <button
          type="button"
          class="text-accent-label pressable rounded-4 hover:underline"
          aria-label={n.forgot ? `Undo: Uuli remembers ${n.text}` : `Undo: Uuli forgets ${n.text}`}
          onclick={() => void forgetNote(id, l, n.id)}
        >
          Undo
        </button>
      </p>
    {/if}
    {#if n.asking?.options.length}
      {const asking = $derived(n.asking)}
      {const said = $derived(askingQuestion(asking.options.map((o) => o.ref)))}
      <!-- The note corrects something but named no line, so it asks which, never guessing by
           words: a question that says what picking does, then the few things near its words. -->
      <ActionCard
        icon="list"
        label="Choose a match"
        title={said.question}
        meta={said.does}
        class="ms-auto text-small"
      >
        <div class="flex flex-col items-stretch gap-2">
          {#each asking.options as o (o.ref)}
            <button
              type="button"
              class="border-border-control text-content-primary hover:bg-surface-card-hover pressable rounded-8 border px-3 py-2 text-start"
              title={o.label}
              onclick={() => void answerAsking(id, l, asking.claim, o.ref)}
            >
              {o.label}
            </button>
          {/each}
          <button
            type="button"
            class="text-content-muted pressable rounded-4 hover:underline"
            onclick={() => void answerAsking(id, l, asking.claim, null)}
          >
            Neither, keep it as I said it
          </button>
        </div>
      </ActionCard>
    {:else if n.picked}
      <!-- What the pick did, so the answer is seen; the note's Undo above takes it back too. -->
      <p class="text-content-muted text-caption text-end" role="status">{n.picked}</p>
    {/if}
    {#if n.stillRight?.length}
      <!-- What else Uuli holds on the same things the note fixed, by id: the user's screen only. -->
      <!-- Three at most until they ask for the rest. -->
      {const more = $derived(stillOpen[n.id] ? 0 : Math.max(0, n.stillRight.length - STILL_SHOWN))}
      <div class="flex flex-col items-end gap-1.5">
        {#each more ? n.stillRight.slice(0, STILL_SHOWN) : n.stillRight as s (s.claim)}
          <!-- Answered, the chip stays as a line saying what the answer did, with its Undo. A
               reload shows it no more: the core shows only those still asking. -->
          <StillRightChip
            onanswered={(right) => void noteCard(id, l.id, right ? 'confirmed' : 'rejected')}
            onundone={() => void noteCard(id, l.id, 'restored')}
            still={s}
            class="max-w-[34rem]"
          />
        {/each}
        {#if more}
          <button
            type="button"
            class="text-content-muted text-caption pressable rounded-4 hover:underline"
            onclick={() => (stillOpen[n.id] = true)}
          >
            and {more} more
          </button>
        {/if}
      </div>
    {/if}
  {/each}
{/snippet}

{#snippet stepRow(s: ActivityRow, live: boolean)}
  <!-- One real step of an answer: done ones with a tick, the one under way turning. -->
  <li class="flex items-start gap-2" in:land={{ duration: live ? 200 : 0 }}>
    <span class="flex h-[1.4em] w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
      {#if s.failures === s.count && s.end !== undefined}
        <Icon name="x" size={12} stroke={2.2} />
      {:else if live && s.end === undefined}
        <span
          class="border-accent/25 border-t-accent size-3 rounded-full border-[1.5px] motion-safe:animate-spin"
        ></span>
      {:else}
        <span class={live ? 'pop-in flex' : 'flex'}>
          <Icon name="check" size={12} stroke={2.2} />
        </span>
      {/if}
    </span>
    <div class="min-w-0 flex-1">
      <span class={live && s.end === undefined ? 'text-content-primary' : ''}>
        {s.count > 1 && s.failures < s.count && s.done && s.end !== undefined
          ? s.done[0].toUpperCase() + s.done.slice(1)
          : s.text}
      </span>
      {#if s.count > 1}<span
          class="text-content-muted whitespace-nowrap"
          aria-label={`${s.count} times`}
        >
          ×{s.count}
        </span>{/if}
      {#if s.count > 1 && s.failures}<span class="text-content-muted">
          · {s.failures} failed
        </span>{/if}
      {#if s.detail && (s.count === 1 || s.failed)}<span class="text-content-muted">
          {` · ${s.detail}`}
        </span>{/if}
      {#if !live && s.count === 1 && s.end !== undefined && s.end - s.at >= 1000}<span
          class="text-content-muted"
        >
          {` · ${took(s.end - s.at)}`}
        </span>{/if}
      {#if s.native?.exit !== undefined}<span class="text-content-muted">
          · Exit {s.native.exit}
        </span>{/if}
      {#if s.native?.command}<code
          class="text-caption copyable block whitespace-pre-wrap wrap-anywhere"
        >
          {s.native.command}
        </code>{/if}
      {#each s.native?.paths ?? [] as path}<code class="text-caption copyable block wrap-anywhere">
          {path}
        </code>{/each}
      {#if s.native?.output}
        <details class="mt-1">
          <summary class="text-caption cursor-pointer">Recent output</summary>
          <pre
            class="text-caption copyable bg-surface-card rounded-6 my-1 max-h-48 overflow-auto p-2 whitespace-pre-wrap wrap-anywhere">{s
              .native.output}</pre>
        </details>
      {/if}
    </div>
  </li>
{/snippet}

{#snippet reaction(l: Line)}
  <!-- Uuli's reaction on your line, picked on this computer. It sits on the bubble's
       starting corner like a friend's reaction; clicking it takes it back, and Uuli learns. -->
  {#if l.reaction && mulling[l.key ?? l.id]}
    <!-- Deciding: a small, thin, muted ring that turns, in the same spot the reaction lands. Typing
         dots would draw the eye more than the reaction does. -->
    <span
      class="pop-in bg-surface-card border-border-subtle absolute -start-4 -bottom-4 grid size-7 place-items-center rounded-full border"
      role="status"
      aria-label="Uuli is thinking about a reaction"
    >
      <span
        class="border-content-muted/25 border-t-content-muted size-3 rounded-full border-[1.5px] motion-safe:animate-spin"
      ></span>
    </span>
  {:else if l.reaction}
    <button
      type="button"
      class="slap-in pressable bg-surface-card border-border-subtle hover:bg-surface-card-hover text-body absolute -start-4 -bottom-4 grid h-7 min-w-7 place-items-center rounded-full border px-1.5 leading-none shadow-sm"
      aria-label="Uuli reacted {l.reaction}, {MEANING[l.reaction] ?? ''}. Remove reaction"
      title="Uuli: {MEANING[l.reaction] ?? l.reaction}. Click to remove reaction."
      onclick={() => void takeBackReaction(id, l)}
    >
      {l.reaction}
    </button>
  {/if}
{/snippet}

{#snippet workspaceMenu()}
  {#if work.view?.session}
    <button
      class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
      onclick={() => {
        optionsOpen = workspaceOpen = false;
        revealChat();
        workBar?.showDetails();
      }}
    >
      <Icon name="clock" size={16} />Session details
    </button>
    <button
      class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
      onclick={() => {
        optionsOpen = workspaceOpen = false;
        revealChat();
        void workBar?.endSession();
      }}
    >
      <Icon name="stop" size={16} />End session
    </button>
  {:else if workBar?.starter()}
    {const offer = $derived(workBar.starter())}
    {#if workBar.canResume()}
      <button
        class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
        onclick={() => {
          optionsOpen = workspaceOpen = false;
          workBar?.resumeAuto();
        }}
      >
        <Icon name="play" size={16} />Resume Auto · {offer?.resume}
      </button>
    {/if}
    <button
      class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
      onclick={() => {
        optionsOpen = workspaceOpen = false;
        revealChat();
        void workBar?.reviewStart();
      }}
    >
      <Icon name="plus" size={16} />{offer?.resume ? 'Review working copy' : 'Start work session'}
    </button>
    {#if offer?.mode === 'auto' && !offer.resume && offer.tips?.main && offer.tips.local && offer.tips.main !== offer.tips.local}
      <p class="px-2.5 text-caption text-content-muted">
        Auto starts from {offer.base === 'local'
          ? 'local main ' + offer.tips.local
          : 'origin/main ' + offer.tips.main}.
      </p>
    {/if}
  {/if}
  {#if projectActions}
    <button
      class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
      onclick={() => {
        optionsOpen = workspaceOpen = false;
        void projectActions?.run('actions');
      }}
    >
      <Icon name="bolt" size={16} />Project actions
    </button>
  {/if}
{/snippet}

{#snippet thread(navigation: import('svelte').Snippet)}
  <!-- The window's drag strip covers the top 40px, so the header's controls start below it. -->
  <header
    hidden={!!tile.member}
    class="chat-header shrink-0 border-border-subtle border-b px-3 text-content-secondary"
  >
    {#if memberOf}
      <a
        data-member-back
        href={'/chats/' + encodeURIComponent(memberOf)}
        aria-label="Back to parent chat"
        title="Back to parent chat"
        class="pressable inline-flex h-8 items-center gap-1.5 px-2 rounded-8 text-small font-medium bg-accent-surface shrink-0 text-accent-label hover:underline"
      >
        <Icon name="arrow-right" class="rotate-180" size={15} /><span class="label">
          Parent chat
        </span>
      </a>
    {:else if workerRun}
      {@render navigation()}
    {:else if chat?.context?.startsWith('handoff:')}
      {const context = $derived(
        workerContext?.child === id && !chat.private ? workerContext : undefined
      )}
      <nav
        aria-label="Worker navigation"
        class="flex flex-wrap justify-between gap-2 pb-2 text-small text-content-link"
      >
        {#if context?.id}
          <a
            class="pressable inline-flex h-8 items-center gap-1.5 px-2.5 rounded-8 bg-accent-surface shrink-0 text-accent-label font-semibold hover:underline"
            href={runActivityLink({ folder: chat.folder_id ?? null, id: context.id })}
          >
            <Icon name="arrow-right" class="rotate-180" size={15} />Back to team chat
          </a>
        {:else}
          <a href={'/chats/' + encodeURIComponent(chat.context.slice(8))}>← Back to parent chat</a>
        {/if}
        {#if !workerSpec && workerContext && workerContext.child === id && !chat.private}
          <span class="text-content-secondary truncate">
            Stage {workerContext.idx + 1} of {workerContext.chain.length} · {[
              workerContext.specialist ?? workerContext.stage,
              workerContext.cli,
              workerContext.effort
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        {/if}
        {#if context?.id}
          <a href={'/chats/' + encodeURIComponent(chat.context.slice(8))}>Parent chat</a>
        {:else}
          <a href={agentsLink(chat.folder_id ?? '', 'activity')}>Team activity</a>
        {/if}
      </nav>
    {/if}
    {#key id}
      <div class="chat-bar">
        {#if multi}<span
            data-tile-handle
            draggable="true"
            class="cursor-grab text-content-muted"
            title="Drag to move this view"
          >
            <Icon name="grip" size={15} />
          </span>{/if}
        <h1 class="text-reading text-content-primary flex min-w-0 items-center gap-2 font-semibold">
          {#if temporary}
            <span
              class="flex min-w-0 max-w-[50%] items-center gap-2 border-e border-border-subtle pe-2 font-sans font-normal"
            >
              <AgentFace agent={temporary} size={38} />
              <span class="min-w-0">
                <strong class="block truncate text-reading font-semibold">{temporary.name}</strong>
                <span class="block truncate text-caption text-content-secondary">
                  Temporary teammate
                </span>
              </span>
            </span>
          {:else if workerSpec}
            <span
              class="flex min-w-0 max-w-[50%] border-e border-border-subtle pe-2 font-sans font-normal"
            >
              <WorkerIdentity spec={workerSpec} size={38} header />
            </span>
          {:else if room && specialist}
            <ChatParticipants
              agents={members}
              hostCli={currentAI ?? undefined}
              edit={(agent) => {
                if (room) room.editing = agent;
              }}
              invite={invite ? () => invite?.show() : undefined}
              grants={room.grants}
              revoke={(_, to) => void room?.request('revoke', to)}
              disabled={thinking || !!room.busy}
            />
          {:else if room?.inactive}
            <span
              class="flex min-w-0 items-center gap-2 border-e border-border-subtle pe-2 font-sans font-normal"
            >
              <AgentFace agent={room.inactive} size={38} />
              <span class="min-w-0">
                <span class="block truncate text-reading font-semibold">{room.inactive.name}</span>
                <a
                  class="block truncate text-caption text-accent-label underline"
                  href="/settings#primary"
                >
                  Choose an AI
                </a>
              </span>
            </span>
          {:else if room?.retired}
            <span class="flex items-center gap-2 text-small text-content-secondary">
              <AgentFace agent={room.retired} size={32} />{room.retired.name} · Removed
            </span>
          {:else if room && !temporaryId}
            <span class="truncate text-small text-content-secondary">
              {room.unavailable ? 'Agent unavailable' : 'Loading agent…'}
            </span>
          {:else if chat?.providerMark && !chat.agentId && !roomContext?.startsWith('handoff:')}
            <ProviderMark id={chat.providerMark} size={multi ? 24 : 28} />
          {:else if multi}
            <MarkCircle size={28} label="" />
          {/if}
          <ChatTitle {id} title={chats.titles[id] || chat?.title || 'New chat'} />
          {#if chat?.private}
            <span
              class="text-content-muted shrink-0"
              role="img"
              aria-label="Private: your lists show it as {chat.title}"
              title="Private: your lists show it as {chat.title}"
            >
              <Icon name="lock" size={15} />
            </span>
          {/if}
        </h1>
        {#if chat && !chat.archived_at && !roomContext?.startsWith('handoff:') && localProject}
          <ChatProject bind:this={projectPicker} chat={id} />
          {#if hasWorkspace || projectId}
            <div class="workspace-pill">
              {#key work.view?.session?.id}
                <WorkspaceTools
                  bind:this={workspaceTools}
                  project={projectLibrary.projects.find((project) => project.id === projectId)
                    ?.name ??
                    projectActions?.project()?.name ??
                    work.view?.project?.shown}
                  compact={multi}
                  switchProject={attachProject}
                  chat={id}
                  session={work.view?.session}
                  fallback={work.view?.project?.preferredBranch}
                  soon={workBar?.expiresSoon()}
                  toggleTerminal={() => terminalDrawer?.toggle()}
                  bind:openMenu={workspaceOpen}
                >
                  {@render workspaceMenu()}
                  {#if hosts}<button
                      class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
                      onclick={() => {
                        optionsOpen = workspaceOpen = false;
                        pickHost();
                      }}
                    >
                      <Icon name="server" size={16} />Project hosts
                    </button>{/if}
                </WorkspaceTools>
              {/key}
            </div>
          {:else if multi}
            <button
              class="workspace-pill pressable gap-1 h-8 px-2 text-small hover:bg-accent-surface"
              aria-label="Attach project"
              onclick={attachProject}
            >
              <Icon name="folder-plus" size={15} /><span class="truncate">Project</span>
              <Icon name="chevron-down" size={13} />
            </button>
          {/if}
        {/if}
        {#if terminalAvailable}
          <HostPicker
            bind:this={hosts}
            chat={id}
            compact
            onhost={(h) => (hostChoice = { chat: id, alias: h?.alias })}
          />
        {/if}
        {#if platform.projectDesktop && chat && !chat.archived_at}
          <ProjectActions
            bind:this={projectActions}
            shortcuts={focused}
            chat={id}
            session={work.chat === id ? (work.view?.session?.id ?? '') : ''}
            local={localProject}
            remote={hostReady ? hostChoice?.alias : undefined}
            onhosts={terminalAvailable ? () => pickHost() : undefined}
            onrun={async (action) => {
              const target = terminalDrawer;
              if (!target || !localProject) throw Error();
              await target.runAction(action);
              if (target === terminalDrawer && localProject) {
                previews.showBottom('terminal');
              }
            }}
            onchanges={() => openReview()}
            onrefresh={() => void work.load(id)}
          />
        {/if}
        <div class="ms-auto flex shrink-0 items-center gap-0.5 text-small">
          {#if multi}
            <ToolbarMenu
              label={'View · ' + names[view]}
              bind:open={viewMenu}
              class="h-7 gap-1 rounded-8 bg-accent-surface px-2 text-accent-label"
              width="w-44"
            >
              {#snippet trigger()}<Icon name={icons[view]} size={15} /><span class="view-label">
                  {names[view]}
                </span><Icon name="chevron-down" size={13} />{/snippet}
              {#each views as option}
                <button
                  class={MENU_ITEM + ' w-full hover:bg-surface-inset'}
                  aria-pressed={option === view}
                  onclick={() => show(option)}
                >
                  <Icon name={icons[option]} size={16} />{names[option]}
                  {#if option === view}<Icon name="check" class="ms-auto" size={15} />{/if}
                </button>
              {/each}
            </ToolbarMenu>
            <button
              class="bench-tab"
              aria-label={zoomed ? 'Restore grid' : 'Expand chat'}
              title={zoomed ? 'Restore grid' : 'Expand chat'}
              onclick={expand}
            >
              <Icon name={zoomed ? 'dock-small' : 'dock-full'} size={15} />
            </button>
            <button
              class="bench-tab"
              aria-label="Remove from grid"
              title="Remove from grid"
              onclick={() => close()}
            >
              <Icon name="x" size={16} />
            </button>
          {:else}
            {#if teamCount}
              {const needs = $derived(teamDecisions.length > 0)}
              {const running = $derived(
                delegatedRuns.filter((r) => r.runstate === 'running').length
              )}
              <button
                class="bench-tab"
                bind:this={teamButton}
                aria-label="Teams"
                aria-expanded={previews.teams}
                aria-controls={previews.teams
                  ? uid + (right.tab === 'teams' ? '-teams' : '-teams-second')
                  : undefined}
                title="Team · Shift + {platform.shortcut.label('T')}"
                onclick={toggleTeams}
              >
                <Icon name="people" size={16} /><span class="label">Team</span>
                <span class={['badge', { 'text-status-caution-label': needs }]}>
                  {needs ? 'Needs input' : running ? running + '/' + teamCount : teamCount}
                </span>
              </button>
            {/if}
            {#if canUseTerminal}
              <button
                class="bench-tab"
                aria-label="Changes"
                title="Changes · Shift + {platform.shortcut.label('D')}"
                aria-expanded={previews.reviewing}
                onclick={() => previews.toggleRight('changes')}
              >
                <Icon name="layers" size={16} /><span class="label">Changes</span>
                {#if work.view?.session?.files.length}<span class="badge">
                    {work.view.session.files.length}
                  </span>{/if}
              </button>
            {/if}
            {#if previews.tabs.some((t) => !t.log)}
              <button
                class="bench-tab"
                aria-expanded={previews.previewing}
                title="Preview"
                aria-label="Preview"
                onclick={() => previews.toggleRight('preview')}
              >
                <Icon name="eye" size={16} />
              </button>
            {/if}
            {#if canUseTerminal}
              <button
                class="bench-tab"
                aria-label="Terminal"
                title="Terminal · {platform.shortcut.label('J')}"
                aria-expanded={bottom.open && bottom.tab === 'terminal'}
                onclick={() => terminalDrawer?.toggle()}
              >
                <Icon name="terminal" size={16} /><span class="label">Terminal</span>
              </button>
            {/if}
            {#if views.includes('servers')}
              <button
                class="bench-tab"
                aria-label="Servers"
                title="Servers"
                aria-expanded={bottom.open && bottom.tab === 'servers'}
                onclick={() => previews.toggleBottom('servers')}
              >
                <Icon name="server" size={16} /><span class="label">Servers</span>
                {#if servers}<span
                    class="size-1.5 rounded-full bg-status-success-label"
                    title={servers + (servers === 1 ? ' running server' : ' running servers')}
                  ></span>{/if}
              </button>
            {/if}
            <button
              class="bench-tab"
              title="Multi Chat · Shift + {platform.shortcut.label('M')}"
              aria-label="Multi Chat"
              onclick={enter}
            >
              <Icon name="grid-four" size={16} /><span class="label">Multi Chat</span>
            </button>
          {/if}
        </div>
        <div class="more flex items-center">
          {#if workerRun && !workerRun.finished}<RunAlerts ticket={workerRun} />{/if}
          <ChatMenu
            bind:open={optionsOpen}
            attach={projectPicker && !hasWorkspace && !projectId ? attachProject : undefined}
            {forgetPages}
            tools={menuTools}
            coordination={inbox ? () => coordination?.settings() : undefined}
            extra={workspaceMenu}
            preview={!terminalAvailable && canInspect ? () => show('preview') : undefined}
            servers={views.includes('servers') ? () => show('servers') : undefined}
            archived={!!chat?.archived_at}
            archive={chat
              ? () => (chat?.archived_at ? unarchiveChats([id]) : archiveChats([id]))
              : undefined}
            find={() => finder?.open()}
            saving={savingPanel === id}
            save={() => {
              revealChat();
              savingPanel = savingPanel === id ? '' : id;
            }}
            speaking={speakAloud}
            read={() => {
              if (speakAloud) toggleReading();
              else voicePrompt = !voicePrompt;
            }}
            remove={() => {
              revealChat();
              if (!confirming) askRemove();
            }}
            source={sourceChat?.id}
            task={chat?.context?.startsWith('task:') ? chat.context.slice(5) : undefined}
          />
        </div>
      </div>
    {/key}
  </header>
  {#key id}{#if id}<Coordination bind:this={coordination} {id} />{/if}{/key}
  {#snippet pieceActions()}
    <div
      class="settle-in mx-auto mb-2 flex w-full max-w-[44rem] flex-wrap gap-2"
      role="group"
      aria-label="Change the piece"
    >
      {#each QUICK_CHANGES as change (change)}
        <Chip onclick={() => submit(change)}>{change}</Chip>
      {/each}
    </div>
  {/snippet}
  <WorkbenchFrame
    {previews}
    {multi}
    bind:covered
    member={!!tile.member}
    hasTeams={!!teamCount}
    hasChanges={changesAvailable}
    local={canInspect}
    terminal={canUseTerminal}
    {servers}
    count={work.view?.session?.files.length}
    openTerminal={() => terminalDrawer?.show()}
  >
    {#snippet teams(pane)}
      {#if teamCount}
        <section
          data-team-inspector
          bind:this={pane.teamPanel}
          id={uid + (pane === previews.panes[0] ? '-teams' : '-teams-second')}
          aria-label="Teams in this chat"
          tabindex="-1"
          class="absolute inset-0 min-h-0 min-w-0 overflow-hidden bg-surface-page"
        >
          <TeamPanel
            parent={id}
            secondary={pane === previews.panes[1]}
            runs={delegatedRuns}
            close={() => {
              previews.closePane(pane);
              teamButton?.focus({ preventScroll: true });
            }}
          />
        </section>
      {/if}
    {/snippet}
    {#snippet changes(pane)}
      {const review = $derived(pane.review)}
      {#if review && review.space === reviewSpace}
        {#key review.space}
          <DiffWorkbench
            chat={id}
            commit={workBar?.commitProps()}
            request={review.request}
            completed={thinking ? null : (lastLine?.id ?? '')}
            secondary={pane === previews.panes[1]}
            active={previews.view(pane) === 'changes'}
            oninsert={insertExcerpt}
            onchange={() => void work.load(id)}
          >
            {#snippet header()}
              {#if localProject && (platform.macDesktop || platform.projectCommands)}<PullBar
                  chat={id}
                  branch={work.chat === id && work.view?.session?.isolated
                    ? work.view.session.branch
                    : undefined}
                  requestNewWorktree={() => workBar?.requestNewWorktree()}
                />{/if}
              {#if quickChanges}{@render pieceActions()}{/if}
            {/snippet}
          </DiffWorkbench>
        {/key}
      {/if}
    {/snippet}
    {#snippet preview(pane)}
      {#if visible}
        <svelte:boundary onerror={(error) => reportError(error, 'the page')}>
          <PreviewPanel previews={pane} chat={id} {owners} local={localProject} />
          {#snippet failed(_, reset)}
            <div
              role="alert"
              class="grid h-full place-content-center justify-items-center gap-3 p-4 text-small text-content-secondary"
            >
              <strong class="text-content-primary">This preview couldn’t load</strong>
              <div class="flex gap-2">
                <Button size="sm" onclick={reset}>Retry preview</Button>
                <Button size="sm" variant="secondary" onclick={() => previews.closePane(pane)}>
                  Close preview
                </Button>
              </div>
            </div>
          {/snippet}
        </svelte:boundary>
      {/if}
    {/snippet}
    {#snippet utilities()}
      <BottomPanel chat={id} {owners} local={localProject} outputs={terminalDrawer?.outputs()}>
        {#if platform.projectDesktop}
          <ChatResources
            chat={id}
            owners={resourceChildren(id)}
            showTerminals={focused && page.url.searchParams.get('runningTerminals') === '1'}
            onshow={() => {
              const url = new URL(page.url.href);
              url.searchParams.delete('runningTerminals');
              replaceState(url, page.state);
            }}
            local={localProject && !!(platform.macDesktop || platform.projectCommands)}
            inspectTerminal={terminalDrawer ? (tab) => terminalDrawer?.inspect(tab) : undefined}
            removed={(tab) => terminalDrawer?.forget(tab)}
          />
        {/if}
      </BottomPanel>
      {#if terminalAvailable && hostReady}
        {#key id + ':' + (work.view?.session?.id ?? work.view?.project?.path)}
          <TerminalDrawer
            bind:this={terminalDrawer}
            chat={id}
            session={work.view?.session?.id ?? ''}
            shown={visible && bottom.open && bottom.tab === 'terminal'}
            shortcuts={focused && (!multi || (page.shallow?.params?.id ?? page.params.id) === id)}
            onvisibility={(open) => {
              if (open) {
                previews.showBottom('terminal');
              } else if (bottom.tab === 'terminal') previews.closeBottom();
            }}
            openPreferred={work.view?.session?.isolated ? workspaceTools?.openTerminal : undefined}
            onFresh={async (project) => {
              const target = id;
              revealChat();
              await tick();
              if (workBar && target === id) await workBar.reviewFresh(project);
            }}
            onInsert={insertExcerpt}
          />
        {/key}
      {/if}
    {/snippet}
    {#if tile.member && memberThread}
      <div class="min-h-0 min-w-0 flex-1" data-member-window>
        {@render memberThread(tile.member)}
      </div>
    {/if}
    <div
      hidden={!!tile.member}
      class={[
        'relative flex flex-1 min-w-0 min-h-0 flex-col [container-type:size]',
        { invisible: covered, 'beside-team': previews.teams }
      ]}
      inert={covered}
      data-chat-thread
      data-multi={multi ? '' : undefined}
    >
      {#key id}
        <ChatFind
          shortcuts={focused}
          bind:this={finder}
          view={scroller}
          jumped={() => tail?.jumped()}
        />
      {/key}
      {#if delegated.length || (delegatedRuns.length && !teamCount && !previews.teams)}
        {#key id}
          <div class="mission-panel mx-auto w-full max-w-[44rem] px-4 py-2 text-small">
            <details bind:open={missionOpen}>
              <summary class="cursor-pointer text-content-secondary">
                Mission Control ·
                {#if delegatedRuns.length && !previews.teams}{delegatedRuns.length}
                  {delegatedRuns.length === 1 ? 'run' : 'runs'}{/if}
                {#if delegated.length}{delegatedRuns.length && !previews.teams
                    ? ' · '
                    : ''}{delegated.length}
                  {delegated.length === 1 ? 'chat' : 'chats'}{/if}
                started here
              </summary>
              {#if missionOpen && !previews.teams}
                <div class="max-h-64 overflow-auto">
                  <MissionControl parent={id} folder={chat?.folder_id ?? ''} {watchTeam} />
                </div>
              {/if}
              <div class="flex flex-wrap gap-x-4 gap-y-2 pt-2 max-h-32 overflow-y-auto">
                {#each delegated as child (child.id)}
                  <a
                    class="pressable text-accent-label font-semibold wrap-anywhere"
                    href={'/chats/' + encodeURIComponent(child.id)}
                  >
                    {child.title}
                  </a>
                {/each}
              </div>
            </details>
          </div>
        {/key}
      {/if}
      {#if savingPanel === id}
        <div class="mx-auto my-2 max-h-[40vh] w-full max-w-[44rem] overflow-auto px-4">
          {#key id}<FileSaving chat={id} />{/key}
        </div>
      {/if}
      {#if confirming}
        {const work = $derived(deletionWork([id]))}
        <div data-confirm-delete class="mx-auto my-2 w-full max-w-[44rem] px-4">
          <ActionCard
            icon="trash"
            tone="danger"
            busy={ask?.answer === 'asking'}
            label="Delete chat"
            title={`Delete “${chats.titles[id] || chat?.title || 'this chat'}”?`}
            meta={ask?.answer === 'asking'
              ? 'Checking saved notes…'
              : saysKept(ask, id)
                ? 'The conversation will be deleted. What Uuli learned stays in What matters.'
                : 'This removes the conversation. You can’t undo this.'}
          >
            {#if work}<DeleteWork {work} />{/if}
            <div class="action-footer">
              <Button variant="secondary" onclick={cancelConfirm}>Cancel</Button>
              <Button
                variant="danger"
                class="text-status-danger-label! bg-status-danger-surface!"
                disabled={!mayDelete(ask, id)}
                onclick={askRemove}
              >
                {work ? 'Stop work and delete' : 'Delete chat'}
              </Button>
            </div>
          </ActionCard>
        </div>
      {:else if voicePrompt}
        <ActionCard
          class="mx-auto my-2 w-full max-w-[44rem]"
          icon="speaker"
          label="This conversation"
          title="Read new replies aloud?"
          meta="Uuli uses the voice in Settings. If you chose ElevenLabs, it receives the words to speak."
        >
          <div class="action-footer">
            <Button onclick={toggleReading}>Turn on reading</Button><Button
              variant="quiet"
              onclick={() => (voicePrompt = false)}
            >
              Not now
            </Button>
          </div>
        </ActionCard>
      {/if}

      <div
        bind:this={scroller}
        {@attach fromAction(previewLinks)}
        onscroll={readTail}
        class={[
          'chat-lines min-h-0 flex-1 overflow-y-auto px-11 py-6 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]',
          { 'has-prompts': lines.some(isPrompt) }
        ]}
      >
        {#if lines.some(isPrompt)}{#key id}<PromptNav
              view={scroller}
              {content}
              {box}
              jumped={() => tail?.jumped()}
            />{/key}{/if}
        <div
          bind:this={content}
          class="chat-messages @container mx-auto flex min-h-full max-w-[44rem] flex-col gap-5"
        >
          {#each timeline as l (l.key ?? l.id)}
            <!-- One line that cannot be shown never takes the chat with it: it shows plainly, and the
             error goes to the server's log. -->
            <svelte:boundary onerror={(e) => reportError(e, 'a chat line')}>
              {#if 'exchange' in l}
                {const item = $derived(l.exchange)}
                {const pending = $derived(item.state === 'pending' && item.source)}
                {const act = $derived((decision: string) =>
                  coordination?.decide(item.id, decision)
                )}
                {const status = $derived(
                  {
                    pending: 'Permission needed',
                    ready: 'Approved · Waiting for a message',
                    queued: 'Queued',
                    answering: 'Awaiting reply',
                    returning: 'Reply received',
                    done: 'Completed',
                    failed: item.signIn
                      ? AI_NAME[item.signIn.cli] + ' sign-in interrupted delivery'
                      : 'Delivery interrupted',
                    stopped: 'Stopped',
                    denied: 'Declined'
                  }[item.state]
                )}
                {const peer = $derived(
                  (item.source ? 'To ' + item.to : 'From ' + item.from).split(' · ')[0]
                )}
                <CoordinationRow
                  compact={item.state !== 'pending' && item.state !== 'failed'}
                  label={status + ' · ' + peer}
                  preview={item.reply || item.update || ''}
                >
                  <ActionCard
                    icon="chat"
                    approval={pending}
                    label={status}
                    title={pending
                      ? (item.message ? 'Share this with ' : 'Allow a future message to ') +
                        item.to +
                        '?'
                      : item.source
                        ? 'To ' + item.to
                        : 'From ' + item.from}
                    meta={item.purpose}
                    tone={pending
                      ? 'review'
                      : item.state === 'failed'
                        ? 'danger'
                        : item.state === 'done'
                          ? 'done'
                          : 'neutral'}
                  >
                    {#if item.message}<p class="whitespace-pre-wrap wrap-anywhere text-small">
                        <bdi>{item.message}</bdi>
                      </p>{/if}
                    {#if item.reply}<p class="whitespace-pre-wrap wrap-anywhere text-small">
                        <strong>Reply from {item.to}</strong>
                        {item.reply}
                      </p>{/if}
                    {#if item.update}<p class="whitespace-pre-wrap wrap-anywhere text-small">
                        {item.update}
                      </p>{/if}
                    {#if pending}
                      <p class="text-small text-content-secondary">
                        Allow once includes one reply. Ongoing lets this chat send future messages
                        for this purpose until you revoke access in Chat options. Each AI can read
                        its own last 24 lines and approved project context.
                      </p>
                    {:else if item.progress && ['ready', 'answering', 'returning', 'failed'].includes(item.state)}<p
                        role="status"
                      >
                        {item.progress}
                      </p>{/if}
                    {#if item.signIn}
                      {#if item.signIn.notice}
                        <ChatSignIn {...item.signIn} />
                      {:else}
                        <a
                          class="text-content-link underline underline-offset-2"
                          href="/settings#primary"
                        >
                          Check {AI_NAME[item.signIn.cli]} sign-in in Settings
                        </a>
                      {/if}
                    {/if}
                    {#if pending || ['ready', 'queued', 'answering', 'returning', 'failed'].includes(item.state)}
                      <fieldset class="flex flex-wrap gap-2" disabled={snapshot?.busy}>
                        {#if pending}
                          <Button size="sm" onclick={() => act('once')}>Allow once</Button>
                          <Button size="sm" variant="secondary" onclick={() => act('ongoing')}>
                            Allow ongoing
                          </Button>
                          <Button size="sm" variant="quiet" onclick={() => act('deny')}>
                            Deny
                          </Button>
                        {:else}
                          {#if item.source && item.state === 'failed'}<Button
                              size="sm"
                              onclick={() => act('retry')}
                            >
                              Retry failed step
                            </Button>{/if}
                          <Button size="sm" variant="quiet" onclick={() => act('stop')}>
                            Stop
                          </Button>
                        {/if}
                      </fieldset>
                    {/if}
                  </ActionCard>
                </CoordinationRow>
              {:else if 'role' in l && l.id.startsWith('peer:')}
                {const parts = $derived(peerText(l.text).split('\n'))}
                {const body = $derived(parts.slice(1).join('\n'))}
                <CoordinationRow
                  label={parts[0].split(' · ')[0]}
                  preview={body.split('\n\nReply\n').at(-1) ?? ''}
                >
                  <ActionCard icon="chat" tone="done" label="Chat coordination" title={parts[0]}>
                    <p class="whitespace-pre-wrap wrap-anywhere text-small">
                      {body}
                    </p>
                  </ActionCard>
                </CoordinationRow>
              {:else if 'image' in l}
                <GeneratedImages chat={id} images={[l.image]} />
              {:else if 'decision' in l}
                <div
                  class="permission-receipt empty:hidden [&+.permission-receipt]:-mt-3.5"
                  aria-live="polite"
                >
                  {@render decisions([l.decision.text])}
                </div>
              {:else if 'workflow' in l}
                <WatchWork run={l.workflow} {watchTeam} />
              {:else if 'action' in l}
                {@render decisions([l.action], true)}
              {:else if 'delivery' in l}
                {@render deliveryStatus(l.delivery)}
              {:else if 'change' in l}
                <ChangeSummary
                  reviewable={hasWorkspace}
                  sets={[l.change]}
                  chat={id}
                  drafts={draftsIn(l.trail)}
                  latest={cards.canContinue && l.change.id === checkSet}
                />
              {:else if 'permit' in l}
                <div
                  data-approval={l.id}
                  tabindex="-1"
                  class="max-w-[85%] rounded-16"
                  in:land={{ duration: 200 }}
                >
                  <PermitCard ask={l.permit} />
                </div>
              {:else if l.post}
                {const author = $derived(
                  presenter?.name ?? activityName(l.post.provider, l.post.acpName)
                )}
                <article
                  data-chat-update={l.id}
                  class="flex min-w-0 scroll-mt-4 flex-col gap-1.5"
                  aria-label={author + ' update'}
                >
                  <header
                    class="text-caption text-content-muted flex flex-wrap items-center gap-1.5"
                  >
                    {#if presenter}<AgentFace agent={presenter} size={22} />{/if}
                    <span class="text-accent-label font-semibold">
                      {author}
                    </span>
                    <span>Update</span>
                    <span aria-hidden="true">·</span>
                    {#if Number.isFinite(sentTime(l))}{@render timestamp(l)}{:else}{took(l.post.at)} in{/if}
                  </header>
                  <div
                    data-answer-line={l.post.answer ?? ''}
                    data-find-text
                    class="markdown text-reading copyable break-words"
                  >
                    {@html renderMarkdown(l.text)}
                  </div>
                  <div class="-ms-2 flex flex-wrap items-center gap-0.5">
                    {@render keepActions(l, lineActions(l))}
                  </div>
                </article>
              {:else if l.trail?.handoff}
                <StageHandoff
                  handoff={l.trail.handoff}
                  updates={handoffs.updates.get(l.id)}
                  runs={workerRun ? runsByParent(workerRun.parent) : []}
                />
              {:else if l.role === 'you'}
                {const delivery = $derived(receipts.delivery.get(l.id))}
                {const link = $derived(splitReference(bubbleText(l)))}
                <div
                  data-prompt
                  class="group ms-auto flex max-w-[85%] flex-col items-end gap-1"
                  in:land={{ duration: 200 }}
                >
                  {#if l.attachedImages?.length}
                    <GeneratedImages chat={id} images={l.attachedImages} attached />
                  {/if}
                  <div class="relative">
                    <p
                      data-find-text
                      class="copyable bg-surface-inset text-reading rounded-14 rounded-ee-4 px-3.5 py-2 break-words whitespace-pre-wrap"
                    >
                      <span class="sr-only">You: </span>{link?.body ?? bubbleText(l)}
                      {#if link}<span
                          class="block pt-1 text-caption text-content-secondary"
                          title={link.line.trim()}
                        >
                          {link.provider} session
                        </span>{/if}
                    </p>
                    {@render reaction(l)}
                  </div>
                  {@render notedLines(l)}
                  {#if offer?.chat === id && !l.failed && l.text === offer.words && !l.noted?.length && lines.findLast(isPrompt) === l && !l.trail?.savedNote}
                    <ActionCard
                      icon="memory"
                      busy={noteBusy}
                      label="Suggested memory"
                      title="Remember this preference?"
                      class="text-small mt-1"
                    >
                      {#if editingNote}
                        <input
                          class="field w-full px-2 py-1"
                          aria-label="Note to remember"
                          maxlength={200}
                          bind:value={edit}
                        />
                      {:else}<p class="action-detail text-content-secondary">{edit}</p>{/if}
                      <p class="text-content-muted">
                        Saved notes can inform answers to connected AI apps.
                      </p>
                      <div class="action-footer">
                        <button
                          class="action-primary pressable"
                          disabled={noteBusy || !edit.trim()}
                          onclick={() => keepPreference(l)}
                        >
                          Save note
                        </button>
                        {#if !editingNote}<button
                            disabled={noteBusy}
                            onclick={() => (editingNote = true)}
                          >
                            Edit
                          </button>{/if}
                        <button disabled={noteBusy} onclick={() => (offer = null)}>Skip</button>
                      </div>
                    </ActionCard>
                  {/if}
                  <!-- Leave room below the reaction badge on a short prompt. -->
                  <div
                    class="relative -me-2 flex flex-wrap justify-end items-center gap-0.5 {l.reaction &&
                    !l.noted?.length
                      ? 'mt-3'
                      : ''}"
                  >
                    <span class="me-2">{@render timestamp(l)}</span>
                    {@render keepActions(l, lineActions(l))}
                  </div>
                  {@render deliveryStatus(delivery)}
                </div>
                {#if l.failed}
                  <p class="text-status-danger-label text-small ms-auto -mt-3.5" role="status">
                    {l.failed}
                  </p>
                {/if}
                {@render decisions(
                  l.trail?.cardActions?.filter((a) => a.at === undefined).map((a) => a.text),
                  true
                )}
              {:else}
                {const held = $derived(heldLink(l.held))}
                {const actions = $derived(lineActions(l))}
                {@render decisions(
                  receipts.decisions.get(l.id) ??
                    l.trail?.decisions?.filter((d) => typeof d === 'string')
                )}
                {const known = $derived(specialist ?? room?.retired)}
                {const author = $derived(
                  l.trail?.profileReply ? undefined : (temporary ?? known ?? room?.inactive)
                )}
                {const speaker = $derived(l.trail?.guest)}
                {const claudeStop = $derived(
                  l.failed && !speaker && !l.trail?.stopped ? l.trail?.claudeStop : undefined
                )}
                {#if speaker && !speaker.direct}
                  <details class="text-caption text-content-muted mx-auto max-w-full wrap-anywhere">
                    <summary class="cursor-pointer">
                      {speaker.automatic ? (author?.name ?? 'An agent') : 'You'}
                      {speaker.joined ? 'invited' : 'asked'}
                      {speaker.name} · View question
                    </summary>
                    <p class="mt-1 whitespace-pre-wrap">{speaker.brief}</p>
                  </details>
                {/if}
                <article
                  class="group flex min-w-0 flex-col gap-3"
                  {@attach fromAction(visibleReply, () => l)}
                  data-latest-answer={dailyTiming && lastLine?.id === l.id ? '' : undefined}
                  aria-label={(speaker?.name ?? author?.name ?? 'Uuli') + "'s answer"}
                  in:land={{ duration: landFor(l) }}
                >
                  {#if temporary && author && !speaker}
                    <div class="flex min-w-0 items-center gap-2 text-body">
                      <AgentFace agent={temporary} size={32} />
                      <strong class="truncate">{temporary.name}</strong>
                    </div>
                  {:else if workerSpec && !speaker}
                    <WorkerIdentity spec={workerSpec} size={32} />
                  {:else if speaker || author}
                    <a
                      href={agentsLink(chat?.folder_id ?? '')}
                      class="flex w-fit items-center gap-2 text-small text-content-secondary hover:text-accent-label"
                    >
                      <AgentFace agent={speaker ?? author!} size={32} /><strong
                        class="text-body text-content-primary"
                      >
                        {speaker?.name ?? author?.name}
                      </strong>
                      {speaker?.role ?? (author && known ? roleLabel(known) : '')}
                      {#if speaker?.recent}<span class="text-caption">
                          · Recent context shared
                        </span>{/if}
                      {#if speaker?.excerpts !== undefined}<span class="text-caption">
                          · {speaker.excerpts} chat {speaker.excerpts === 1
                            ? 'excerpt'
                            : 'excerpts'}
                        </span>{/if}
                    </a>
                  {/if}
                  {#if l.text === NO_AI}
                    <p class="text-reading"><LinkLine line={NO_AI_LINE} /></p>
                  {:else}
                    <!-- Keep the reply intact. Show user edits and any checked or historical cards separately. -->
                    {#if l.text.trim()}
                      {#if !claudeStop}<AnswerText
                          chat={l.failed ? undefined : id}
                          trail={l.trail}
                          text={l.text}
                          line={l.id}
                          open={showPassage}
                        />{/if}
                      {#if l.trail?.runs?.length && chat && !chat.private && selected?.privateMode === false}
                        {#key l.id}
                          <WorkResults
                            parent={id}
                            line={l.id}
                            folder={chat.folder_id ?? ''}
                            runs={l.trail.runs}
                            live={delegatedRuns}
                          />
                        {/key}
                      {/if}
                      {#if saveReceipt(l.sets, w.computer) && /approval|awaiting|pending|not saved|not yet saved|not written|no files were saved/i.test(l.text)}
                        <p
                          class="text-small text-content-secondary flex items-center gap-1.5"
                          role="status"
                        >
                          <Icon name="check" size={16} />{saveReceipt(l.sets, w.computer)}
                        </p>
                      {/if}
                      {#if platform.macDesktop && !l.failed && /https:\/\//i.test(l.text)}
                        {#each hostedVideos(l.text) as clip, slot (clip.address)}
                          <HostedVideo
                            chat={id}
                            line={l.id}
                            {slot}
                            source={clip.source}
                            privateMode={selected?.privateMode !== false}
                            fresh={Date.parse(l.created_at ?? '') > videoOpenedAt}
                          />
                        {/each}
                      {/if}
                    {/if}
                    {#if l.trail?.images?.some((image) => !image.position)}
                      <GeneratedImages
                        chat={id}
                        images={l.trail.images.filter((image) => !image.position)}
                      />
                    {/if}
                    {#if !l.failed && /csv/i.test(l.text) && !l.sets?.some( (set) => set.items.some((i) => /\.csv$/i.test(i.shown) && ['waiting', 'applied'].includes(i.state)) )}
                      <SaveCsv chat={id} line={l.id} text={l.text} />
                    {/if}
                    {#each l.trail?.excerpts ?? [] as excerpt, i}
                      <div class="border-accent-label/40 border-s-2 ps-4">
                        <div class="text-small text-content-muted mb-1">
                          Your edited copy {(l.trail?.excerpts?.length ?? 0) > 1 ? i + 1 : ''}
                        </div>
                        <AnswerText text={excerpt} line={l.id} edited open={showPassage} />
                      </div>
                    {/each}
                    {#each draftsIn(l.trail) as draft (draft.n)}
                      <DraftCard
                        {draft}
                        inFile={draftInFile(draft.text, work.setsFor(id, l.id))}
                        chat={id}
                        line={l.id}
                        older={older.has(`${l.id}:${draft.n}`)}
                      />
                    {/each}
                    {@render decisions(
                      l.trail?.cardActions?.filter((a) => a.at === undefined).map((a) => a.text),
                      true
                    )}
                    {#if l === lastLine && requested.length}
                      {#key l.id}<PermissionCard
                          bind:this={permissionCard}
                          canContinue={cards.canContinue}
                          idle={!thinking && !l.failed}
                          {requested}
                          chat={id}
                          line={l.id}
                          answered={l.trail?.cardActions?.map((a) => a.key) ?? []}
                        />{/key}
                    {:else if l === lastLine && cards.showSetup && !l.trail?.handledAccess}
                      {#key l.id}
                        {#await get<{ choice: string | null }>('/api/settings/permissions?setup') then setup}
                          {#if setup.choice === 'liveReads'}
                            <LiveReadsAsk chat={id} line={l.id} />
                          {:else if setup.choice === 'liveWrites'}
                            <LiveWritesAsk chat={id} line={l.id} />
                          {/if}
                        {:catch}
                          <!-- If the profile cannot be checked, offer no change. -->
                        {/await}
                      {/key}
                    {/if}
                    {#if l.trail?.asides?.length}
                      <!-- Uuli's own lines about the answer: beside it, never written into it. -->
                      <Asides asides={l.trail.asides} />
                    {/if}
                  {/if}
                  {#if l.failed && !l.trail?.stopped && l.text !== NO_AI}
                    {const retry = $derived(
                      l.id === lines.at(-1)?.id && !thinking && !retryPending
                    )}
                    {const canRetry = $derived(
                      retry && !speaker && !l.trail?.attachments && !l.trail?.reviewed
                    )}
                    {#if retry && l.trail?.reviewed}
                      <p class="text-small text-content-secondary">
                        Uuli didn’t keep the reviewed text. Enter it again to retry.
                      </p>
                    {/if}
                    {#if retry && l.trail?.attachments}
                      <p class="text-small text-content-secondary">
                        Check your attachments in the message box and send again. Files stay in this
                        window only.
                      </p>
                    {/if}
                    <!-- Older failed replies kept only the provider step and Uuli's fixed message. -->
                    {const used = $derived(l.trail?.steps.find((s) => s.provider)?.provider)}
                    {const signIn = $derived(
                      l.trail?.signIn?.cli ??
                        (used && l.text === signInMessage(used) ? used : undefined)
                    )}
                    {#if speaker?.direct && retry}
                      <div>
                        <Button
                          disabled={!!discussion.busy}
                          onclick={() => void discussion.askAgain([speaker])}
                        >
                          Ask {speaker.name} again
                        </Button>
                      </div>
                    {:else if signIn}
                      {#snippet reconnect()}
                        {#key l.id}<ChatSignIn
                            chat={id}
                            cli={signIn}
                            current={chatAI}
                            notice={chatAI === signIn &&
                            (!l.trail?.signIn?.id || signInId === l.trail.signIn.id)
                              ? signInId
                              : undefined}
                            retry={canRetry ? () => void retryAnswer(l.id) : undefined}
                          />{/key}
                      {/snippet}
                      {#if claudeStop}
                        <InterruptedAnswer
                          diagnostic={l.trail?.diagnostic}
                          reason={claudeStop}
                          children={retry ? reconnect : undefined}
                        />
                      {:else if retry}
                        {@render reconnect()}
                      {/if}
                    {:else if claudeStop || canRetry || l.trail?.diagnostic}
                      <InterruptedAnswer
                        reason={claudeStop}
                        diagnostic={l.trail?.diagnostic}
                        retry={canRetry ? () => void retryAnswer(l.id) : undefined}
                      />
                    {/if}
                  {/if}
                  {#if l.trail?.checkout}
                    <details
                      class="text-small text-content-secondary rounded-12 bg-surface-card border-border-subtle border p-3"
                    >
                      <summary class="cursor-pointer font-medium">
                        {l.trail.checkout.summary}
                      </summary>
                      <p class="text-caption text-content-muted my-2">
                        Includes any earlier uncommitted changes. Showing up to 30 files.
                      </p>
                      {#each l.trail.checkout.paths as path}
                        {const file = $derived(path.slice(path.indexOf('  ') + 2))}
                        {#if l.trail.checkout.session && l.trail.checkout.session === work.view?.session?.id && file !== '[private path]' && !file.endsWith('…')}
                          <div>
                            <CheckoutFile
                              chat={id}
                              message={l.id}
                              session={l.trail.checkout.session}
                              {file}
                              label={path}
                            />
                          </div>
                        {:else}
                          <code
                            class="text-caption copyable block whitespace-pre-wrap wrap-anywhere"
                          >
                            {path}
                          </code>
                        {/if}
                      {/each}
                    </details>
                  {/if}
                  {#if l.trail?.steps.length}
                    {const used = $derived(l.trail.steps.findLast((s) => s.provider))}
                    <!-- What the answer took, folded into one quiet line; it opens to the steps. -->
                    <div>
                      <button
                        type="button"
                        class="text-content-muted hover:text-content-secondary text-caption pressable -ms-1 flex items-center gap-1 rounded-4 px-1"
                        aria-expanded={!!trailOpen[l.id]}
                        onclick={() => (trailOpen[l.id] = !trailOpen[l.id])}
                      >
                        <span
                          class="ease-out-soft flex transition-transform duration-(--motion-fast) {trailOpen[
                            l.id
                          ]
                            ? 'rotate-90'
                            : ''}"
                        >
                          <Icon name="chevron-right" size={12} stroke={2} />
                        </span>
                        <span class="text-start">
                          {used?.provider ? activityName(used.provider, used.acpName) : 'Activity'} ·
                          {took(l.trail.ms)} · {l.trail.steps.length}
                          {l.trail.steps.length === 1 ? 'step' : 'steps'}
                        </span>
                      </button>
                      {#if trailOpen[l.id]}
                        {const rows = $derived(activityRows(l.trail.steps))}
                        {const end = $derived(rows.length - (earlierSteps[l.id] ?? 0))}
                        <ol
                          class="text-content-secondary text-small bg-surface-card border-border-subtle rounded-12 border mt-2 flex flex-col gap-2 p-3"
                          transition:slide={{ duration: ms(200) }}
                        >
                          {#each rows.slice(Math.max(0, end - ACTIVITY_PAGE), end) as s (s.key)}
                            {@render stepRow(s, false)}
                          {/each}
                        </ol>
                        {#if l.trail.pages?.length}
                          <details class="ms-5 text-caption">
                            <summary>Page details</summary>
                            {#each l.trail.pages as visit}
                              <p>
                                {visit.host ?? 'Page'} · {visit.outcome === 'cached'
                                  ? `Read from this ${w.computer}`
                                  : visit.outcome === 'fetched'
                                    ? 'Fetched from site'
                                    : 'Unavailable'}
                              </p>
                            {/each}
                          </details>
                        {/if}
                        {#if rows.length > ACTIVITY_PAGE}
                          <div class="text-content-muted text-caption mt-1 flex gap-3 ps-5">
                            <button
                              type="button"
                              class="hover:underline disabled:opacity-40"
                              disabled={end <= ACTIVITY_PAGE}
                              onclick={() =>
                                (earlierSteps[l.id] = (earlierSteps[l.id] ?? 0) + ACTIVITY_PAGE)}
                            >
                              Earlier activity
                            </button>
                            <button
                              type="button"
                              class="hover:underline disabled:opacity-40"
                              disabled={end === rows.length}
                              onclick={() =>
                                (earlierSteps[l.id] = (earlierSteps[l.id] ?? 0) - ACTIVITY_PAGE)}
                            >
                              Later activity
                            </button>
                          </div>
                        {/if}
                      {/if}
                    </div>
                  {/if}
                  {#if debugOn}
                    <TurnTraceLink chat={id} message={l.id} />
                  {/if}
                  {#if l.rules?.length}
                    <RuleMade
                      rules={l.rules}
                      chat={id}
                      line={l.id}
                      actions={l.trail?.cardActions ?? []}
                    />
                  {/if}
                  <!-- After acting on a scam: the urgent steps, each one tap onto the list. -->
                  {#if scamStepsIn(l.trail)}
                    {const scamOffer = $derived(scamStepsIn(l.trail)!)}
                    <ScamSteps chat={id} line={l.id} offer={scamOffer} />
                  {/if}
                  {#if chat && !chat.private && !chat.archived_at && l.trail?.chatOffers?.length}
                    {#key l.id}
                      <ChatOffers
                        chat={id}
                        offers={l.trail.chatOffers}
                        line={l.id}
                        folder={chat.folder_id ?? undefined}
                        options={modelPicker?.chatProfiles()}
                      />
                    {/key}
                  {/if}
                  <!-- A folder this answer could not read, with one press to add it (2026-12-10). -->
                  {#if readAsksIn(l.trail).length}
                    <ReadAskCard
                      latest={l === lastLine && cards.canContinue}
                      asks={readAsksIn(l.trail)}
                      chat={id}
                      answer={l.id}
                    />
                  {/if}
                  <!-- A tool this answer asked to install, with Install or Uninstall (2026-12-07). -->
                  {#each installs
                    .for(id, l.id)
                    .filter((i) => i.state !== 'waiting' || !liveInstalls.has(i.id)) as item (item.id)}
                    <InstallCard latest={l === lastLine && cards.canContinue} {item} chat={id} />
                  {/each}
                  {#if held}
                    <p class="text-content-muted text-caption">
                      {#if typeof held === 'string'}{held}{:else}<LinkLine line={held} />{/if}
                    </p>
                  {/if}
                  {#if actions.length}
                    <div class="-ms-2 flex flex-wrap items-center gap-0.5">
                      {#if Number.isFinite(sentTime(l))}<span class="mx-2">
                          {@render timestamp(l)}
                        </span>{/if}
                      {@render keepActions(l, actions, true)}
                      {#if corrected.includes(l.id)}
                        <span class="text-content-muted text-small px-2" aria-live="polite">
                          Uuli will remember you said this.
                        </span>
                        {#if offers[l.id]}
                          <button
                            type="button"
                            class="{QUIET_ACTION} min-w-0"
                            disabled={marking}
                            onclick={() => void markDone(l.id, offers[l.id])}
                          >
                            <Icon name="check" size={14} />
                            <span class="truncate">{offers[l.id].label}</span>
                          </button>
                        {/if}
                      {/if}
                    </div>
                  {:else}
                    {@render timestamp(l)}
                  {/if}
                  {#if wrong === l.id}
                    <ActionCard
                      icon="pencil"
                      busy={saving}
                      label="Correct an answer"
                      title="What should Uuli remember instead?"
                    >
                      <form
                        class="action-footer"
                        onsubmit={(e) => {
                          e.preventDefault();
                          void sayWrong(l.id);
                        }}
                      >
                        <input
                          bind:this={correctionField}
                          bind:value={truth.text}
                          disabled={saving}
                          placeholder="What's true?"
                          aria-label="What's true?"
                          onkeydown={(e) => e.key === 'Escape' && (wrong = '')}
                          class="field text-body h-9 w-full min-w-0 px-3"
                        />
                        <Button size="sm" type="submit" busy={saving} disabled={!truth.text.trim()}>
                          Save correction
                        </Button>
                        <Button variant="quiet" size="sm" onclick={() => (wrong = '')}>
                          Cancel
                        </Button>
                      </form>
                    </ActionCard>
                  {/if}
                </article>
              {/if}
              {#snippet failed()}
                {#if !('role' in l)}
                  <p class="text-content-secondary text-small">
                    Couldn’t display this card. Reopen the chat to try again.
                  </p>
                {:else}
                  <p
                    class="text-reading break-words whitespace-pre-wrap {l.role === 'you'
                      ? 'bg-surface-inset rounded-14 ms-auto max-w-[85%] px-3.5 py-2'
                      : ''}"
                  >
                    {l.text}
                  </p>
                {/if}
              {/snippet}
            </svelte:boundary>
          {:else}
            {#if !historyReady}
              <div class="text-content-secondary text-small flex items-center gap-2" role="status">
                {#if loadFailed === id}
                  Uuli couldn’t load this conversation.
                  <Button variant="secondary" size="sm" onclick={() => void loadThread(id)}>
                    Try again
                  </Button>
                {:else}
                  Loading messages…
                {/if}
              </div>
            {:else if !thinking}
              {const setupFolder = $derived(
                chat?.folder_id &&
                  !chat.context &&
                  !chat.agentId &&
                  !chat.private &&
                  !chat.count &&
                  !room &&
                  !platform.sample &&
                  !composer.reference &&
                  platform.worktreeHandoffs &&
                  selected?.privateMode === false
                  ? folders.list.find((f) => f.id === chat?.folder_id)
                  : undefined
              )}
              {#snippet welcome()}
                <div
                  class="settle-in m-auto flex max-w-[30rem] flex-col items-center gap-4 py-6 text-center"
                >
                  <div>
                    {#if platform.sample}
                      <h2 class="text-heading font-semibold">Try a draft</h2>
                      <p class="text-content-muted text-body mt-1">
                        Type a message to see how it fits. The sample clears your draft when you
                        close it.
                      </p>
                    {:else if composer.reference}
                      {const source = $derived(composer.reference.provider)}
                      <div class="flex justify-center" aria-hidden="true">
                        <WorkerIdentity
                          iconOnly
                          size={48}
                          spec={{
                            provider:
                              source === 'Claude Code'
                                ? 'claude'
                                : source === 'Codex'
                                  ? 'codex'
                                  : 'agy',
                            mode: 'ask'
                          }}
                        />
                      </div>
                      <h2 class="text-heading mt-3 font-semibold">Continue from {source}</h2>
                      <p class="text-content-secondary text-body mt-1">
                        Review your message below. When you send it, {currentAI
                          ? AI_NAME[currentAI]
                          : 'your AI'} can read the selected session.
                      </p>
                    {:else if presenter}
                      <AgentFace agent={presenter} size={74} />
                      <h2 class="text-heading mt-3 font-semibold">Chat with {presenter.name}</h2>
                      <p class="text-content-secondary mt-1">
                        {specialist ? roleLabel(specialist) : 'Temporary teammate'}
                      </p>
                    {:else}
                      <h2 class="text-heading font-semibold">What's on your mind?</h2>
                      <p class="text-content-muted text-body mt-1">
                        Ask anything, or think out loud. Uuli answers from what it knows on this {w.computer}.
                      </p>
                    {/if}
                  </div>
                  <div class="flex flex-wrap justify-center gap-1.5">
                    {#each room || platform.sample || composer.reference ? [] : SUGGEST as s (s)}
                      <Chip onclick={() => submit(s)}>{s}</Chip>
                    {/each}
                  </div>
                </div>
              {/snippet}
              {#if setupFolder}
                {#key id + ':' + setupFolder.id}
                  <FirstChatSetup
                    folder={setupFolder}
                    chat={id}
                    changed={(target, enabled) => {
                      folders.accessRevision++;
                      void refreshProjects();
                      if (target !== id) return;
                      window.dispatchEvent(new Event('uuli-chat-models'));
                      void work.load(id);
                      toast(
                        enabled
                          ? 'Developer Mode is on. This chat now uses Auto.'
                          : 'Project created for this folder.'
                      );
                    }}
                    finish={() => box?.focus()}
                  >
                    {@render welcome()}
                  </FirstChatSetup>
                {/key}
              {:else}
                {@render welcome()}
              {/if}
            {/if}
          {/each}
          {#if snapshot?.problem}<p role="alert">{snapshot.problem}</p>{/if}
          {#if room && invitation && specialist && !thinking && !chat?.private}
            {#key id + ':' + invitation.to.id + ':' + room.library?.teamRevision}
              <div>
                <ChatInvitation
                  from={specialist}
                  to={invitation.to}
                  brief={invitation.brief}
                  busy={!!room.busy}
                  issue={room.issue}
                  approve={approveGuest}
                  decline={() => {
                    if (room) void room.request('decline', '');
                  }}
                />
              </div>
            {/key}
          {/if}
          {#if discussion.busy}
            <div role="status" class="flex flex-col gap-2 text-small text-content-secondary">
              {#each discussion.library?.agents.filter((a) => discussion.busy
                  .split('|')
                  .includes(a.id)) ?? [] as working}
                <div class="flex items-center gap-2">
                  <AgentFace agent={working} size={26} />{working.name} · Thinking…
                </div>
              {/each}
            </div>
          {/if}
          <span class="sr-only" aria-live="polite">{progress?.updates?.at(-1)?.text ?? ''}</span>
          {#if thinking && presenter}
            <div class="flex items-center gap-2 text-body" role="status">
              <AgentFace agent={presenter} size={30} /><strong>{presenter.name}</strong>
              <span class="text-content-secondary">
                {progress?.draft ? 'is replying…' : 'is thinking…'}
              </span>
            </div>
          {/if}
          {#if waitingForSetup}
            {#if progress?.draft}
              <StreamingAnswer text={visibleDraft(progress.draft)} />
            {/if}
          {:else if thinking && historyReady}
            {#if progress?.steps.length}
              <!-- What Uuli is really doing: each step as it happens, then the answer as the AI writes
               it. Screen readers hear the step under way, not every word. -->
              <div class="flex min-w-0 flex-col gap-3" in:land={{ duration: 200 }}>
                <ol
                  class="text-content-secondary text-small flex flex-col gap-1.5 border-s-2 border-accent-line ps-3 wrap-anywhere"
                >
                  {#each liveRows as s (s.key)}
                    {@render stepRow(s, true)}
                  {/each}
                </ol>
                {#if activities.length > ACTIVITY_PAGE}
                  <button
                    type="button"
                    class="text-accent-label text-caption self-start rounded-4 font-medium hover:underline"
                    aria-expanded={showAll}
                    onclick={() => (showAll = !showAll)}
                  >
                    {showAll ? 'Show recent activity' : 'Show all activity'}
                  </button>
                {/if}
                <p class="sr-only" role="status">{current?.text ?? ''}</p>
                {#if progress.draft}
                  <StreamingAnswer text={visibleDraft(progress.draft)} />
                {/if}
              </div>
            {:else if progress?.draft}
              <StreamingAnswer text={visibleDraft(progress.draft)} />
            {:else}
              <div
                class="text-content-secondary text-small flex items-center gap-2.5 wrap-anywhere"
                role="status"
                in:land={{ duration: 200 }}
              >
                <span class="flex gap-1" aria-hidden="true">
                  {#each [0, 1, 2] as d (d)}
                    <span
                      class="think-dot bg-accent size-1.5 rounded-full"
                      style:animation-delay="{d * 160}ms"
                    ></span>
                  {/each}
                </span>
                {#if !presenter}Uuli is thinking. You can open another chat meanwhile.{/if}
              </div>
            {/if}
          {/if}
          {#snippet activity()}
            {#if liveLine}
              <span class="text-content-secondary text-caption tabular-nums">
                {chatAsks.some((a) => a.questions)
                  ? 'Waiting for your answer'
                  : awaitingApproval
                    ? (controlWait ?? 'Waiting for approval')
                    : quiet >= 60000 && currentAI
                      ? 'Still waiting on ' + activityName(currentAI, activeAsk?.acpName) + '…'
                      : 'Working'} · {took(elapsed)}
                {#if !awaitingApproval && quiet >= 60000}
                  · Last activity {took(quiet)} ago
                {/if}
              </span>
            {/if}
            {#if updateCount}
              <button
                type="button"
                class="text-accent-label text-caption rounded-6 px-2 py-1 font-medium hover:underline"
                onclick={jumpToUpdates}
              >
                {updateCount === 1 ? '1 new update' : updateCount + ' new updates'}
              </button>
            {/if}
          {/snippet}
          {#if liveLine || updateCount}
            <div class="flex flex-wrap items-center gap-2">
              {@render activity()}
            </div>
          {/if}
          {#each queued as l (l.key ?? l.id)}
            <div
              class="ms-auto flex max-w-[85%] flex-col items-end gap-1"
              in:land={{ duration: 200 }}
            >
              {#if l.attachedImages?.length}
                <GeneratedImages chat={id} images={l.attachedImages} attached />
              {/if}
              <div class="relative">
                <p
                  class="copyable bg-surface-inset text-reading text-content-secondary rounded-14 rounded-ee-4 px-3.5 py-2 break-words whitespace-pre-wrap"
                >
                  <span class="sr-only">You, waiting for this answer: </span>{bubbleText(l)}
                </p>
                {@render reaction(l)}
              </div>
              <p class="text-content-secondary text-small flex flex-wrap items-center gap-2">
                <Icon name="clock" size={14} />
                {#if l.trail?.teamRun}
                  <span>Team chat · Queued for {specialist?.name ?? 'Uuli'}’s next turn</span>
                {:else}
                  <span class="queued-label">Queued</span>
                  {#if l.joinable}
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      class="text-accent-label pressable rounded-4 hover:underline"
                      aria-keyshortcuts={platform.shortcut.aria('Enter')}
                      title="Send all queued messages now and restart the current reply"
                      onclick={() => void sendNow(id)}
                    >
                      Send now
                    </button>
                  {/if}
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    class="text-accent-label pressable rounded-4 hover:underline"
                    title="Move this queued message back to the message box"
                    disabled={undoing || l.id.startsWith('local-')}
                    onclick={() => void restoreQueued(l)}
                  >
                    Undo
                  </button>
                {/if}
              </p>
              <div class="-me-2 flex flex-wrap items-center justify-end gap-0.5">
                <span class="me-2">{@render timestamp(l)}</span>
                {@render keepActions(
                  l,
                  lineActions(l).filter((a) => a !== 'run')
                )}
              </div>
            </div>
          {/each}
          {#if workerRun && teamNotice(workerRun.runstate)}
            <div class="card text-small p-3">
              <MissionControl parent={workerRun.parent} workerRun={workerRun.id} />
            </div>
          {/if}
          {#if confirming && saysKept(ask, id)}<p class="text-small" role="status">
              What Uuli learned from it stays on What matters, under {TOLD.heading}.
            </p>
          {:else if isDay(day)}<p class="text-small truncate">
              About your day, {dateWords(day)}
            </p>{/if}
        </div>
      </div>
      {#if teamDecisions.length}
        <div
          class="mx-auto grid w-full max-w-[44rem] gap-2 px-4 py-2 text-small max-h-40 overflow-y-auto"
          role="status"
        >
          {#each teamDecisions as run (run.id)}
            <div class="rounded-12 bg-status-caution-surface p-3 flex flex-wrap items-center gap-2">
              <div class="min-w-0 flex-1 basis-64 wrap-anywhere">
                <p class="font-semibold">{run.title}</p>
                <p>{run.notice}</p>
              </div>
              <a class="font-semibold text-content-link hover:underline" href={run.href}>
                {run.label}<span class="sr-only"> for {run.title}</span>
              </a>
            </div>
          {/each}
        </div>
      {/if}
      <div
        class="chat-composer max-h-[min(50vh,70%)] overflow-y-auto px-6 pt-1 pb-3 md:px-11 [scrollbar-gutter:stable_both-edges]"
      >
        {#if chat?.archived_at}
          {#key id}
            <RestoreChat
              {id}
              folder={chat.folder_id ?? ''}
              worker={!!chat.context?.startsWith('handoff:')}
            />
          {/key}
        {:else}
          {#if transcribing}
            <p class="text-small text-content-secondary mx-auto max-w-[44rem]" role="status">
              Transcribing on this {w.computer}…
            </p>
          {:else if transcript}
            <ActionCard
              class="mx-auto mb-2 max-w-[44rem]"
              icon="mic"
              label="Microphone off"
              title="Review the transcript"
            >
              <p class="action-detail copyable max-h-32 overflow-auto">{transcript}</p>
              <div class="action-footer">
                <Button onclick={useTranscript}>Use transcript</Button><Button
                  variant="quiet"
                  onclick={() => (transcript = '')}
                >
                  Cancel
                </Button>
              </div>
            </ActionCard>
          {/if}
          <!-- Reads the work again whenever an answer starts or lands, so its Apply shows with it. -->
          <div hidden={!localProject && work.failed !== id}>
            <WorkBar
              continueAnswer={cards.canContinue ? lastLine?.id : undefined}
              bind:this={workBar}
              headerStart={terminalAvailable && localProject}
              chat={id}
              answers={lines.length * 2 + (thinking ? 1 : 0)}
              answering={!!liveLine}
            />
          </div>
          {#if quickChanges && !changesAvailable}{@render pieceActions()}{/if}
          {#if form && box && !selected?.privateMode}
            {#key id}
              <CommandDrawer
                bind:this={drawer}
                active={focused && !covered}
                anchor={form}
                {box}
                {text}
                change={(value) => (composer.text = value)}
                folder={chat?.folder_id ?? ''}
                workflows={platform.can('live-commands')}
                profile={modelPicker?.chatProfiles().active}
                provider={!guest &&
                !addressed.length &&
                !work.view?.session &&
                (currentAI === 'claude' || currentAI === 'codex')
                  ? AI_NAME[currentAI]
                  : undefined}
              />
            {/key}
          {/if}
          <form
            bind:this={form}
            class="field bg-surface-card! focus-within:border-accent-line mx-auto flex w-full max-w-[44rem] flex-col gap-2 rounded-14 px-3.5 pt-2.5 pb-2 @max-[470px]:px-2.5 [[data-multi]_&]:gap-1 [[data-multi]_&]:py-1.5"
            onsubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {#if clips.length && text.trim()}
              <div
                class="text-caption text-content-secondary flex flex-wrap items-center gap-2 pt-1"
              >
                {#each clips as clip, index (clip.url)}
                  <label class="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={clipForSend === clip}
                      disabled={sampling}
                      onchange={(e) =>
                        (selectedClip = {
                          owner: id,
                          url: e.currentTarget.checked ? clip.url : ''
                        })}
                    />
                    {sampling && clipForSend === clip ? 'Reading frames' : frameLabel(text)} · {clip.source}{clips.length >
                    1
                      ? ' #' + (index + 1)
                      : ''}
                  </label>
                {/each}
                {#if clipForSend}<span
                    class="rounded-6 bg-surface-inset px-1.5 py-0.5 font-medium"
                    title="Shared as still frames without audio"
                  >
                    Frames only
                  </span>{/if}
              </div>
            {/if}
            {#key id}
              <PassagePills
                items={passages}
                change={composer.setPassages}
                done={() => box?.focus()}
              />
            {/key}
            {#if composer.reference}
              <div
                class="flex min-w-0 flex-wrap items-start gap-1.5 rounded-10 bg-accent-surface px-2.5 py-1 text-small text-accent-label"
              >
                <details class="min-w-0 flex-1">
                  <summary class="cursor-pointer font-medium">
                    {composer.reference.provider} session
                  </summary>
                  <p class="py-1 wrap-anywhere text-content-secondary">
                    {composer.reference.line.trim()}
                  </p>
                </details>
                <button
                  type="button"
                  class="pressable rounded-6 p-0.5"
                  aria-label="Remove session reference"
                  onclick={() => composer.detach()}
                >
                  <Icon name="x" size={15} />
                </button>
              </div>
            {/if}
            {#if !composer.reference && !platform.sample && chat && !chat.private && !chat.context?.startsWith('handoff:') && !thinking && !listening && !discussion.busy && !guest}
              {#key id + ':' + chat.folder_id}
                {const original = $derived(unfinished('chat:' + id))}
                <AgentInvite
                  bind:routing={discussion.routing}
                  bind:recent={discussion.recent}
                  bind:this={invite}
                  conversation={discussion.library}
                  reviewable={reviewable &&
                    !composer.files.length &&
                    !passages.length &&
                    !composer.entry?.original &&
                    !invitation}
                  change={(value) => {
                    composer.text = value;
                  }}
                  parent={id}
                  folder={chat.folder_id ?? ''}
                  context={chat.context}
                  {box}
                  {text}
                  answer={lastLine?.role === 'uuli' && !lastLine.failed ? lastLine.text : ''}
                  clear={() => original.clear()}
                />
              {/key}
            {/if}
            <!-- The form shows the focus ring for its textarea, so the textarea's own outline is off. -->
            <Attachments
              {composer}
              {box}
              onremove={clearWarning}
              disabled={!!selected?.privateMode}
              invite={invite ? () => invite?.show() : undefined}
              workflow={platform.can('live-commands') && !thinking
                ? async () => {
                    if (!chat?.folder_id || text || composer.files.length) {
                      await goto(agentsLink(chat?.folder_id ?? '', 'workflows'));
                      return;
                    }
                    composer.text = '/';
                    await tick();
                    box?.focus();
                  }
                : undefined}
              project={chat &&
              !chat.archived_at &&
              !roomContext?.startsWith('handoff:') &&
              localProject
                ? attachProject
                : undefined}
              linked={!!projectId || hasWorkspace}
            >
              <textarea
                {...messageSpelling()}
                bind:this={box}
                bind:clientWidth={boxWidth}
                bind:value={composer.text}
                oninput={prepareReply}
                rows="1"
                disabled={!!selected?.privateMode}
                placeholder={selected?.privateMode
                  ? 'Private mode is on. Turn off Private mode to message AI.'
                  : listening
                    ? 'Listening…'
                    : thinking
                      ? queueHint + '…'
                      : recipient
                        ? 'Message ' + recipient.name + '…'
                        : 'Message Uuli…   Type / for commands'}
                aria-label={'Message ' + (recipient?.name ?? 'Uuli')}
                class="composer-scroll copyable cursor-text caret-content-primary text-reading placeholder:text-content-muted min-h-13 [[data-multi]_&]:min-h-9 [[data-multi]_&]:max-h-[4.25rem] max-h-[max(3.25rem,calc(70cqh-6rem))] min-w-0 flex-auto resize-none bg-transparent py-1.5 pe-2 outline-none"
                onkeydown={typing}></textarea>
              {#snippet controls()}
                <div
                  class="min-w-0 flex flex-1 items-center gap-1.5 @max-[470px]:gap-1"
                  hidden={!!guest || !!addressed.length}
                >
                  {#key id}<ModelPicker
                      bind:this={modelPicker}
                      chat={id}
                      agentChat={!!room}
                      agent={recipient}
                      promoteMode={!!projectId || hasWorkspace || !!workerRun}
                      disabled={thinking}
                      bind:saving={savingModel}
                      failure={lastLine?.failed ? lastLine.id : undefined}
                      onchange={(cli, notice, usage, limited) => {
                        limitedChat = limited ? id : undefined;
                        plan = usage ? { chat: id, usage } : undefined;
                        chatAI = cli;
                        signInId = notice;
                      }}
                    />{/key}
                </div>
              {/snippet}
              {#snippet actions()}
                {#if !selected?.privateMode && !listening}
                  <button
                    type="button"
                    class="pressable size-8 shrink-0 rounded-8 text-accent-label hover:bg-accent-surface text-reading font-semibold"
                    title="Commands · Save prompts, use skills and review workflows"
                    aria-label="Commands"
                    onclick={() => drawer?.toggle()}
                  >
                    /
                  </button>
                {/if}
                {#if liveLine && !listening}
                  {const line = $derived(liveLine)}
                  <button
                    type="button"
                    class="pressable grid size-9 place-items-center rounded-10 text-content-secondary hover:bg-surface-card-hover"
                    title="Stop answering"
                    aria-label="Stop answering"
                    onclick={() => void stopAnswer(line)}
                  >
                    <Icon name="stop" size={19} stroke={2} />
                  </button>
                {:else}
                  <button
                    type="button"
                    class="pressable flex size-9 shrink-0 items-center justify-center rounded-10 {listening
                      ? 'bg-accent-surface text-accent-label shadow-[0_0_0_4px_var(--color-accent-surface)]'
                      : 'text-content-muted hover:text-content-primary hover:bg-surface-card-hover'}"
                    aria-label={listening ? 'Listening. Let go to review.' : 'Hold to talk'}
                    title="Hold to talk, release to review"
                    disabled={transcribing || !!transcript || !!selected?.privateMode}
                    aria-pressed={listening}
                    onpointerdown={holdStart}
                    onpointerup={holdEnd}
                    onpointerleave={holdEnd}
                    onpointercancel={holdEnd}
                    onkeydown={(e) => micKey(e, true)}
                    onkeyup={(e) => micKey(e, false)}
                    onblur={holdEnd}
                  >
                    <Icon name="mic" size={18} />
                  </button>
                {/if}
                <!-- One filled button in view: while "What's true?" is open, its Save is the filled one. -->
                <Button
                  type="submit"
                  variant={wrong ? 'quiet' : 'primary'}
                  class="size-9! px-0! disabled:scale-90 disabled:opacity-30!"
                  disabled={platform.sample ||
                    selected?.privateMode ||
                    !!discussion.busy ||
                    !!restrictedGuest ||
                    !!setup ||
                    checkingLogin ||
                    sampling ||
                    savingModel ||
                    (!!missingChoice && !guest && !addressed.length) ||
                    (!message.trim() && !composer.files.length)}
                  aria-label={sendLabel}
                  title={thinking ? queueHint : sendLabel + ' · Enter'}
                >
                  <Icon name="send" size={17} stroke={2} />
                </Button>
              {/snippet}
            </Attachments>
            {#if !addressed.length && room && specialist && members.length > 1}
              <div class="flex items-center gap-2 text-small text-content-secondary">
                <ChatRecipient
                  bind:recent={discussion.recent}
                  restricted={!!restrictedGuest}
                  agents={members}
                  selected={recipient?.id ?? specialist.id}
                  hostCli={currentAI ?? undefined}
                  disabled={thinking || !!room.busy}
                  select={(a) => {
                    if (room) room.selected = a.id;
                  }}
                />
                {#if guest}{AI_NAME[guest.target.cli]} · Guest{/if}
              </div>
            {/if}
          </form>
          <div
            class="text-content-muted text-caption mx-auto mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 max-w-[44rem] text-center [&:not(:has(>*))]:hidden"
          >
            {#if composerWarning}
              <span class="text-status-danger-label" role="status">{composerWarning}</span>
            {:else if platform.sample}
              <LinkLine line={NO_AI_LINE} />
            {:else if selected?.privateMode}
              <a class="text-accent-label" href="/settings#private-mode"> Review Private mode </a>
            {:else if selected && !currentAI}
              <LinkLine line={NO_AI_LINE} />
            {:else if restrictedGuest}
              <span role="status">
                {restrictedGuest.name} needs full text access to join as a guest.
                <a class="text-accent-label hover:underline" href={agentsLink(roomFolder)}>
                  Chat directly in Agents
                </a>
                or
                <a class="text-accent-label hover:underline" href="/settings#full-text">
                  review access
                </a>.
              </span>
            {/if}
          </div>
          <div
            class="mx-auto flex max-w-[44rem] flex-wrap justify-end @max-[470px]:justify-center items-center gap-x-0.5 pt-1.5 [[data-multi]_&]:pt-0.5 text-caption text-content-muted tabular-nums"
          >
            {#key id}
              <ContextMeter
                {lines}
                {thinking}
                live={progress?.contextReport}
                oncompact={async (answer, focus, signal) => {
                  const chatId = id;
                  await postChat(
                    '/api/chats/' + encodeURIComponent(chatId),
                    'POST',
                    {
                      compact: { answer, focus }
                    },
                    undefined,
                    signal
                  );
                  await refresh(chats, chatId);
                }}
              />
            {/key}
            <PlanMeters
              usage={plan?.chat === id && !selected?.privateMode ? plan.usage : undefined}
            />
          </div>
        {/if}
      </div>
    </div>
  </WorkbenchFrame>
{/snippet}

<main class={['h-full', { compact: multi, 'linux-chat': platform.os === 'linux' }]}>
  <StageStrip {multi} run={memberOf ? undefined : workerRun} {id} {thread} />
</main>
{#if content && !chat?.archived_at}
  {#key id}
    <TextActions
      bind:this={textActions}
      chat={id}
      root={content}
      quote={quoteText}
      explain={(q) => submit(q)}
      disabled={savingModel || !currentAI}
    />
  {/key}
{/if}

{#if room?.editing && room.library}
  <AgentEditor
    agent={room.editing}
    folder={roomFolder}
    profiles={room.library.profiles}
    copy={false}
    close={() => {
      if (room) room.editing = undefined;
    }}
    saved={async () => {
      if (room) {
        room.editing = undefined;
        await room.load();
      }
    }}
  />
{/if}

<style>
  /* Keep room for prompt navigation at the end of a narrow parent thread. */
  @container (max-width: 42rem) {
    .beside-team .chat-composer {
      padding-inline: 1rem;
    }
    .beside-team .chat-lines {
      padding-inline: 1rem 2.5rem;
    }
  }
  .chat-header[hidden] {
    display: none;
  }
  .chat-header {
    container: chat-header / inline-size;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 3rem;
  }
  .chat-bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-inline-size: 0;
    flex: 1;
  }
  .chat-bar h1 {
    flex: 0 1 auto;
    min-inline-size: 3rem;
    max-inline-size: 40cqi;
  }
  .workspace-pill {
    display: flex;
    align-items: center;
    min-inline-size: 3rem;
    max-inline-size: 32cqi;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-8);
    background: var(--color-surface-card);
  }
  .bench-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    min-block-size: 1.875rem;
    padding-inline: 0.5rem;
    border-radius: var(--radius-8);
    font-weight: 500;
  }
  .bench-tab:hover {
    color: var(--color-content-primary);
    background: var(--color-surface-card-hover);
  }
  .bench-tab[aria-expanded='true'] {
    color: var(--color-accent-label);
    background: var(--color-accent-surface);
  }
  .badge {
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    background: var(--color-surface-inset);
    border-radius: var(--radius-6);
    padding-inline: 0.25rem;
  }
  .compact .chat-header {
    min-block-size: 2.75rem;
    padding-inline: 0.5rem;
  }
  .compact .chat-composer {
    padding: 0.25rem 0.625rem 0.5rem;
    scrollbar-gutter: auto;
  }
  .compact .chat-lines,
  .compact .chat-composer {
    overflow-x: hidden;
    overflow-wrap: anywhere;
    min-inline-size: 0;
  }
  .compact .chat-lines {
    padding: 1rem 1.25rem;
    scrollbar-gutter: auto;
  }
  /* Prompt navigation sits 2.25rem beyond the content edge. */
  .compact .chat-lines.has-prompts {
    padding-inline-end: 2.5rem;
  }
  .compact .chat-bar {
    gap: 0.25rem;
  }
  .compact .bench-tab {
    padding-inline: 0.375rem;
  }
  @container chat-header (max-width:47rem) {
    .label {
      display: none;
    }
    .bench-tab {
      padding-inline: 0.375rem;
    }
    .chat-bar {
      gap: 0.25rem;
    }
  }
  @container chat-header (max-width:42rem) {
    .workspace-pill {
      max-inline-size: 7rem;
    }
    .chat-bar h1 {
      flex: 1;
      max-inline-size: none;
    }
    .badge {
      display: none;
    }
  }
  @container chat-header (max-width:29rem) {
    .view-label {
      display: none;
    }
    .chat-bar {
      gap: 0.125rem;
    }
    .bench-tab {
      padding-inline: 0.25rem;
    }
  }

  @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    @supports (background-clip: text) or (-webkit-background-clip: text) {
      .queued-label {
        background-image: linear-gradient(
          105deg,
          var(--color-content-secondary) 35%,
          var(--color-accent-label) 46%,
          var(--color-content-primary) 50%,
          var(--color-accent-label) 54%,
          var(--color-content-secondary) 65%
        );
        background-size: 250% 100%;
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        text-shadow: 0 0 6px color-mix(in srgb, var(--color-accent-label) 24%, transparent);
        animation: queued-shine calc(3 * var(--motion-ambient)) ease-in-out infinite;
      }
    }
  }

  @keyframes queued-shine {
    from {
      background-position: 100% 50%;
    }
    80%,
    to {
      background-position: 0% 50%;
    }
  }
</style>
