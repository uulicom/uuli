// Only Node built-ins before the disposable home is in place.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ViteDevServer } from 'vite';

export function previewPort(value = process.env.PORT) {
  if (value === undefined) return 4689;
  if (!/^\d+$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
    throw Error('Use a port between 1024 and 65535.');
  return Number(value);
}

export function previewProfile(port: number) {
  const root = mkdtempSync(join(tmpdir(), 'uuli-preview-'));
  const remove = () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  try {
    const home = join(root, 'home');
    const temp = join(root, 'tmp');
    mkdirSync(home);
    mkdirSync(temp);
    // Keep host logins, PATH, launch flags and desktop settings out of this process.
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'Roaming'),
      LOCALAPPDATA: join(home, 'Local'),
      PATH: '',
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
      HOST: '127.0.0.1',
      PORT: String(port),
      NODE_ENV: 'development',
      UULI_SANDBOX: '1',
      UULI_DB: 'pglite'
    };
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
    return { root, env, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

export async function seedPreview(profile: ReturnType<typeof previewProfile>) {
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, profile.env);
  const { childHome } = await import('./child-home.ts');
  childHome(profile.root);
  await import('./seed-demo.ts');
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  // The screenshot seed normally shows an invented provider and enabled collection.
  await mem.setSetting('access', { sources: {}, folders: [], privateMode: true });
  const { saveState } = await import('#lib/server/watch/state.ts');
  await saveState({ on: false, pausedUntil: null, aiSort: false, aiSortChosen: true });
}

async function launch() {
  const port = previewPort();
  const profile = previewProfile(port);
  process.once('exit', profile.remove);
  let server: ViteDevServer | undefined;
  let stopping = false;
  async function stop(code: number) {
    if (stopping) return;
    stopping = true;
    try {
      const http = server?.httpServer;
      if (http && 'closeAllConnections' in http) http.closeAllConnections();
      await server?.close();
      const { closeMemoryIfOpen } = await import('@uuli/memory');
      await closeMemoryIfOpen();
      process.exit(code);
    } catch {
      process.exit(1);
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, () => void stop(0));
  try {
    await seedPreview(profile);
    const { createServer, isRunnableDevEnvironment } = await import('vite');
    const { sveltekit } = await import('@sveltejs/kit/vite');
    const { default: tailwindcss } = await import('@tailwindcss/vite');
    // This configuration is only ever passed to createServer. No build or desktop flag selects it.
    server = await createServer({
      configFile: false,
      envDir: false,
      define: {
        __UULI_VERSION__: JSON.stringify('preview'),
        __UULI_BUILD__: 'null',
        __UULI_LOCAL_REVEAL_DIAGNOSTICS__: 'false'
      },
      plugins: [
        tailwindcss(),
        sveltekit({
          env: { dir: profile.env.HOME },
          outDir: '.svelte-kit/preview',
          files: { hooks: { server: realpathSync('scripts/preview-hooks.server.ts') } }
        })
      ],
      server: { host: '127.0.0.1', port, strictPort: true },
      optimizeDeps: { exclude: ['@electric-sql/pglite'] }
    });
    await server.listen();
    const ssr = server.environments.ssr;
    if (!isRunnableDevEnvironment(ssr)) throw Error('No preview server environment.');
    console.log('Fictional Defender preview. Use the local sign-in link. Stop with Ctrl+C.');
    const auth = await ssr.runner.import<typeof import('#lib/server/sign-in.ts')>(
      '/src/lib/server/sign-in.ts'
    );
    await auth.startSignIn({ port });
  } catch (error) {
    console.error(error);
    await stop(1);
  }
}

if (import.meta.main) await launch();
