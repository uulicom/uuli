import { createInterface } from 'node:readline';
import { startEditor } from './look.ts';

export type WindowTarget = {
  identity?: string;
  app: string;
  bundle: string;
  pid: number;
  windowID: number;
};
export type WindowSession = {
  items: unknown;
  close: () => void;
  apply: (command: {
    index: number;
    action: 'press' | 'fill' | 'select' | 'scroll' | 'navigate';
    text?: string;
    key?: string;
  }) => Promise<boolean>;
};

// Keep one pipe per approved inspection. Only its own Swift process can address
// the retained AX objects. EOF, cancellation and the deadline release them.
export async function holdWindow(
  target: WindowTarget,
  signal: AbortSignal,
  visual = false
): Promise<WindowSession | 'denied' | 'missing' | 'visual-denied'> {
  const child = await startEditor(360_000);
  if (!child?.stdin || !child.stdout) return 'missing';
  const { stdin } = child;
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const close = () => {
    stdin.destroy();
    child.kill();
  };
  child.once('close', () => signal.removeEventListener('abort', close));
  child.on('error', close);
  stdin.on('error', close);
  signal.addEventListener('abort', close, { once: true });
  async function next() {
    const timer = setTimeout(close, visual ? 25_000 : 12_000);
    try {
      const line = await replies.next();
      if (!line.done) return JSON.parse(line.value);
    } catch {
      close();
    } finally {
      clearTimeout(timer);
    }
  }
  if (signal.aborted) {
    close();
    return 'missing';
  }
  const { pid, bundle, windowID } = target;
  stdin.write(
    JSON.stringify({
      do: 'chat-window',
      pid,
      bundle,
      windowID,
      identity: target.identity,
      visual
    }) + '\n'
  );
  const first = await next();
  if (!first?.ok) {
    close();
    return first?.why === 'visual-denied'
      ? 'visual-denied'
      : first?.why === 'denied'
        ? 'denied'
        : 'missing';
  }
  return {
    items: first.items,
    close,
    async apply(command) {
      if (signal.aborted || !stdin.writable) return false;
      stdin.end(JSON.stringify(command) + '\n');
      return (await next())?.ok === true;
    }
  };
}
