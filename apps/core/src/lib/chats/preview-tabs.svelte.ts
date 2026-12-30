import { getContext, setContext, type Snippet } from 'svelte';
import { samePreview, type AppView } from './app-preview.ts';
import type { PreviewRequest } from './resources.ts';
import { readWorkbenchLayout, type BottomTab, type RightTab } from './workbench.ts';

type Preview = { id: string; name: string } & (
  | {
      log?: false;
      app?: undefined;
      file?: undefined;
      web: boolean;
      image?: boolean;
      video?: boolean;
      body: Snippet<[boolean]>;
    }
  | {
      log?: false;
      app?: undefined;
      web: boolean;
      image: boolean;
      video: boolean;
      file: File;
      playback: { time: number };
    }
  | { log?: false; app: AppView; web: true; image?: false }
  | { log: true; app?: undefined }
);

// Keep a stable identity when the other half closes or the split rotates.
export class InspectorPane {
  tabs = $state.raw<Preview[]>([]);
  preview = $state('');
  current = $derived(this.tabs.find((t) => t.id === this.preview));
  teamPanel = $state<HTMLElement>();
  review = $state.raw<{
    space: string;
    request: NonNullable<Parameters<import('./diff-review.ts').OpenChanges>[0]>;
  }>();
  show(tab: Preview) {
    if (!this.tabs.some((t) => t.id === tab.id)) this.tabs = [...this.tabs, tab];
    else if (tab.app) this.tabs = this.tabs.map((t) => (t.id === tab.id ? tab : t));
    this.preview = tab.id;
  }
  openView(app: AppView) {
    const t = app.target;
    const id =
      'app:' + JSON.stringify('line' in t ? [t.line, t.task] : [t.chat, t.port, t.path ?? '']);
    this.show({ id, name: app.name, web: true, app });
  }
  close(id: string) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    this.tabs = this.tabs.filter((t) => t.id !== id);
    if (this.preview === id) this.preview = (this.tabs[index] ?? this.tabs.at(-1))?.id ?? '';
  }
}

// A user can type in a Chat tile while viewing its app in another tile.
const visiblePanes = new Map<PreviewTabs, { chat: string; slot: number }>();
// Keep the approval with the tile that answered, even when focus moves before the next poll.
const approvals = new Map<string, symbol>();
export class PreviewTabs {
  private readonly owner = Symbol();
  reserve(id: string) {
    approvals.set(id, this.owner);
    setTimeout(() => approvals.delete(id), 60000);
  }
  accepts(id: string, focused: boolean) {
    const owner = approvals.get(id);
    return owner ? owner === this.owner : focused;
  }

  layout = $state(readWorkbenchLayout());
  multi = $state(false);
  answering = $state(false);
  panes = $state.raw([new InspectorPane(), new InspectorPane()]);
  focused = $state.raw<InspectorPane>();
  split = $derived(
    !this.multi &&
      this.layout.right.open &&
      this.layout.right.split !== 'none' &&
      !!this.layout.right.secondary
  );
  active = $derived(this.split && this.focused === this.panes[1] ? this.panes[1] : this.panes[0]);
  logs = $state.raw<Preview[]>([]);
  tabs = $derived([...this.logs, ...this.panes.flatMap((p) => p.tabs)]);
  log = $state('');
  view(pane: InspectorPane) {
    const r = this.layout.right;
    return !r.open
      ? undefined
      : pane === this.panes[0]
        ? r.tab
        : this.split
          ? r.secondary
          : undefined;
  }
  has(tab: RightTab) {
    return this.panes.some((p) => this.view(p) === tab);
  }
  teams = $derived(this.has('teams'));
  reviewing = $derived(this.has('changes'));
  previewing = $derived(this.has('preview'));
  // Inline media still belongs to the message that rendered it. Keep track
  // of its host for playback and cleanup without retaining a removed card.
  private forwarded = new Map<string, { host: WeakRef<PreviewTabs>; tab: Preview }>();
  private host(id: string) {
    return this.forwarded.get(id)?.host.deref() ?? this;
  }
  pinned(id: string) {
    return this.host(id).tabs.some((t) => t.id === id);
  }
  showing(id: string) {
    const host = this.host(id);
    return host.panes.some((p) => host.view(p) === 'preview' && p.preview === id);
  }
  selection = $derived(
    JSON.stringify([
      this.panes.indexOf(this.active),
      this.view(this.active),
      this.active.preview,
      this.layout.bottom.open && this.layout.bottom.tab,
      this.log
    ])
  );

