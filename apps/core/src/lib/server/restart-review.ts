import type { DesktopUpdates } from './updates.ts';

type Tab = { kind: 'terminal' | 'remote' | 'phone'; number: number; key: string; chat: string };
export type RestartItem = {
  key: string;
  chat?: string;
  label?: string;
  provider?: import('@uuli/contract').AgentCli;
  queued?: number;
  kind: Tab['kind'] | 'agent' | 'run' | 'preview' | 'approval' | 'save' | 'send' | 'finishing';
  stoppable: boolean;
};
export type Job = Omit<RestartItem, 'stoppable'> & { stop?: () => boolean | Promise<boolean> };

// Only a verified package has a review. The webview sees no PTY handles or
// callbacks. A stop always resolves against fresh, instance-specific keys.
export class RestartReview {
  private tabs: Tab[] = [];
  private pending = new Set<string>();
  private expires = 0;
  private version: string | null = null;
  stopping = false;

  cancel() {
    this.pending.clear();
  }

  report(version: string | null, tabs: Tab[] = [], now = Date.now()) {
    if (!version || version !== this.version || now >= this.expires) this.cancel();
    this.version = version;
    this.tabs = tabs;
    const keys = tabs.filter((t) => this.pending.has(t.key)).map((t) => t.key);
    this.cancel();
    if (keys.length) return { stopFor: version, endTerminals: keys };
  }

  terminals(): Job[] {
    return this.tabs.map(({ chat, kind, key, number }) => ({
      label:
        number > 1 || this.tabs.some((t) => t.chat === chat && t.key !== key)
          ? '#' + number
          : undefined,
      chat,
      kind,
      key,
      stop:
        this.pending.has(key) && Date.now() < this.expires
          ? undefined
          : () => {
              this.pending.add(key);
              this.expires = Date.now() + 15000;
              return true;
            }
    }));
  }

  async stop(
    app: DesktopUpdates,
    version: unknown,
    keys: unknown,
    all: boolean,
    collect: () => Promise<Job[]>
  ) {
    const ready = () =>
      app.view.phase === 'ready' &&
      !!version &&
      version === app.view.version &&
      version === this.version;
    if (
      !ready() ||
      this.stopping ||
      !Array.isArray(keys) ||
      !keys.length ||
      (!all && keys.length !== 1) ||
      new Set(keys).size !== keys.length
    )
      return false;
    this.stopping = true;
    try {
      const targets = (await collect()).filter((job) => job.stop);
      const selected = targets.filter((job) => keys.includes(job.key));
      if (
        !ready() ||
        selected.length !== keys.length ||
        (all && selected.length !== targets.length)
      )
        return false;
      // A partial failure must not arm a restart. Let every stop finish before
      // releasing the install gate, even if one of them fails.
      const waiting = app.view.now;
      if (all || waiting) app.choose('later', version);
      const result = await Promise.allSettled(selected.map(async (job) => job.stop!()));
      if (!ready() || result.some((r) => r.status === 'rejected' || !r.value)) return false;
      return (!all && !waiting) || app.choose('now', version);
    } finally {
      this.stopping = false;
    }
  }
}
