// Trusted worker. Only QuickJS evaluates the model's program. No guest callbacks, host
// objects, filesystem, module loader or environment are wired into its WebAssembly memory.
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { unzipSync, strFromU8 } from 'fflate';
import { SaxesParser } from 'saxes';

const require = createRequire(import.meta.url);
const LIMIT = 24 * 1024 * 1024;
const libraries = [
  join(dirname(require.resolve('fflate')), '../umd/index.js'),
  join(dirname(require.resolve('pptxgenjs')), 'pptxgen.bundle.js'),
  join(dirname(require.resolve('pdf-lib')), '../dist/pdf-lib.min.js')
];
const prelude = `
const self = globalThis;
function joinWav(clips,gap=0) {
  function bad(){throw Error('Matching PCM WAV files required')}
  if(!clips.length||!Number.isFinite(gap)||gap<0)bad();
  const parts=clips.map(bytes=>{
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const u32=i=>view.getUint32(i,true);
    const u16=i=>view.getUint16(i,true);
    if(u32(0)!==0x46464952||u32(8)!==0x45564157)bad();
    let fmt,data;
    for(let i=12;i+8<=bytes.length;){
      const n=u32(i+4),start=i+8;
      if(start+n>bytes.length)bad();
      if(u32(i)===0x20746d66&&n>=16)fmt=start;
      if(u32(i)===0x61746164)data=bytes.subarray(start,start+n);
      i=start+n+(n%2);
    }
    if(!fmt||!data||!data.length||u16(fmt)!==1)bad();
    const rate=u32(fmt+4),align=u16(fmt+12),bits=u16(fmt+14);
    if(!rate||!align||![8,16,24,32].includes(bits)||align*8!==u16(fmt+2)*bits||u32(fmt+8)!==rate*align||data.length%align)bad();
    return {fmt:bytes.subarray(fmt,fmt+16),data,rate,align,bits};
  });
  const {fmt,rate,align,bits}=parts[0];
  if(parts.some(p=>p.fmt.some((b,i)=>b!==fmt[i])))bad();
  const pause=Math.round(gap*rate)*align;
  const size=parts.reduce((n,p)=>n+p.data.length,0)+pause*(parts.length-1);
  if(size>24*1024*1024-45)bad();
  const out=new Uint8Array(44+size+size%2),v=new DataView(out.buffer);
  const set=(i,x)=>v.setUint32(i,x,true);
  set(0,0x46464952);set(4,out.length-8);set(8,0x45564157);
  set(12,0x20746d66);set(16,16);out.set(fmt,20);set(36,0x61746164);set(40,size);
  let at=44;
  for(const p of parts){
    if(at!==44){if(bits===8)out.fill(128,at,at+pause);at+=pause;}
    out.set(p.data,at);at+=p.data.length;
  }
  return out;
}
const console = { log(){}, warn(){}, error(){}, info(){}, debug(){} };
const setTimeout = (fn, delay, ...args) => Promise.resolve().then(()=>fn(...args));
const setImmediate = (fn, ...args) => setTimeout(fn, 0, ...args);
function clearTimeout(){}
function clearImmediate(){}
`;
/** @param {string} code */
const wrap = (code) => `
(async function(){
  const images = pictures.map(p=>p.data);\n  const files = inputBuffers.map(b=>new Uint8Array(b));
  const result = await (async function(){
    ${code}
  })();
  let bytes = result;
  if(result instanceof PptxGenJS) bytes=await result.write({outputType:"uint8array",compression:true});
  else if(result instanceof PDFLib.PDFDocument) bytes=await result.save();
  else if(result instanceof JSZip) bytes=await result.generateAsync({type:"uint8array"});
  else if(typeof result==="string") bytes=fflate.strToU8(result);
  if(bytes instanceof ArrayBuffer) return bytes;
  if(bytes instanceof Uint8Array) return bytes.slice().buffer;
  throw TypeError("Return a file");
})()`;

class GenerationError extends Error {}
/** @param {string} message
 * @returns {never}
 */
function failure(message) {
  throw new GenerationError(message);
}

