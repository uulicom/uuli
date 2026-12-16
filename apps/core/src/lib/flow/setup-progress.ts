import type { SetupDraft } from './setup-draft.ts';

// Write in order so a slow earlier save cannot roll back the next screen or undo a reset.
export function setupProgress(send = fetch) {
  return orderedProgress<SetupDraft | null>('/api/onboarding', send);
}

export function revealProgress(send = fetch) {
  return orderedProgress<{ run: string; beat: string | null }>('/api/reveal', send);
}

function orderedProgress<T>(path: string, send: typeof fetch) {
  let last: string | undefined = 'null';
  let done = Promise.resolve(true);

  function save(draft: T) {
    const body = JSON.stringify(draft);
    if (body === last) return done;
    last = body;
    done = done.then(async () => {
      const ok = await send(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body,
        // WebKit limits outstanding keepalive bodies to 64 KiB.
        keepalive: new TextEncoder().encode(body).length < 64 * 1024
      }).then(
        (r) => r.ok,
        () => false
      );
      if (!ok && last === body) last = undefined;
      return ok;
    });
    return done;
  }

  return {
    save,
    flush: () => done,
    reset: () => {
      last = 'null';
    }
  };
}
