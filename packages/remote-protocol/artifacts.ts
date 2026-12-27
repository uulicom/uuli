import type { Artifact, ArtifactAction, ArtifactEdit, ArtifactState, Result } from './api.ts';

// The server orders saved versions newest first. A family is a display hint only.
// Reads, stores and removals always use a specific version.
export function artifactFamilies(rows: readonly Artifact[]) {
  const families = new Map<string, Artifact[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.chatId, row.familyId ?? row.id]);
    const versions = families.get(key);
    if (versions) versions.push(row);
    else families.set(key, [row]);
  }
  return [...families.values()];
}

export type ArtifactRequest = (action: ArtifactAction) => Promise<Result>;
export async function readArtifact({ id, chatId }: Artifact, request: ArtifactRequest) {
  let source = '';
  for (;;) {
    const part = (await request({ type: 'artifacts.read', chatId, id, offset: source.length }))
      .artifactPart;
    if (!part?.text || source.length + part.text.length > 1900000) throw Error();
    source += part.text;
    if (part.next === undefined) return source;
    if (part.next !== source.length) throw Error();
  }
}

// No app or network capability is passed into the preview. The host chooses
// the document and identity. The page may only propose edits to its own keys.
const runtime = String.raw`
(()=>{
 const session=SEED_SESSION;
 const epoch=crypto.getRandomValues(new Uint32Array(4)).join("-");
 let values=new Map(Object.entries(SEED_DATA)),serial=0;
 const pending=new Map(),listeners=new Map(),defaults=new Map();
 const get=k=>JSON.parse(values.get(k)??defaults.get(k)??'null');
 function emit(k){for(const fn of listeners.get(k)??[]){try{fn(get(k))}catch{}}}
 function put(key,value){
  if(typeof key!=='string'||!/^[\w.:-]{1,128}$/.test(key)||value?.length>16384)throw Error('Invalid key or value');
  if(values.get(key)===value)return;
  if(value===undefined)values.delete(key);else values.set(key,value);
  pending.set(key,{key,value,n:++serial});emit(key);
 }
 const store=Object.freeze({get,set:(k,v)=>put(k,JSON.stringify(v)),remove:k=>put(k,undefined),
 subscribe(k,fn){if(!listeners.has(k))listeners.set(k,new Set());const set=listeners.get(k);set.add(fn);fn(get(k));return ()=>set.delete(fn)}});
 window.Uuli=Object.freeze({store(initial={}){for(const [k,v] of Object.entries(initial))if(!defaults.has(k))defaults.set(k,JSON.stringify(v));return store}});
 function exchange(msg){
  if(msg?.session!==session)return;
  for(const [k,e] of pending)if(epoch===msg.epoch&&e.n<=msg.ack)pending.delete(k);
  if(msg.values){
   const next=new Map(Object.entries(msg.values));
   for(const [k,e] of pending)if(e.value===undefined)next.delete(k);else next.set(k,e.value);
   const changed=[...new Set([...values.keys(),...next.keys()])].filter(k=>values.get(k)!==next.get(k));
   values=next;changed.forEach(emit);
  }
  const edits=[...pending.values()].sort((a,b)=>a.n-b.n).slice(0,32);
  while(edits.length>1&&JSON.stringify(edits).length>12000)edits.pop();
  return JSON.stringify({session,epoch,edits});
 }
 Object.defineProperty(window,'__artifactPending',{value:()=>pending.size>0});
 Object.defineProperty(window,'__artifactExchange',{value:exchange});
 if(parent!==window)addEventListener('message',e=>{
  if(e.source!==parent||!e.data?.artifact)return;
  const packet=exchange(e.data.artifact);
  if(packet)parent.postMessage({packet},'*');
 });
})();`;

export function artifactSession({ chatId, id }: Artifact, request: ArtifactRequest) {
  const session = crypto.randomUUID();
  let state: ArtifactState = { revision: -1, values: {} },
    epoch = '',
    ack = 0,
    sendState = true,
    last = 0;
  async function sync(edits: ArtifactEdit[]) {
    const result = await request({
      type: 'artifacts.sync',
      chatId,
      id,
      revision: state.revision,
      edits
    });
    if (result.artifactState) {
      state = result.artifactState;
      sendState = true;
    } else if (edits.length || state.revision === -1) throw Error();
    last = Date.now();
    return !result.artifactConflict;
  }
  return {
    async prepare(source: string) {
      await sync([]);
      const data = JSON.stringify(JSON.stringify(state.values)).replaceAll('<', '\\u003c');
      const script = runtime
        .replace('SEED_SESSION', JSON.stringify(session))
        .replace('SEED_DATA', () => 'JSON.parse(' + data + ')');
      return '<script>' + script + '</script>' + source;
    },
    async tick(exchange: (packet: string) => Promise<string | undefined>) {
      const packet = JSON.stringify({
        session,
        epoch,
        ack,
        ...(sendState ? { values: state.values } : {})
      });
      const raw = await exchange(packet);
      if (!raw) {
        if (Date.now() - last >= 3000) await sync([]);
        return;
      }
      if (raw.length > 65536) throw Error();
      const data = JSON.parse(raw);
      if (data.session !== session || !Array.isArray(data.edits) || data.edits.length > 32)
        throw Error();
      if (typeof data.epoch !== 'string' || data.epoch.length > 64) throw Error();
      sendState = epoch !== data.epoch;
      if (sendState) {
        epoch = data.epoch;
        ack = 0;
      }
      const edits: ArtifactEdit[] = [];
      let next = ack;
      for (const e of data.edits) {
        if (
          !Number.isSafeInteger(e.n) ||
          typeof e.key !== 'string' ||
          (e.value !== undefined && typeof e.value !== 'string')
        )
          throw Error();
        if (e.n <= ack) continue;
        next = Math.max(next, e.n);
        edits.push({ key: e.key, value: e.value });
      }
      if (edits.length) {
        if (await sync(edits)) ack = next;
      } else if (Date.now() - last >= 3000) await sync([]);
    }
  };
}
