export type PlannedPull = { title: string; state: 'building' | 'queued' };
export type LinkedPull = {
  title?: string;
  state?: import('./pull-status.ts').PullState;
  repo: string;
  number: number;
  sha: string;
  kind: 'checkout' | 'published';
};
export type Preview = {
  chat: string;
  session: string;
  endpoints?: Preview[];
  launchId?: string;
  trusted?: boolean;
  port: number;
  token: string;
  configuration?: string;
  service?: string;
  browser?: string;
  primary?: boolean;
  dynamic?: boolean;
  ready: boolean;
  httpStatus?: number;
};
export type PreviewNotice = {
  chat: string;
  session: string;
  configuration: string;
  folder: string;
  token: string;
  message: string;
  reason: 'restore' | 'settings_changed' | 'revision_changed' | 'missing_folder';
  omit?: string[];
};
export type PreviewActivity = Pick<
  Preview,
  'chat' | 'session' | 'configuration' | 'service' | 'token'
> & { exit?: string; port?: number };
export type PreviewRequest = Pick<Preview, 'chat' | 'session' | 'port' | 'token'> & {
  action: 'open' | 'close';
  id: string;
  expires: number;
};
export type ChatResources = {
  previewRequests?: PreviewRequest[];
  activity?: PreviewActivity[];
  notices?: PreviewNotice[];
  plans?: Record<string, PlannedPull[]>;
  links: Record<string, LinkedPull[]>;
  servers: Preview[];
};

// Each dynamic service may own several addresses, including a new primary.
export const serviceId = (row: Preview) => row.launchId ?? row.token;

export function serviceLabel({
  configuration,
  service
}: Pick<Preview, 'configuration' | 'service'>) {
  const group = configuration?.trim();
  const name = service?.trim();
  if (!group || !name || group.toLowerCase() === name.toLowerCase()) return name || group || '';
  return group + ' · ' + name;
}

export function byService(rows: Preview[]) {
  const groups = new Map<string, Preview[]>();
  for (const row of rows) {
    const key = serviceId(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    group.sort(
      (a, b) =>
        Number(b.primary) - Number(a.primary) ||
        Number(b.ready) - Number(a.ready) ||
        a.port - b.port
    );
    return { ...group[0], endpoints: group.slice(1) };
  });
}

// Dynamic services can acquire new ports on restart. Attach by launch name, within one session.
export function logId(row: PreviewActivity) {
  return JSON.stringify([
    row.chat,
    row.session,
    row.configuration,
    row.service,
    row.configuration ? null : row.port
  ]);
}

export function logService(resources: ChatResources, id: string): PreviewActivity | undefined {
  const server = resources.servers.find((s) => logId(s) === id);
  return server
    ? { ...server, token: serviceId(server) }
    : resources.activity?.find((s) => logId(s) === id);
}

// Keep the real owner on each resource. Only visible children of the same folder
// contribute to the parent. A retry can reuse a child across several attempts.
export function resourceFamilies(
  chats: Pick<
    import('./thread.ts').ChatRow,
    'id' | 'title' | 'context' | 'folder_id' | 'private' | 'archived_at'
  >[],
  runs: import('./sidebar-runs.ts').SidebarRun[]
) {
  const visible = new Map(chats.filter((c) => !c.private && !c.archived_at).map((c) => [c.id, c]));
  const families = new Map<string, Map<string, string>>();
  for (const child of visible.values()) {
    if (!child.context?.startsWith('handoff:')) continue;
    const parent = visible.get(child.context.slice(8));
    if (!parent || parent.id === child.id || parent.folder_id !== child.folder_id) continue;
    const children = families.get(parent.id) ?? new Map<string, string>();
    children.set(child.id, child.title || 'Agent chat');
    families.set(parent.id, children);
  }
  for (const run of runs) {
    const children = families.get(run.parent);
    if (!children) continue;
    for (const stage of run.stages) {
      for (const attempt of stage.attempts) {
        if (attempt.child && children.has(attempt.child))
          children.set(attempt.child, attempt.agent + ' · ' + stage.name);
      }
    }
  }
  return families;
}
