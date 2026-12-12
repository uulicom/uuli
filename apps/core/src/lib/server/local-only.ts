// The server answers only requests addressed to this Mac. A web page can point a name it owns at
// 127.0.0.1 (DNS rebinding), so a request whose Host is not one of this Mac's names is refused.

/** This Mac's own names for itself, as a URL's hostname gives them. */
export function isLocalHost(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

/**
 * A 403 for a request whose Host header is missing, unreadable or not this Mac; null otherwise.
 * Reads the header, not `event.url`, which adapter-node may build from `ORIGIN`.
 */
export function foreignHost(request: Request): Response | null {
  const host = request.headers.get('host');
  const url = host ? URL.parse(`http://${host}`) : null;
  return url && isLocalHost(url.hostname) ? null : new Response('forbidden', { status: 403 });
}
