// Known session paths only. Counts use dates alone, even for opaque conversation files.
import { lstat, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { AI_FOLDERS } from '../util/never-read.ts';
import { list } from '../util/fs.ts';

export const LOCAL_APPS = { cursor: 'Cursor', agy: 'Antigravity', chatgpt: 'ChatGPT Desktop' };
export const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type LocalSession = {
  cli: keyof typeof LOCAL_APPS;
  id: string;
  path: string;
  mtime: number;
  birth: number;
  project: string;
};

// Reject a link at any depth, including a redirected app or profile folder.
export async function localPath(home: string, ...parts: string[]): Promise<string | null> {
  const root = await realpath(home).catch(() => null);
  if (!root) return null;
  const path = join(root, ...parts);
  return (await realpath(path).catch(() => null)) === path ? path : null;
}

async function entries(dir: string | null) {
  if (!dir) return [];
  const r = await list(dir);
  return r.ok ? r.entries.filter((e) => !AI_FOLDERS.has(e.name.toLowerCase())) : [];
}

export async function localSessions(home: string): Promise<LocalSession[]> {
  const sessions = new Map<string, LocalSession>();
  async function add(cli: LocalSession['cli'], id: string, path: string | null, project = '') {
    if (!path || !SESSION_ID.test(id)) return;
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile()) return;
    const key = cli + ':' + id;
    if ((sessions.get(key)?.mtime ?? -1) < info.mtimeMs)
      sessions.set(key, {
        cli,
        id,
        path,
        project,
        mtime: info.mtimeMs,
        birth: info.birthtimeMs || info.mtimeMs
      });
  }

  const projects = await localPath(home, '.cursor', 'projects');
  for (const project of await entries(projects)) {
    if (!project.isDirectory()) continue;
    const parts = ['.cursor', 'projects', project.name, 'agent-transcripts'];
    for (const entry of await entries(await localPath(home, ...parts))) {
      const id = basename(entry.name, '.jsonl');
      if (!SESSION_ID.test(id)) continue;
      if (entry.isFile() && entry.name.endsWith('.jsonl'))
        await add('cursor', id, await localPath(home, ...parts, entry.name), project.name);
      else if (entry.isDirectory() && entry.name === id)
        await add('cursor', id, await localPath(home, ...parts, id, id + '.jsonl'), project.name);
    }
  }

  for (const app of ['antigravity', 'antigravity-cli']) {
    const base = ['.gemini', app];
    for (const file of await entries(await localPath(home, ...base, 'conversations'))) {
      if (file.isFile() && file.name.endsWith('.pb'))
        await add(
          'agy',
          basename(file.name, '.pb'),
          await localPath(home, ...base, 'conversations', file.name)
        );
    }
    for (const dir of await entries(await localPath(home, ...base, 'brain'))) {
      if (!dir.isDirectory() || !SESSION_ID.test(dir.name)) continue;
      const logs = [...base, 'brain', dir.name, '.system_generated', 'logs'];
      for (const file of ['transcript_full.jsonl', 'transcript.jsonl'])
        await add('agy', dir.name, await localPath(home, ...logs, file));
    }
  }

  const chat = ['Library', 'Application Support', 'com.openai.chat'];
  for (const dir of await entries(await localPath(home, ...chat))) {
    if (!dir.isDirectory() || !/^conversations-(?:v\d+-)?[\da-f-]+$/i.test(dir.name)) continue;
    for (const file of await entries(await localPath(home, ...chat, dir.name))) {
      if (!file.isFile() || !/\.(data|json)$/.test(file.name)) continue;
      await add(
        'chatgpt',
        file.name.split('.')[0],
        await localPath(home, ...chat, dir.name, file.name)
      );
    }
  }
  return [...sessions.values()];
}
