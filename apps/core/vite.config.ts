import { copyFileSync, globSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, isRunnableDevEnvironment, type Plugin } from 'vite';
import desktop from '../desktop/src-tauri/tauri.conf.json' with { type: 'json' };

// Uuli's core: the UI, the funnel's server side, memory and the MCP server, in
// one SvelteKit app on 127.0.0.1. Port 4600 unless UULI_PORT or PORT says otherwise.
// A build leaves the workspace packages out, so they ship whole beside the
// server and find their own files (the models, the migrations).
const port = Number(process.env.UULI_PORT || process.env.PORT) || 4600;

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

// Take maps out before adapter-node copies, indexes or compresses any public files.
const node = adapter();
const privateMaps: typeof node = {
  ...node,
  async adapt(builder) {
    const maps = builder.getBuildDirectory('symbols');
    rmSync(maps, { force: true, recursive: true });
    mkdirSync(maps, { mode: 0o700 });
    for (const [side, cwd] of [
      ['client', builder.getClientDirectory()],
      ['server', builder.getServerDirectory()]
    ]) {
      for (const file of globSync('**/*.map', { cwd })) {
        const target = join(maps, side, file);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(join(cwd, file), target);
      }
    }
    await node.adapt(builder);
    // Standalone processes resolve their scripts beside the compiled server chunks.
    copyFileSync('src/lib/server/live/generator.mjs', 'build/server/chunks/generator.mjs');
    copyFileSync('src/lib/server/ai/acp/stdio-helper.mjs', 'build/server/chunks/stdio-helper.mjs');
  }
};

export default defineConfig(({ command }) => ({
  define: {
    __UULI_VERSION__: JSON.stringify(desktop.version),
    __UULI_BUILD__: JSON.stringify(
      (process.env.UULI_BUILD_SHA ?? process.env.GITHUB_SHA)?.slice(0, 12) ?? null
    ),
    __UULI_LOCAL_REVEAL_DIAGNOSTICS__: process.env.UULI_LOCAL_REVEAL_DIAGNOSTICS === '1'
  },
  build: { sourcemap: 'hidden' },
  plugins: [tailwindcss(), sveltekit({ adapter: privateMaps }), signInLink()],
  server: { port, strictPort: true, host: '127.0.0.1' },
  preview: { port, strictPort: true, host: '127.0.0.1' },
  ssr: {
    // Native and WASM packages load from node_modules at run time, never bundled.
    // A chat's document renderers also load as their own packages.
    external: [
      '@electric-sql/pglite',
      '@huggingface/transformers',
      'onnxruntime-node',
      'pdfkit',
      'pdf-lib',
      'pptxgenjs',
      '@resvg/resvg-wasm',
      'pngjs'
    ]
  },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  environments:
    command === 'build'
      ? { ssr: { build: { rolldownOptions: { external: [/^@uuli\//] } } } }
      : undefined
}));
