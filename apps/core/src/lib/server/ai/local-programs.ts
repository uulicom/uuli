import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathList } from '@uuli/platform';
import type { AgentChoice } from '@uuli/contract';
import { loginServers, LOOKUP_SERVER } from '../agent-tools.ts';
import { readHome } from '../homes.ts';

type Launch = { command: string; args: string[]; env: Record<string, string>; cwd: string };
export type Program = { name: string; id: string; launch: Launch };
const safe = (s: unknown): s is string => typeof s === 'string' && !/[\p{Cc}\p{Cf}]|\$\{/u.test(s);

// Only user-scope definitions. Never consult a chat directory, project config or shell.
async function resolveCommand(command: string, path: string) {
  const names = isAbsolute(command)
    ? [command]
    : /^[\w.-]+$/.test(command)
      ? path
          .split(delimiter)
          .filter(isAbsolute)
          .map((dir) =>
            join(
              dir,
              process.platform === 'win32' && !/\.exe$/i.test(command) ? command + '.exe' : command
            )
          )
      : [];
  for (const name of names) {
    try {
      const file = await realpath(name);
      if (!safe(file) || (process.platform === 'win32' && !/\.exe$/i.test(file))) return;
      await access(file, constants.X_OK);
      const info = await stat(file);
      if (!info.isFile() || info.size > 256 * 1024 * 1024) return;
      return file;
    } catch {
      /* Try the next absolute PATH entry. */
    }
  }
}

// The approval binds the selected profile, definition (including hidden values),
// resolved executable and its contents. Neither launch arguments nor env leave the server.
export async function localPrograms(agent: AgentChoice, only?: string[]) {
  const home = readHome();
  const programs: Program[] = [];
  if (agent.cli !== 'claude' || !home) return programs;
  const servers = loginServers(agent);
  let path: string | undefined;
  for (const [name, value] of Object.entries(servers)) {
    if (
      (only && !only.includes(name)) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name) ||
      name.includes('__') ||
      name in Object.prototype ||
      ['codex_apps', 'uuli-transfer', LOOKUP_SERVER].includes(name) ||
      !value ||
      typeof value !== 'object'
    )
      continue;
    const { type, command, args = [], env = {} } = value as Record<string, unknown>;
    if (
      (type !== undefined && type !== 'stdio') ||
      !safe(command) ||
      !command ||
      Object.keys(value).some((k) => !['type', 'command', 'args', 'env'].includes(k)) ||
      !Array.isArray(args) ||
      !args.every(safe) ||
      !env ||
      typeof env !== 'object' ||
      Array.isArray(env) ||
      !Object.entries(env).every(
        ([k, v]) =>
          /^[A-Za-z_]\w*$/.test(k) &&
          !/^(HOME$|PATH$|USERPROFILE$|UULI_|NODE_OPTIONS$|DYLD_|LD_)/i.test(k) &&
          safe(v)
      )
    )
      continue;
    try {
      path ??= (await pathList()).split(delimiter).filter(isAbsolute).join(delimiter);
      const file = await resolveCommand(command, path);
      if (!file) continue;
      const launch = {
        command: file,
        args,
        env: { HOME: home, PATH: path, ...(env as Record<string, string>) },
        cwd: home
      };
      const hash = createHash('sha256').update(
        JSON.stringify([agent.profileDir ?? '', name, command, launch])
      );
      for await (const block of createReadStream(file)) hash.update(block);
      const id = hash.digest('hex');
      programs.push({ name, id, launch });
    } catch {
      /* A missing or inaccessible executable isn't eligible for approval. */
    }
  }
  return programs;
}

export async function programChoices(agent: AgentChoice, approved: Record<string, string> = {}) {
  const programs = await localPrograms(agent);
  const choices = programs.map(({ name, id, launch }) => ({
    name,
    id,
    executable: launch.command,
    arguments: launch.args.length,
    variables: Object.keys(launch.env).filter((k) => !['HOME', 'PATH'].includes(k)).length,
    enabled: approved[name] === id
  }));
  for (const [name, id] of Object.entries(approved))
    if (!choices.some((p) => p.name === name && p.enabled))
      choices.push({ name, id, executable: '', arguments: 0, variables: 0, enabled: true });
  return choices;
}
