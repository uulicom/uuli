// V8 and WebKit expose different stack formats. Only take generated module positions.
// Ignore the error message, names, origins, query strings and host file paths.
export function positions(error: unknown, side: 'server' | 'client') {
  try {
    if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
    const result: { base: string; line: number; column: number }[] = [];
    for (const line of error.stack.slice(0, 16384).split('\n')) {
      const match =
        side === 'client'
          ? /(?:^|@|\(|\s)(?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|tauri:\/\/localhost)\/_app\/immutable\/(?:chunks|nodes|entry)\/([a-zA-Z0-9_.-]{1,128}\.js):(\d{1,7}):(\d{1,7})\)?$/.exec(
              line
            )
          : /^\s+at (?:.+? \()?(?:file:\/\/)?\/[^?#\n]*\/(?:build\/server|\.svelte-kit\/output\/server|server\/chunks|build|\.svelte-kit|apps\/core\/src)\/(?:[^?#\n]*\/)?([a-zA-Z0-9_.+-]{1,128}\.(?:js|mjs|ts)):(\d{1,7}):(\d{1,7})\)?$/.exec(
              line
            );
      if (!match || !Number(match[2]) || !Number(match[3])) continue;
      const entry =
        side === 'server'
          ? /\/(entries\/(?:[a-zA-Z0-9_.()+\[\]-]+\/)*[a-zA-Z0-9_.+-]+\.js):\d+:\d+\)?$/.exec(line)
          : null;
      result.push({
        base: entry?.[1] ?? match[1],
        line: Number(match[2]),
        column: Number(match[3])
      });
      if (result.length === 12) break;
    }
    return result;
  } catch {
    return [];
  }
}
