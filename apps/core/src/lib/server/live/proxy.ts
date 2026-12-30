// The one way out of the box for a package download: a proxy of Uuli's own on 127.0.0.1, open
// for one run, that joins only the hosts the download needs (a registry, or the repo's own git
// remote) and refuses every other. The box itself reaches only localhost, so a program the
// download starts cannot go around it, and when the run ends the proxy closes, so nothing left
// running keeps the internet. docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md
import { createServer, type IncomingMessage } from 'node:http';
import { connect, type Socket } from 'node:net';

/** An open proxy: its port, the hosts it refused, and how to close it. */
export interface Door {
  port: number;
  /** Each host a run asked for that is not on its list, once. */
  refused: string[];
  close(): Promise<void>;
}

/** `host:port` as a CONNECT line asks for it, lower case, or null when it is not one. */
export function hostOf(target: string): string | null {
  const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(target.trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) return null;
  return `${m[1].toLowerCase()}:${Number(m[2])}`;
}

/**
 * Opens a proxy on 127.0.0.1 that tunnels (HTTP CONNECT) only to `hosts`, each `host:port`.
 * Plain HTTP requests are refused: every registry here speaks https.
 */
export function openDoor(hosts: string[]): Promise<Door> {
  const open = new Set(hosts.map((h) => hostOf(h)).filter((h): h is string => !!h));
  const refused = new Set<string>();
  const sockets = new Set<Socket>();
  const server = createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('Uuli’s box joins only https registries.\n');
  });
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    const target = hostOf(req.url ?? '');
    if (!target || !open.has(target)) {
      refused.add(target ?? 'an address that is not a host');
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const [host, port] = target.split(':');
    const up = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    sockets.add(up);
    up.on('close', () => sockets.delete(up));
    up.on('error', () => {
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      done({
        port,
        get refused() {
          return [...refused];
        },
        close: () =>
          new Promise<void>((closed) => {
            for (const s of sockets) s.destroy();
            server.close(() => closed());
          })
      });
    });
  });
}

// AppContainer and Landlock jobs cannot open a network socket. Keep TLS
// inside the package client and relay its bytes over the job's pipes. The
// host independently enforces destinations even if a package replaces this
// preload or writes its own frames.
export const installSource = String.raw`
const tls=require('node:tls');
const {Duplex}=require('node:stream');
const {createInterface}=require('node:readline');
const sockets=new Map();
let lines;
const send=(id,body)=>process.stdout.write('\n@registry:'+id+':'+body+'\n');
// The command owns a single stdin relay. A pooled, idle registry
// connection must not hold an otherwise completed installer open.
const https=require('node:https');
const request=https.request;
https.request=function(...args){
 const req=request.apply(this,args);
 if(!req.headersSent)req.setHeader('connection','close');
 return req;
};
// seccomp rejects named metadata operations. Open files through
// Landlock first, then operate on those checked handles.
if(process.platform==='linux'){
 const fs=require('node:fs');
 const flags=fs.constants.O_RDONLY|fs.constants.O_NONBLOCK;
 for(const op of ['chmod','utimes']){
  fs.promises[op]=async(file,...args)=>{
   const handle=await fs.promises.open(file,flags);
   try{await handle[op](...args)}finally{await handle.close()}
  };
  fs[op]=(file,...args)=>{
   const done=args.pop();
   fs.promises[op](file,...args).then(()=>done(null),done);
  };
  fs[op+'Sync']=(file,...args)=>{
   const fd=fs.openSync(file,flags);
   try{fs['f'+op+'Sync'](fd,...args)}finally{fs.closeSync(fd)}
  };
 }
}
const original=tls.connect;
tls.connect=function(options,...rest){
 if(typeof options!=='object'||options.socket)return original.call(this,options,...rest);
 const id=require('node:crypto').randomBytes(8).toString('hex');
 const host=options.host??options.servername;
 const socket=new Duplex({
   read(){},
   write(data,_,done){
     for(let i=0;i<data.length;i+=24576)send(id,data.subarray(i,i+24576).toString('base64'));
     done();
   }
 });
 socket.setTimeout=socket.setNoDelay=socket.setKeepAlive=()=>socket;
 socket.on('error',()=>socket.destroy());
 socket.on('finish',()=>socket.destroy());
 socket.on('close',()=>{
   sockets.delete(id);
   send(id,'');
   if(!sockets.size)process.stdin.unref?.();
 });
 if(!lines){
   lines=createInterface({input:process.stdin});
   lines.on('line',line=>{
     const [key,data]=line.split(':');
     const s=sockets.get(key);
     if(s) s.push(data?Buffer.from(data,'base64'):null);
   });
   lines.on('close',()=>{for(const s of sockets.values())s.destroy()});
 }
 process.stdin.ref?.();
 sockets.set(id,socket);
 send(id,'open:'+host+':'+(options.port||443));
 return original.call(this,{...options,socket,servername:options.servername||host},...rest);
};
`;

export function registryRelay(
  child: import('@uuli/platform').ProjectProcess,
  hosts: string[],
  log: (line: string) => void,
  stop: () => void
) {
  const allowed = new Set(hosts);
  const sockets = new Map<string, Socket>();
  let pending = '',
    closed = false;
  const reply = (id: string, data?: Buffer) => {
    if (closed || !child.stdin.writable) return;
    if (child.stdin.writableLength > 8 * 1024 * 1024) {
      stop();
      return;
    }
    return child.stdin.write(id + ':' + (data?.toString('base64') ?? '') + '\n');
  };
  const frame = (line: string) => {
    if (closed) return;
    const match = /^@registry:([a-f0-9]{16}):(.*)$/.exec(line);
    if (!match) {
      if (line) log(line + '\n');
      return;
    }
    const [, id, body] = match;
    const active = sockets.get(id);
    if (active) {
      if (!body || active.writableLength > 1024 * 1024) active.destroy();
      else active.write(Buffer.from(body, 'base64'));
      return;
    }
    const target = body.startsWith('open:') && hostOf(body.slice(5));
    if (!target || !allowed.has(target) || sockets.size >= 32) {
      if (body) reply(id);
      return;
    }
    const [host, port] = target.split(':');
    const socket = connect(Number(port), host);
    sockets.set(id, socket);
    socket.setTimeout(60000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', (data: Buffer) => {
      if (reply(id, data) === false) {
        socket.pause();
        child.stdin.once('drain', () => socket.resume());
      }
    });
    socket.on('close', () => {
      sockets.delete(id);
      reply(id);
    });
  };
  child.stdin.on('error', stop);
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop() ?? '';
    if (pending.length > 65536) {
      log(pending);
      pending = '';
    }
    for (const line of lines) frame(line);
  });
  return () => {
    closed = true;
    for (const socket of sockets.values()) socket.destroy();
    if (pending) log(pending);
  };
}
