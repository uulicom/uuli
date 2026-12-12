// Well-known command-line tools on the login PATH, and global npm packages,
// by name. The list is fixed so a stray script name never becomes a "tool".
import { join } from 'node:path';
import { delimiterOf, findTool, os, type Os } from '@uuli/platform';
import { run } from '../util/exec.ts';
import { list } from '../util/fs.ts';

/** About 150 notable developer and creative command-line tools, by the name you type. */
export const NOTABLE_CLIS: readonly string[] = `
node deno bun npm pnpm yarn npx corepack nvm fnm volta
python3 pip3 pipx uv poetry conda pyenv ruff black jupyter
ruby gem bundle rbenv rails go cargo rustc rustup zig swift java javac gradle mvn kotlin
dotnet php composer elixir mix erl ghc stack cabal ocaml opam lua julia R
git gh glab git-lfs lazygit tig delta hub
docker podman colima kubectl helm k9s minikube kind terraform tofu pulumi ansible vagrant packer
aws gcloud az doctl flyctl heroku vercel netlify wrangler firebase supabase railway render
psql mysql redis-cli mongosh sqlite3 duckdb pgcli
vim nvim emacs hx micro nano code cursor zed subl
tmux zellij screen fzf rg fd bat eza lsd zoxide jq yq htop btop glances tree watch
curl httpie xh wget ngrok tailscale mosh
ffmpeg ffprobe yt-dlp imagemagick magick convert gifsicle exiftool sox lame flac whisper
blender openscad prusa-slicer orca-slicer inkscape gimp krita darktable
pandoc typst latexmk pdflatex xelatex hugo jekyll zola mkdocs
claude codex aider gemini ollama llm lmstudio mlx_lm
stripe twilio sentry-cli posthog
cmake make ninja bazel meson clang gcc
tauri expo eas fastlane xcodes pod flutter dart adb
`
  .split(/\s+/)
  .filter(Boolean);

/**
 * A command's name as typed, from its file name. On Windows a command is a program or a
 * launcher script (`git.exe`, `npm.cmd`), and names ignore case.
 */
export function commandName(file: string, o: Os = os): string {
  if (o !== 'win32') return file;
  return file.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/** Allowlisted names found in the PATH folders, in allowlist order. */
export async function notableClis(dirs: string[], o: Os = os): Promise<string[]> {
  const present = new Set<string>();
  for (const dir of dirs) {
    const r = await list(dir);
    if (r.ok) for (const e of r.entries) present.add(commandName(e.name, o));
  }
  return NOTABLE_CLIS.filter((n) => present.has(commandName(n, o)));
}

/** Package names from `npm ls -g --depth=0 --json`, without npm itself. */
export function npmGlobalNames(json: string): string[] {
  try {
    const j = JSON.parse(json) as { dependencies?: Record<string, unknown> };
    return Object.keys(j.dependencies ?? {}).filter((n) => n !== 'npm' && n !== 'corepack');
  } catch {
    return [];
  }
}

/** Global npm packages, asked of the npm on the login PATH. Offline: npm ls reads the disk only. */
export async function npmGlobals(dirs: string[]): Promise<string[] | null> {
  if (os === 'win32') return npmGlobalsOnWindows(dirs);
  for (const dir of dirs) {
    const npm = join(dir, 'npm');
    const r = await run(npm, ['ls', '-g', '--depth=0', '--json', '--offline'], {
      timeoutMs: 20_000,
      env: {
        ...process.env,
        PATH: [dir, ...dirs].join(':'),
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false'
      }
    });
    if (r.stdout.trim().startsWith('{')) return npmGlobalNames(r.stdout);
  }
  return null;
}

/**
 * On Windows npm is a launcher script, which Node starts only through a shell, so the script it
 * names is run with Node directly (`findTool`).
 */
async function npmGlobalsOnWindows(dirs: string[]): Promise<string[] | null> {
  const npm = findTool('npm', dirs, 'win32');
  if (!npm) return null;
  // Windows spells it Path; a second PATH key beside it would leave which one wins to chance.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')
  );
  const r = await run(npm.file, [...npm.args, 'ls', '-g', '--depth=0', '--json', '--offline'], {
    timeoutMs: 20_000,
    env: {
      ...env,
      PATH: dirs.join(delimiterOf('win32')),
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false'
    }
  });
  return r.stdout.trim().startsWith('{') ? npmGlobalNames(r.stdout) : null;
}
