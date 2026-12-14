// Which model Uuli reads meaning with, and reading everything again when it changes
// (docs/decisions/2026-12-04_uuli-reads-every-language.md). Two models are supported: bge-small-en
// (English) and multilingual-e5-small, the app's default since 2026-12-09
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md, part 4). The choice is the
// `embedder` setting; the server applies it as it starts. With none saved, the server saves the
// multilingual model once, and vectors stored with the English model are read again with it in the
// background, as a switch does. A choice the user made is kept. Changing it stores the choice, switches the model, then reads every
// stored vector again with the new one, in the background, in this order: what the user told Uuli
// and their rules first (they guard what leaves), then nodes, then the user's writing, then the
// passages. Going back is the same switch the other way: both models stay on the Mac.
//
// Nodes are read from the same text their writers used (items `label. text`, buckets
// `label: text`, the rest `text ?? label`); the next run writes them again from scratch anyway.
import { memory } from '@uuli/memory';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  usesPacks,
  assetsDir,
  embed,
  embedderName,
  EMBEDDERS,
  isEmbedderName,
  modelsPresent,
  setEmbedder,
  type EmbedderName
} from '@uuli/models';
import { ensureModel, searchPack } from './model-packs.ts';
import { embedText } from './passages/embed.ts';
import { embeddedClaims } from './truth/near.ts';
import { forgetBucketPrototypes } from './understand.ts';

export const EMBEDDER_SETTING = 'embedder';
const BATCH = 256;

export interface ReadAgain {
  model: EmbedderName;
  table: string;
  done: number;
  total: number;
  started: string;
  finished?: string;
  error?: string;
}

let progress: ReadAgain | null = null;
let running: Promise<void> | null = null;

/** Whether a model's weights are on this Mac. */
export function embedderPresent(name: EmbedderName): boolean {
  return existsSync(join(assetsDir(), EMBEDDERS[name].model, 'onnx', 'model_quantized.onnx'));
}

/** The model the app reads meaning with when nothing is saved: it reads every language. */
export const APP_EMBEDDER: EmbedderName = 'multilingual-e5-small';

/**
 * The saved choice, applied in this process. The server calls it before anything embeds. With no
 * choice saved, the once step: the multilingual model is saved as the choice, and when vectors
 * were stored with another model (an install from before 2026-12-09, on the English model), they
 * are read again with it in the background (`switchEmbedder`). Search reads with the new model at
 * once; rows not read again yet still answer, a little less well, until the read ends.
 */
export async function useSavedEmbedder(): Promise<EmbedderName> {
  const mem = await memory();
  const saved = await mem.getSetting<string>(EMBEDDER_SETTING);
  if (isEmbedderName(saved)) {
    if (usesPacks() || embedderPresent(saved)) setEmbedder(saved);
    return embedderName();
  }
  // A model pinned for this process (the eval, a test) is never saved as the user's.
  if (process.env.UULI_EMBEDDER || (!usesPacks() && !embedderPresent(APP_EMBEDDER)))
    return embedderName();
  if (embedderName() !== APP_EMBEDDER && (await anyVectors())) await switchEmbedder(APP_EMBEDDER);
  else {
    await mem.setSetting(EMBEDDER_SETTING, APP_EMBEDDER);
    setEmbedder(APP_EMBEDDER);
  }
  return embedderName();
}

/** Whether memory holds any stored vector yet: a fresh install holds none, so has none to redo. */
async function anyVectors(): Promise<boolean> {
  for (const t of await tables()) if ((await t.rows('', 1)).length) return true;
  return false;
}

export function embedderState(): {
  model: EmbedderName;
  models: { name: EmbedderName; present: boolean }[];
  embeddings: boolean;
  readAgain: ReadAgain | null;
} {
  return {
    model: embedderName(),
    models: (Object.keys(EMBEDDERS) as EmbedderName[]).map((name) => ({
      name,
      present: embedderPresent(name) || (usesPacks() && name !== 'multilingual-e5-base')
    })),
    embeddings: modelsPresent().embeddings,
    readAgain: progress
  };
}