  registerVisible(chat: string, slot: number) {
    visiblePanes.set(this, { chat, slot });
    return () => {
      visiblePanes.delete(this);
    };
  }
  // A drag changes the grid order without remounting the cards. Choose at
  // open time, after any approval, and keep focus in the originating chat.
  private destination(view: 'preview' | 'teams') {
    const source = visiblePanes.get(this);
    if (!this.multi || !source) return this;
    let first = Infinity;
    let target: PreviewTabs = this;
    for (const [pane, { chat, slot }] of visiblePanes) {
      if (slot < first && chat === source.chat && pane.multi && pane.has(view)) {
        target = pane;
        first = slot;
      }
    }
    return target;
  }
  watchTeam(run: string) {
    const target = this.destination('teams');
    const right = target.layout.right;
    // In a split, reuse the Team pane without replacing the adjacent view.
    const teams = target.panes.filter((pane) => target.view(pane) === 'teams');
    const pane =
      teams.find((p) => (p === target.panes[0] ? right.team : right.secondaryTeam) === run) ??
      (teams.includes(target.active) ? target.active : teams[0]) ??
      target.active;
    if (pane === target.panes[0]) right.team = run;
    else right.secondaryTeam = run;
    right.expanded = false;
    target.layout.bottom.expanded = false;
    target.showRight('teams', pane);
  }
  closeView(request: PreviewRequest) {
    const matches = (tab?: Preview) =>
      tab?.app?.parent === request.chat && samePreview(tab.app.target, request);
    const visible = [...visiblePanes.keys()].flatMap((owner) =>
      owner.panes
        .filter((p) => owner.view(p) === 'preview' && matches(p.current))
        .map((p) => ({ owner, p }))
    );
    const target =
      visible.find((v) => v.owner === this && v.p === this.active) ??
      (visible.length === 1 ? visible[0] : undefined);
    if (!target && visible.length) return;
    const owner = target?.owner ?? this;
    const p = target?.p ?? this.active;
    const candidates = p.tabs.filter(matches);
    const tab =
      candidates.find((t) => t.id === p.preview) ??
      (candidates.length === 1 ? candidates[0] : undefined);
    if (!tab) return;
    p.close(tab.id);
    if (owner.view(p) === 'preview' && !p.preview) owner.closePane(p);
  }
  closeRight() {
    const r = this.layout.right;
    r.open = false;
    r.expanded = false;
    r.split = 'none';
    delete r.secondary;
    this.focused = undefined;
  }
  closePane(pane: InspectorPane) {
    const r = this.layout.right;
    if (!this.split) return this.closeRight();
    if (pane === this.panes[0]) {
      this.panes = [this.panes[1], this.panes[0]];
      r.tab = r.secondary!;
      [r.teamView, r.secondaryTeamView] = [r.secondaryTeamView, r.teamView];
      [r.team, r.secondaryTeam] = [r.secondaryTeam, r.team];
      [r.fileWidth, r.secondaryFileWidth] = [r.secondaryFileWidth, r.fileWidth];
    }
    r.split = 'none';
    delete r.secondary;
    this.focused = undefined;
  }
  closeTab(tab: RightTab) {
    const pane =
      this.view(this.active) === tab ? this.active : this.panes.find((p) => this.view(p) === tab);
    if (pane) this.closePane(pane);
  }
  closeBottom() {
    this.layout.bottom.open = false;
    this.layout.bottom.expanded = false;
  }
  showRight(tab: RightTab, pane = this.active) {
    if (this.multi) this.closeBottom();
    const r = this.layout.right;
    if (this.split && pane === this.panes[1]) r.secondary = tab;
    else r.tab = tab;
    this.focused = pane;
    r.open = true;
  }
  showBottom(tab: BottomTab) {
    if (this.multi) this.closeRight();
    this.layout.bottom.tab = tab;
    this.layout.bottom.open = true;
  }
  toggleRight(tab: RightTab) {
    if (this.view(this.active) === tab) this.closePane(this.active);
    else this.showRight(tab);
  }
  toggleBottom(tab: BottomTab) {
    const { bottom } = this.layout;
    if (bottom.open && bottom.tab === tab) this.closeBottom();
    else this.showBottom(tab);
  }
  toggleRightSplit(
    viewportWidth: number,
    choices: readonly RightTab[] = ['teams', 'changes', 'preview']
  ) {
    if (this.multi || !choices.length) return;
    const r = this.layout.right;
    if (this.split) return this.closePane(this.panes[1]);
    if (!r.open || !choices.includes(r.tab)) this.showRight(choices[0]);
    r.secondary = choices.find((tab) => tab !== r.tab) ?? r.tab;
    r.split = viewportWidth >= 1680 ? 'horizontal' : 'vertical';
    this.focused = this.panes[0];
  }
  openApp({
    parent,
    name,
    ...target
  }: {
    parent: string;
    name: string;
    line: string;
    task: string;
    url: string;
  }) {
    this.openView({ parent, name, target });
  }

  openView(app: AppView) {
    const target = this.destination('preview');
    target.layout.bottom.expanded = false;
    target.showRight('preview');
    target.active.openView(app);
  }
  show(tab: Preview) {
    if (tab.log) {
      if (!this.logs.some((t) => t.id === tab.id)) this.logs = [...this.logs, tab];
      this.log = tab.id;
      this.showBottom('servers');
    } else {
      const target = this.destination('preview');
      target.showRight('preview');
      const previous = this.host(tab.id);
      if (previous !== target) this.close(tab.id);
      target.active.show(tab);
      if (target !== this && target.active.current === tab)
        this.forwarded.set(tab.id, { host: new WeakRef(target), tab });
    }
  }
  close(id: string) {
    const sent = this.forwarded.get(id);
    if (sent) {
      this.forwarded.delete(id);
      for (const pane of sent.host.deref()?.panes ?? [])
        if (pane.tabs.includes(sent.tab)) pane.close(id);
    }
    if (this.logs.some((t) => t.id === id)) this.logs = this.logs.filter((t) => t.id !== id);
    if (this.log === id) this.log = '';
    for (const pane of this.panes) pane.close(id);
  }
}
// The pill can also display a change card, without a chat tab strip.
const key = Symbol('preview tabs');
export const getPreviewTabs = () => getContext<PreviewTabs | undefined>(key);
export const setPreviewTabs = (tabs: PreviewTabs) => setContext(key, tabs);
