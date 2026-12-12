#!/usr/bin/env node
// Moves an ONNX model's weights into a file of their own beside it, so ONNX Runtime
// maps them from disk instead of copying them into memory. The numbers do not change: the same
// bytes, in another file. For a multilingual model that is about 250 MB less RAM, because its
// 250,000-word table is read only a row at a time.
//   node split-weights.mjs                every model Uuli loads with `mappedOptions` (src/light.ts)
//   node split-weights.mjs <model.onnx>   one model: writes <model.onnx>_data, rewrites <model.onnx>
// A model already split is left as it is, so running it again is safe. `npm run fetch` runs it.
// No dependencies: ONNX files are protocol buffers, and only these fields matter here:
// ModelProto.graph = 7, GraphProto.initializer = 5, and in a TensorProto raw_data = 9,
// external_data = 13 and data_location = 14.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SMALLEST = 1024; // smaller tensors stay in the graph, as onnx's own tool leaves them
const ALIGN = 16384; // each table starts on a page (16 KB on Apple silicon), so it maps cleanly

function varint(buf, at) {
  let n = 0n;
  let shift = 0n;
  for (;;) {
    const b = buf[at++];
    n |= BigInt(b & 0x7f) << shift;
    if (b < 0x80) return [n, at];
    shift += 7n;
  }
}

function putVarint(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

/** The fields of one message, in order, each with its raw bytes so it can be written back. */
function fields(buf) {
  const out = [];
  let at = 0;
  while (at < buf.length) {
    const start = at;
    const [key, a] = varint(buf, at);
    at = a;
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    let body = null;
    if (wire === 0) [, at] = varint(buf, at);
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const [len, b] = varint(buf, at);
      body = buf.subarray(b, b + Number(len));
      at = b + Number(len);
    } else throw new Error(`split-weights: wire type ${wire} is not in an ONNX file`);
    out.push({ field, wire, body, raw: buf.subarray(start, at) });
  }
  return out;
}

const bytesField = (field, body) =>
  Buffer.concat([putVarint((field << 3) | 2), putVarint(body.length), body]);
const varintField = (field, n) => Buffer.concat([putVarint(field << 3), putVarint(n)]);
const entry = (k, v) =>
  bytesField(13, Buffer.concat([bytesField(1, Buffer.from(k)), bytesField(2, Buffer.from(v))]));

export function splitWeights(path) {
  const dataName = basename(path) + '_data';
  const dataPath = path + '_data';
  if (existsSync(dataPath)) return false;
  const model = fields(readFileSync(path));
  const chunks = [];
  let offset = 0;
  const tensor = (t) => {
    const parts = fields(t);
    const raw = parts.find((p) => p.field === 9);
    if (!raw || raw.body.length < SMALLEST || parts.some((p) => p.field === 14)) return t;
    const pad = (ALIGN - (offset % ALIGN)) % ALIGN;
    if (pad) chunks.push(Buffer.alloc(pad));
    offset += pad;
    chunks.push(raw.body);
    const kept = parts.filter((p) => p.field !== 9).map((p) => p.raw);
    const out = Buffer.concat([
      ...kept,
      entry('location', dataName),
      entry('offset', String(offset)),
      entry('length', String(raw.body.length)),
      varintField(14, 1)
    ]);
    offset += raw.body.length;
    return out;
  };
  const graph = (g) =>
    Buffer.concat(fields(g).map((p) => (p.field === 5 ? bytesField(5, tensor(p.body)) : p.raw)));
  const out = Buffer.concat(
    model.map((p) => (p.field === 7 ? bytesField(7, graph(p.body)) : p.raw))
  );
  writeFileSync(dataPath, Buffer.concat(chunks));
  writeFileSync(path + '.tmp', out);
  renameSync(path + '.tmp', path);
  return true;
}

/** The embedding models and Uuli's own (reactions, moments, the shared heads), where present. */
export function modelFiles(assets) {
  const folders = ['bge-small-en-v1.5', 'multilingual-e5-small', 'multilingual-e5-base']
    .map((m) => join(assets, 'Xenova', m))
    .concat(
      existsSync(join(assets, 'uuli'))
        ? readdirSync(join(assets, 'uuli')).map((m) => join(assets, 'uuli', m))
        : []
    );
  return folders.map((f) => join(f, 'onnx', 'model_quantized.onnx')).filter((f) => existsSync(f));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
  const files = process.argv.length > 2 ? process.argv.slice(2) : modelFiles(assets);
  for (const p of files) console.log(`${p}: ${splitWeights(p) ? 'split' : 'already split'}`);
}