/** @param {{code:string, pictures: {width:number,height:number,data:string}[],sources?:Uint8Array[]}} input */
async function run({ code, pictures, sources = [] }) {
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const rt = engine.newRuntime();
  rt.setMemoryLimit(192 * 1024 * 1024);
  rt.setMaxStackSize(768 * 1024);
  const end = Date.now() + 15000;
  rt.setInterruptHandler(() => Date.now() > end);
  const vm = rt.newContext();
  // Only pass copied primitives across the boundary. Error messages from the guest
  // are untrusted and never travel in a tool response.
  /** @param {import('quickjs-emscripten-core').QuickJSHandle} error
   * @returns {never}
   */
  function fail(error) {
    const message = vm.getString(error).slice(0, 180);
    if (/interrupt|out of memory|stack overflow/i.test(message) || Date.now() > end)
      failure('The generator exceeded its time or memory limit. Simplify the program.');
    if (message.includes('Matching PCM WAV files required'))
      failure(
        'Use matching PCM WAV clips with the same rate, bit depth and channel count, up to 24 MB combined.'
      );
    if (message.includes('Return a file'))
      failure('Return a deck, PDF, ZIP, text, Uint8Array or ArrayBuffer.');
    const name = /^(SyntaxError|ReferenceError|TypeError|RangeError):/.exec(message)?.[1];
    const line = vm.getString(vm.getProp(error, 'stack')).match(/design.js:(\d+)/)?.[1];
    failure(
      (name || 'The generator failed') +
        (line ? ' near line ' + Math.max(1, Number(line) - 4) : '') +
        '. Check the code and available libraries.'
    );
  }
  /** @param {string} source
   * @param {string} filename
   */
  function evaluate(source, filename) {
    const result = vm.evalCode(source, filename, { type: 'global' });
    if (result.error) fail(result.error);
    return result.value;
  }
  evaluate(prelude, 'globals.js').dispose();
  // QuickJS needs parentheses around the hex literal in JSZip's toFixed probe.
  for (const file of libraries)
    evaluate(
      readFileSync(file, 'utf8').replace(
        '0xde0b6b3a7640080.toFixed',
        '(0xde0b6b3a7640080).toFixed'
      ),
      'library.js'
    ).dispose();
  evaluate(
    'class TextEncoder {encode(s){return fflate.strToU8(String(s))}}; class TextDecoder {decode(b){return fflate.strFromU8(new Uint8Array(b))}}',
    'encoding.js'
  ).dispose();
  const inputs = vm.newArray();
  for (const [i, picture] of pictures.entries()) {
    const value = vm.newObject();
    for (const [key, item] of Object.entries(picture)) {
      const field = typeof item === 'number' ? vm.newNumber(item) : vm.newString(item);
      vm.setProp(value, key, field);
      field.dispose();
    }
    vm.setProp(inputs, i, value);
    value.dispose();
  }
  vm.setProp(vm.global, 'pictures', inputs);
  inputs.dispose();
  const files = vm.newArray();
  for (const [i, bytes] of sources.entries()) {
    const copy = vm.newArrayBuffer(bytes.slice().buffer);
    vm.setProp(files, i, copy);
    copy.dispose();
  }
  vm.setProp(vm.global, 'inputBuffers', files);
  files.dispose();
  const promise = evaluate(wrap(code), 'design.js');
  while (rt.hasPendingJob()) {
    const result = rt.executePendingJobs(100);
    if (result.error) fail(result.error);
    if (Date.now() > end) failure('The generator reached its time limit.');
  }
  const state = vm.getPromiseState(promise);
  if (state.type === 'rejected') fail(state.error);
  if (state.type !== 'fulfilled') failure('The generator left a promise unfinished.');
  const out = vm.getArrayBuffer(state.value);
  if (!out.value.length || out.value.length > LIMIT) failure('Return a nonempty file up to 24 MB.');
  return Buffer.from(out.value);
}

// Inspect the actual bytes independently of anything the generator reported.
/** @typedef {import('saxes').SaxesTagPlain} Tag */
/** @param {Uint8Array} bytes
 * @param {(node:Tag)=>void} open
 * @param {(node:Tag)=>void} [close]
 * @param {(content:string)=>void} [text]
 */
function xml(bytes, open, close, text) {
  const parser = new SaxesParser({ xmlns: false });
  parser.on('doctype', () => failure('Document type declarations are unsupported.'));
  parser.on('opentag', open);
  if (close) parser.on('closetag', close);
  if (text) parser.on('text', text);
  parser.write(strFromU8(bytes)).close();
}
/** @param {Tag} node */
const tag = (node) => node.name.split(':').at(-1);
/** @param {Buffer} bytes
 * @param {'pptx'|'docx'|'xlsx'} ext
 */
