import { getContext, setContext, type Snippet } from 'svelte';
import { readDock } from './workbench.ts';

type Preview = { id: string; name: string } & (
  { log?: false; web: boolean; image?: boolean; body: Snippet<[boolean]> } | { log: true }
);

export class PreviewTabs {
  dock = $state(readDock());
  answering = $state(false);
  tabs = $state.raw<Preview[]>([]);
  active = $state('');
  reviewing = $derived(this.active === 'changes');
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
