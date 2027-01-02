export type FoundProject = {
  name: string;
  path: string;
  providers: string[];
};

export type ProjectSession = {
  provider: string;
  id: string;
  updatedAt: number;
};

export type ProjectDiscovery = {
  status: 'ready' | 'disabled' | 'unavailable';
  projects: FoundProject[];
  manual: string[];
  sessions: ProjectSession[];
};

/** This is an editable draft. The session tool checks permission again on send. */
export function sessionDraft({ provider, id }: ProjectSession) {
  return `Continue my work from ${provider} session ${id}. Use read_ai_session to review where I left off. Summarize the next step and wait for me before making changes.`;
}

/** A local pointer, never the transcript itself. Only selecting an item prepares a draft. */
export type Continuation = {
  token: string;
  provider: string;
  updatedAt: number;
  name: string;
  path?: string;
  title?: string;
  location: 'verified' | 'missing' | 'unknown';
  ownerChat?: string;
  draft?: string;
};

export type Continuations = {
  status: 'ready' | 'disabled' | 'unavailable' | 'stale';
  items: Continuation[];
};

// Keep the exact, inspectable reference in the ordinary editable draft. Never
// infer a session from the title, a project match or the selected AI profile.
export function referenceLine(provider: string, token: string) {
  return (
    '\n\nSelected ' +
    provider +
    ' session. Use read_ai_session with id "resume:' +
    token +
    '". If unavailable, stop and tell me.'
  );
}

export function splitReference(body: string) {
  const start = body.lastIndexOf('\n\nSelected ');
  if (start < 1) return;
  const line = body.slice(start);
  const provider = /^\n\nSelected (Claude Code|Codex|Antigravity) session\./.exec(line)?.[1];
  const token = /resume:([a-f0-9]{40})"/.exec(line)?.[1];
  if (!provider || !token || line !== referenceLine(provider, token)) return;
  return { provider, line, body: body.slice(0, start) };
}

// Keep attachment offsets relative to the visible text. Clearing the
// message or detaching the reference also removes it from the saved draft.
export function sessionComposer(
  draft: ReturnType<typeof import('../unfinished.svelte.ts').unfinished>
) {
  function edited(body: string) {
    return body.trim() ? body + (splitReference(draft.text)?.line ?? '') : body;
  }
  return {
    get entry() {
      return draft.entry;
    },
    get text() {
      return splitReference(draft.text)?.body ?? draft.text;
    },
    set text(body: string) {
      draft.text = edited(body);
    },
    get reference() {
      return splitReference(draft.text);
    },
    detach() {
      const linked = splitReference(draft.text);
      if (linked) draft.text = linked.body;
    },
    get files() {
      return draft.files;
    },
    attach(body: string, files: typeof draft.files) {
      draft.attach(edited(body), files);
    },
    edit: draft.edit,
    clear: draft.clear,
    setPassages: draft.setPassages,
    submit: draft.submit
  };
}