function inspectOffice(bytes, ext) {
  let total = 0,
    count = 0;
  const files = unzipSync(bytes, {
    filter(entry) {
      if (
        ++count > 3000 ||
        (total += entry.originalSize) > 80 * 1024 * 1024 ||
        /(^|\/)\.\.(\/|$)|^\/|\\|vbaProject|activeX|oleObject/i.test(entry.name)
      )
        failure('Unsupported or oversized Office package.');
      return /\.(xml|rels)$/i.test(entry.name);
    }
  });
  const main = { pptx: 'ppt/presentation.xml', docx: 'word/document.xml', xlsx: 'xl/workbook.xml' }[
    ext
  ];
  if (!files[main] || !files['[Content_Types].xml'] || !files['_rels/.rels'])
    failure('The file is missing its Office document parts.');
  for (const [path, part] of Object.entries(files)) {
    if (!path.endsWith('.rels')) continue;
    xml(part, (node) => {
      const a = node.attributes;
      if (
        a.TargetMode === 'External' &&
        !(a.Type?.endsWith('/hyperlink') && /^https?:/i.test(a.Target))
      )
        failure('An Office link loads an external resource. Embed the data instead.');
    });
  }
  if (ext !== 'pptx') {
    xml(files[main], () => {});
    return { name: ext === 'xlsx' ? 'Excel workbook' : 'Word document' };
  }
  let width = 0,
    height = 0,
    slides = 0;
  xml(files[main], (node) => {
    if (tag(node) === 'sldSz') {
      width = Number(node.attributes.cx);
      height = Number(node.attributes.cy);
    }
    if (tag(node) === 'sldId') slides++;
  });
  const paths = Object.keys(files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!width || !height || !slides || slides !== paths.length)
    failure('The deck is missing slides or page dimensions.');
  let images = 0,
    charts = 0;
  const warnings = [],
    reports = [],
    source = [];
  for (const [index, path] of paths.entries()) {
    /** @type {number[]|undefined} */
    let off;
    let inText = false,
      boxes = 0,
      pics = 0,
      graphs = 0,
      offPage = 0;
    let words = '';
    /** @type {string[]} */
    const layout = [];
    xml(
      files[path],
      (node) => {
        const kind = tag(node),
          a = node.attributes;
        if (kind === 'pic') pics++;
        if (kind === 'chart') graphs++;
        if (kind === 't') inText = true;
        if (kind === 'off') off = [Number(a.x), Number(a.y)];
        if (kind === 'ext' && off && a.cx != null) {
          const [x, y] = off,
            w = Number(a.cx),
            h = Number(a.cy);
          if (x < -9500 || y < -9500 || x + w > width + 9500 || y + h > height + 9500) offPage++;
          if (w && h && layout.length < 8)
            layout.push([x, y, w, h].map((v) => Math.round(v / 9144) / 100).join(','));
          boxes++;
          off = undefined;
        }
      },
      (node) => {
        if (tag(node) === 't') {
          inText = false;
          words += '\n';
        }
        if (tag(node) === 'xfrm') off = undefined;
      },
      (s) => {
        if (inText) words += s;
      }
    );
    source.push(words.trim());
    images += pics;
    charts += graphs;
    if (offPage)
      warnings.push(
        'Slide ' +
          (index + 1) +
          ' has ' +
          offPage +
          ' object(s) outside its bounds. Check any intentional bleed.'
      );
    if (!boxes && !pics && !graphs && !words.trim())
      warnings.push('Slide ' + (index + 1) + ' appears empty.');
    if (index < 12)
      reports.push(
        'Slide ' +
          (index + 1) +
          ' with ' +
          pics +
          ' image(s), ' +
          graphs +
          ' chart(s), ' +
          boxes +
          ' objects. ' +
          layout.join(' / ')
      );
  }
  const detail = [
    slides + (slides === 1 ? ' slide' : ' slides'),
    images && images + (images === 1 ? ' image' : ' images'),
    charts && charts + (charts === 1 ? ' chart' : ' charts')
  ]
    .filter(Boolean)
    .join(', ');
  return {
    name: 'PowerPoint presentation',
    detail,
    source: source.join('\n\n').slice(0, 120000),
    report: [
      'Slide size ' +
        (width / 914400).toFixed(2) +
        ' by ' +
        (height / 914400).toFixed(2) +
        ' inches. First object bounds as x,y,w,h in inches.',
      ...warnings.slice(0, 10),
      ...reports
    ].join('\n')
  };
}

/** @param {Buffer} bytes
 * @param {string} ext
 */
function inspect(bytes, ext) {
  if (ext === 'pptx' || ext === 'docx' || ext === 'xlsx') return inspectOffice(bytes, ext);
  /** @type {Record<string,string>} */
  const magic = {
    pdf: '255044462d',
    png: '89504e470d0a1a0a',
    jpg: 'ffd8ff',
    jpeg: 'ffd8ff',
    zip: '504b0304',
    wav: '52494646',
    gif: '47494638'
  };
  if (Object.hasOwn(magic, ext) && !bytes.subarray(0, 8).toString('hex').startsWith(magic[ext]))
    failure('The file signature does not match its extension.');
  if (ext === 'wav' && bytes.toString('ascii', 8, 12) !== 'WAVE') failure('Invalid WAV header.');
  return { name: ext.toUpperCase() + ' file' };
}

if (!parentPort) throw Error('A file generator must run in a worker.');
try {
  const bytes = await run(workerData);
  parentPort.postMessage({ ok: true, bytes, ...inspect(bytes, workerData.ext) });
} catch (error) {
  const message =
    error instanceof GenerationError
      ? error.message
      : 'Could not generate or validate this file. Check the output format and reduce its size.';
  parentPort.postMessage({ ok: false, message });
}
