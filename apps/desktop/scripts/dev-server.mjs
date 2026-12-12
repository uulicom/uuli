// The debug shell runs this from apps/core. If the checkout lacks the launcher, stop
// instead of opening a server that could change the installed app's AI registrations.
import { createServer } from 'vite';
import { configureDev } from './dev-profile.mjs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';

const { profile, port } = configureDev(
  process.env,
  join(homedir(), 'Library/Application Support'),
  tmpdir()
);
const vite = await createServer({
  // SvelteKit logs sign-in URLs at info level. Keep those keys out of the Dev log.
  logLevel: 'warn',
  cacheDir: 'node_modules/.vite-uuli-' + profile,
  server: { host: '127.0.0.1', port, strictPort: true, open: false },
  clearScreen: false
});
await vite.listen();
