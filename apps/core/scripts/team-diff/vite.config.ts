// The shared Team diff with sample data, in a browser. From the repo root:
//   npx vite --config apps/core/scripts/team-diff/vite.config.ts --host 127.0.0.1 --port 4700
// Open /check to run the checks, or /check/run for only those on the real team panel.
// Open /run to use that panel, /docked, /standalone, /conflict, /long or /moved for the diff alone,
// and /rtl for right to left.
// Put /still before a view to skip its motion for a screenshot.
// Every request is answered here, so nothing is read from this computer.
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import type { MergeReview } from '../../src/lib/chats/merge-review.ts';
import { files, longPatch, longReview, newerPatch, patch, review } from './sample.ts';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const reviews: Record<string, MergeReview> = {
  conflict: review,
  long: longReview,
  moved: { ...review, moved: ['search'] }
};
const details = {
  profiles: [],
  linked: false,
  previews: [],
  stages: [],
  steps: [],
  events: [],
  receipt: { changedFiles: files }
};
let failNext = false;
let newer = false;
// The team's own state on the server, for the checks that run the real team panel.
let version = 1;
let outage = false;
let holdNext = false;
let held: (() => void) | undefined;
const api: Plugin = {
  name: 'sample-api',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (!url.pathname.startsWith('/api/')) return next();
      const diff = url.searchParams.has('path');
      if (url.pathname === '/api/fail-next') failNext = true;
      else if (url.pathname === '/api/newer') newer = url.searchParams.has('on');
      else if (url.pathname === '/api/run') {
        version = Number(url.searchParams.get('version') ?? 1);
        outage = url.searchParams.has('outage');
      } else if (url.pathname === '/api/hold') holdNext = true;
      else if (url.pathname === '/api/release') {
        holdNext = false;
        held?.();
        held = undefined;
      } else if (outage && url.searchParams.has('details')) res.statusCode = 503;
      else if (diff && failNext) {
        failNext = false;
        res.statusCode = 500;
      }
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      const text = url.searchParams.get('path')?.includes('very-long')
        ? longPatch
        : newer
          ? newerPatch
          : patch;
      const body = JSON.stringify(
        diff
          ? { patch: text }
          : url.pathname === '/api/agents/merge'
            ? { review: reviews[url.searchParams.get('task') ?? ''] ?? null }
            : url.pathname === '/api/agents'
              ? { ...details, version }
              : {}
      );
      if (diff && holdNext) {
        holdNext = false;
        held = () => res.end(body);
      } else res.end(body);
    });
  }
};
export default defineConfig({
  root: at('.'),
  define: { __UULI_VERSION__: '"0.0.0"', __UULI_BUILD__: '"check"' },
  resolve: {
    alias: {
      '#lib': at('../../src/lib'),
      '$app/navigation': at('./app.ts'),
      '$app/state': at('./app.ts')
    }
  },
  server: { fs: { allow: [at('../../../..')] } },
  plugins: [api, svelte({ configFile: false }), tailwind()]
});
