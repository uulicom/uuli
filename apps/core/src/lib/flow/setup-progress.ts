import type { SetupDraft } from './setup-draft.ts';

// Write in order so a slow earlier save cannot roll back the next screen or undo a reset.
export function setupProgress(send = fetch) {
  let last: string | undefined = 'null';
  let done = Promise.resolve(true);

  function save(draft: SetupDraft | null) {
    const body = JSON.stringify(draft);
    if (body === last) return done;
    last = body;
    done = done.then(async () => {
      const ok = await send('/api/onboarding', {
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
