// Project code has no network access. Host owns just one loopback listener and
// passes bytes for accepted connections over the disposable child's pipes.
// The child cannot ask the relay to connect, pick a port or open another host.
import { createServer, type Socket } from 'node:net';
import type { ProjectProcess as ChildProcessWithoutNullStreams } from '@uuli/platform';
import { randomInt } from 'node:crypto';

const listeners = new Map<number, number>();
export function desktopPreviewOwned(group: number, port: number) {
  return listeners.get(group) === port;
}

// Runs inside the sandbox. Only an HTTP server for the reviewed port accepts
// traffic. Node tools like npm can spawn the server as a descendant.
export const relaySource = String.raw`
const http = require('node:http');
const { Duplex } = require('node:stream');
const { createInterface } = require('node:readline');
const port = +process.env.PORT;
const host = '127.0.0.1';
const original = http.Server.prototype.listen;
const pipes = new Map();
const send = (id, data) => process.stdout.write('\n@uuli:' + id + ':' + data + '\n');
http.Server.prototype.listen = function (...args) {
  if (Number(args[0]?.port ?? args[0]) !== port) return original.apply(this,args);
  const server = this;
  server.address = () => ({address:host,port,family:'IPv4'});
  const callback = args.at(-1);
  if (typeof callback === 'function') server.once('listening',callback);
  const lines = createInterface({input:process.stdin});
  lines.on('close',()=>process.exit(0));
  lines.on('line', line => {
    const [id,data] = line.split(':');
    if (!data) return pipes.get(id)?.destroy();
    let socket = pipes.get(id);
    if (!socket) {
      socket = new Duplex({
        read(){},
        write(buf,_,done) {
          for(let i=0;i<buf.length;i+=32768) send(id,buf.subarray(i,i+32768).toString('base64'));
          done();
        }
      });
      socket.address=server.address;
      socket.remoteAddress=host;
      socket.localAddress=host;
      socket.localPort=port;
      socket.setTimeout=socket.setNoDelay=socket.setKeepAlive=()=>socket;
      socket.on('close',()=>{pipes.delete(id); send(id,'')});
      socket.on('finish',()=>socket.destroy());
      socket.on('error',()=>socket.destroy());
      pipes.set(id,socket);
      server.emit('connection',socket);
    }
    socket.push(Buffer.from(data,'base64'));
  });
  process.nextTick(()=>{server.emit('listening');send(0,'ready')});
  return server;
};
`;

export function relay(
  child: ChildProcessWithoutNullStreams,
  port: number,
  ready: (group: number) => void,
  log: (text: string) => void,
  stop: () => void
) {
  const sockets = new Map<number, Socket>();
  let group = randomInt(10000, 0x7fffffff);
  while (listeners.has(group)) group = randomInt(10000, 0x7fffffff);
  let counter = 0;
  let pending = '';
  let started = false;
  let closed = false;
  const server = createServer((socket) => {
    if (closed || sockets.size >= 32) {
      socket.destroy();
      return;
    }
    const id = ++counter;
    sockets.set(id, socket);
    socket.setTimeout(60000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', (data) => {
      if (child.stdin.writableLength > 2 ** 20) socket.destroy();
      else child.stdin.write(id + ':' + data.toString('base64') + '\n');
    });
    socket.on('close', () => {
      sockets.delete(id);
      if (!closed && child.stdin.writable && child.stdin.writableLength < 2 ** 20)
        child.stdin.write(id + ':\n');
    });
  });
  child.stdin.on('error', stop);
  server.on('error', stop);
  const onLine = (line: string) => {
    if (line === '@uuli:0:ready') {
      if (started || closed) return;
      started = true;
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
        if (closed) {
          server.close();
          return;
        }
        listeners.set(group, port);
        ready(group);
      });
      return;
    }
    if (!line.startsWith('@uuli:')) {
      if (line) log(line + '\n');
      return;
    }
    const match = /^@uuli:(\d{1,12}):([a-zA-Z0-9+/=]*)$/.exec(line);
    if (!match) return;
    const socket = sockets.get(Number(match[1]));
    if (!socket) return;
    if (!match[2]) socket.end();
    else if (socket.writableLength > 2 ** 20) socket.destroy();
    else socket.write(Buffer.from(match[2], 'base64'));
  };
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    const lines = (pending + data).split('\n');
    pending = lines.pop() ?? '';
    if (pending.length > 65536) pending = '';
    for (const line of lines) onLine(line);
  });
  return () => {
    closed = true;
    listeners.delete(group);
    server.close();
    for (const client of sockets.values()) client.destroy();
  };
}