/**
 * Switches the model and reads every stored vector again with it, in the background. Returns
 * false when the model's weights are not here. A switch while a read is running waits for it.
 */
export async function switchEmbedder(name: EmbedderName): Promise<boolean> {
  if (usesPacks() && name !== 'multilingual-e5-base') {
    try {
      await ensureModel(searchPack(name));
    } catch {
      return false;
    }
  }
  if (!embedderPresent(name)) return false;
  // Memory's columns are as wide as the model they were made with; a model of another width
  // (the base multilingual one, 768) needs a database made with it, never this switch.
  if (EMBEDDERS[name].dims !== EMBEDDERS[embedderName()].dims) return false;
  if (running) await running.catch(() => undefined);
  await (await memory()).setSetting(EMBEDDER_SETTING, name);
  setEmbedder(name);
  forgetBucketPrototypes();
  running = readAllAgain(name).finally(() => (running = null));
  return true;
}

/** Waits for a read that is running, for tests and scripts. */
export async function readAgainDone(): Promise<void> {
  await running;
}

interface Table {
  table: string;
  /** Rows with what was embedded, a page at a time. */
  rows: (after: string, limit: number) => Promise<{ id: string; text: string }[]>;
}

async function tables(): Promise<Table[]> {
  const db = (await memory()).db;
  const page =
    (sql: string) =>
    async (after: string, limit: number): Promise<{ id: string; text: string }[]> =>
      (await db.query<{ id: string; text: string }>(sql, [after, limit])).rows;
  return [
    { table: 'claims', rows: embeddedClaims },
    {
      table: 'guardrails',
      rows: page(
        `select id, phrase as text from guardrails where embedding is not null and id > $1 order by id limit $2`
      )
    },
    {
      table: 'nodes',
      rows: page(
        `select id, case when type = 'item' then label || '. ' || coalesce(text, '')
                         when type = 'bucket' then label || ': ' || coalesce(text, '')
                         else coalesce(text, label) end as text
           from nodes where embedding is not null and id > $1 order by id limit $2`
      )
    },
    {
      table: 'writing',
      rows: page(
        `select id, left(text, 1000) as text from writing where embedding is not null and id > $1 order by id limit $2`
      )
    },
    {
      table: 'passages',
      rows: async (after, limit) =>
        (
          await db.query<{ id: string; title: string | null; text: string }>(
            `select id, title, text from passages where embedding is not null and id > $1 order by id limit $2`,
            [after, limit]
          )
        ).rows.map((p) => ({ id: p.id, text: embedText(p) }))
    }
  ];
}

async function readAllAgain(name: EmbedderName): Promise<void> {
  const db = (await memory()).db;
  const all = await tables();
  progress = { model: name, table: '', done: 0, total: 0, started: new Date().toISOString() };
  const counts = await Promise.all(
    all.map(
      async (t) =>
        (
          await db.query<{ n: number }>(
            `select count(*)::int as n from ${t.table} where embedding is not null`
          )
        ).rows[0].n
    )
  );
  progress.total = counts.reduce((a, b) => a + b, 0);
  try {
    for (const t of all) {
      progress.table = t.table;
      let after = '';
      for (;;) {
        // A newer switch took over: this read stops, and the newer one reads everything again.
        if (embedderName() !== name) return;
        const rows = await t.rows(after, BATCH);
        if (!rows.length) break;
        const vectors = await embed(rows.map((r) => r.text));
        await db.query(
          `update ${t.table} as t set embedding = v.e::vector
             from (select unnest($1::text[]) as id, unnest($2::text[]) as e) as v
            where t.id = v.id`,
          [rows.map((r) => r.id), vectors.map((v) => JSON.stringify(v))]
        );
        progress.done += rows.length;
        after = rows[rows.length - 1].id;
      }
    }
    progress.finished = new Date().toISOString();
    console.log(`uuli: read ${progress.done} vectors again with ${name}`);
  } catch (e) {
    progress.error = e instanceof Error ? e.message : String(e);
    console.error('uuli: reading vectors again failed', e);
  }
}
