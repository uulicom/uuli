import { getContext, setContext, type Snippet } from 'svelte';
import type { AppView } from './app-preview.ts';
import { readDock } from './workbench.ts';

type Preview = { id: string; name: string } & (
  | { log?: false; app?: undefined; web: boolean; image?: boolean; body: Snippet<[boolean]> }
  | { log?: false; app: AppView; web: true; image?: false }
  | { log: true; app?: undefined }
);

export class PreviewTabs {
  dock = $state(readDock());
  canMoveDock = $state(false);
  dockAction = $derived(this.dock.side === 'right' ? 'Dock at bottom' : 'Dock on right');
  moveDock() {
    this.dock.side = this.dock.side === 'right' ? 'bottom' : 'right';
  }
  answering = $state(false);
  tabs = $state.raw<Preview[]>([]);
  active = $state('');
  reviewing = $derived(this.active === 'changes');
  // Teams share the dock but aren't available from the project tool list.
  teams = $derived(this.active === 'teams');
  current = $derived(this.tabs.find((tab) => tab.id === this.active));

  tool = $derived<import('./workbench.ts').Tool | ''>(
    this.current
      ? this.current.log
        ? 'checks'
        : 'preview'
      : this.active === 'terminal' ||
          this.active === 'checks' ||
          this.active === 'preview' ||
          this.active === 'changes'
        ? this.active
        : ''
  );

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
    const t = app.target;
    const id =
      'app:' + JSON.stringify('line' in t ? [t.line, t.task] : [t.chat, t.port, t.path ?? '']);
    const tab: Preview = { id, name: app.name, web: true, app };
    const existing = this.tabs.find((t) => t.id === id);
    if (!existing) this.tabs = [...this.tabs, tab];
    // A restart can keep its URL. Refresh the native view on explicit re-open.
    else this.tabs = this.tabs.map((t) => (t === existing ? tab : t));
    this.active = id;
  }

  show(tab: Preview) {
    if (!this.tabs.some((t) => t.id === tab.id)) this.tabs = [...this.tabs, tab];
    this.active = tab.id;
  }

  close(id: string) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    this.tabs = this.tabs.filter((t) => t.id !== id);
    if (this.active === id) this.active = (this.tabs[index] ?? this.tabs[index - 1])?.id ?? '';
  }
}

// The pill can also display a change card, without a chat tab strip.
const key = Symbol('preview tabs');
export const getPreviewTabs = () => getContext<PreviewTabs | undefined>(key);
export const setPreviewTabs = (tabs: PreviewTabs) => setContext(key, tabs);
