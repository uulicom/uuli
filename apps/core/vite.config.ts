import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, isRunnableDevEnvironment, type Plugin } from 'vite';

// Uuli's core: the UI, the funnel's server side, memory and the MCP server, in
// one SvelteKit app on 127.0.0.1. Port 4600 unless UULI_PORT says otherwise.
// A build leaves the workspace packages out, so they ship whole beside the
// server and find their own files (the models, the migrations).
const port = Number(process.env.UULI_PORT) || 4600;

// `vite dev`: the sign-in link, printed as the server starts, not at the first request. The key
// is made in the same module the hooks use (src/lib/server/sign-in.ts), through SvelteKit's runner.
const signInLink = (): Plugin => ({
  name: 'uuli-sign-in',
  apply: 'serve',
  configureServer(server) {
    server.httpServer?.once('listening', () => {
      const ssr = server.environments.ssr;
      if (!isRunnableDevEnvironment(ssr)) return;
      ssr.runner
        .import('/src/lib/server/sign-in.ts')
        .then((m: typeof import('./src/lib/server/sign-in.ts')) => m.startSignIn({ port }))
        .catch((e: unknown) => console.error('uuli: could not make the sign-in key', e));
    });
  }
});
export default defineConfig(({ command }) => ({
  define: { __UULI_LOCAL_REVEAL_DIAGNOSTICS__: process.env.UULI_LOCAL_REVEAL_DIAGNOSTICS === '1' },
  plugins: [tailwindcss(), sveltekit({ adapter: adapter() }), signInLink()],
  server: { port, strictPort: true, host: '127.0.0.1' },
  preview: { port, strictPort: true, host: '127.0.0.1' },
  ssr: {
    // Native and WASM packages load from node_modules at run time, never bundled.
    // pdfkit and pdf-lib too: a chat's documents (live/document.ts, live/kit.ts), as their own packages.
    external: [
      '@electric-sql/pglite',
      '@huggingface/transformers',
      'onnxruntime-node',
      'pdfkit',
      'pdf-lib'
    ]
  },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  environments:
    command === 'build'
      ? { ssr: { build: { rolldownOptions: { external: [/^@uuli\//] } } } }
      : undefined
}));
