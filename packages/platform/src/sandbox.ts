// The sandbox: a test (node --test sets NODE_TEST_CONTEXT, children too), the eval or a hand-check
// server (UULI_SANDBOX=1) on a real Mac. No request leaves, secrets stay in memory, the account
// name is not read, no AI app or ElevenLabs is asked and no scan reads the real home; bundled
// models still load. Every place that refuses asks `isSandboxed`.

/**
 * True in a sandbox: under node --test, or with UULI_SANDBOX set to exactly '1'. Any other value
 * ('0', 'true', empty) leaves the process as it is, so a typo never looks like a sandbox.
 */
export function isSandboxed(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.NODE_TEST_CONTEXT || env.UULI_SANDBOX === '1';
}

/** This computer's own addresses: a request to one never leaves it. */
function isLoopback(hostname: string): boolean {
  // URL keeps the brackets around an IPv6 address and has already normalised IPv4 spellings.
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** The address a fetch would go to, or null when it is not a URL (fetch then rejects it itself). */
function hostOf(input: Parameters<typeof fetch>[0]): string | null {
  const href = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  try {
    return new URL(href).hostname;
  } catch {
    // Not an absolute URL: the real fetch rejects it without a lookup, so nothing can leave.
    return null;
  }
}

/**
 * Refuses every fetch to a host but this computer, before any name is looked up, so a sandboxed
 * process cannot reach ElevenLabs or any other service, even through a key someone left in it.
 */
function guardNetwork(): void {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const host = hostOf(input);
    if (host !== null && !isLoopback(host))
      return Promise.reject(
        new TypeError(`In a sandbox no request leaves this computer (${host})`)
      );
    return real(input, init);
  };
}

// Once, when the platform first loads.
if (isSandboxed()) guardNetwork();
