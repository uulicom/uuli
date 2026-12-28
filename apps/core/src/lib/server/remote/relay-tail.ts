import { closeSync, constants, fstatSync, lstatSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { logsDir } from '@uuli/platform';
import type { Action, IO, RemoteOptions } from '@uuli/remote-protocol';

const operations = new Set<Action['type']>([
  'chats.list',
  'chat.retain',
  'chats.read',
  'chats.reviewDelete',
  'chats.delete',
  'chats.send',
  'media.read',
  'options.read',
  'agents.portrait',
  'models.set',
  'chats.create',
  'folders.create',
  'folders.setup',
  'folders.configure',
  'repo.changes',
  'repo.diff',
  'repo.read',
  'repo.files',
  'repo.change',
  'repo.revert',
  'terminal.challenge',
  'terminal.start',
  'terminal.cancel',
  'terminal.read',
  'terminal.control',
  'terminal.end',
  'terminal.write',
  'terminal.release',
  'workspace.read',
  'workspace.change',
  'day.read',
  'day.pause',
  'tasks.board',
  'tasks.detail',
  'tasks.change',
  'capture',
  'alerts.inbox',
  'alerts.mute',
  'alerts.primary',
  'alerts.quiet',
  'alerts.pause',
  'alerts.set',
  'alerts.activity',
  'alerts.test',
  'alerts.seen',
  'alerts.open',
  'permits.list',
  'permits.decide',
  'cancel_turn',
  'workflows.status',
  'workflows.team',
  'tasks.list',
  'revoke_device'
]);

// Only the terminal creates the pipe. Never open a regular log or wait for a reader.
export function relayTail(
  io: IO,
  action: RemoteOptions['action'],
  directory = join(logsDir(), '..', 'Uuli Dev', 'Diagnostics'),
  channel = 'Relay'
) {
  const pipe = join(directory, 'relay-tail.pipe');
  function emit(label: string, amount = '') {
    try {
      const entry = lstatSync(pipe, { throwIfNoEntry: false });
      if (!entry?.isFIFO() || entry.uid !== process.getuid?.() || entry.mode & 0o077) return;
      const dir = lstatSync(directory);
      if (!dir.isDirectory() || dir.uid !== entry.uid || dir.mode & 0o077) return;
      const fd = openSync(pipe, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const file = fstatSync(fd);
        if (!file.isFIFO() || file.dev !== entry.dev || file.ino !== entry.ino) return;
        const now = new Date();
        const time =
          now.toTimeString().slice(0, 8) + '.' + String(now.getMilliseconds()).padStart(3, '0');
        writeSync(fd, time + '  ' + label.padEnd(31) + amount + '\n');
      } finally {
        closeSync(fd);
      }
    } catch {
      // An absent, slow or disconnected terminal must never interrupt a turn.
    }
  }

  const phones = new Map<string, number>();
  function trace(id: string, label: string) {
    if (!phones.has(id)) phones.set(id, phones.size + 1);
    emit(channel + ' #' + phones.get(id) + '  ' + label);
  }
  const observed: IO = {
    async connect(url, options, handlers) {
      emit('    Relay connecting');
      try {
        const socket = await io.connect(url, options, {
          message(data) {
            emit('←   WebSocket received', Buffer.byteLength(data) + ' B');
            handlers.message(data);
          },
          closed() {
            emit('    Relay disconnected');
            handlers.closed();
          }
        });
        emit('    Relay connected');
        return {
          ...socket,
          send(data) {
            try {
              socket.send(data);
              emit('→   WebSocket sent', Buffer.byteLength(data) + ' B');
            } catch (error) {
              emit('    WebSocket send failed');
              throw error;
            }
          },
          close: () => socket.close()
        };
      } catch (error) {
        emit('    Relay connection failed');
        throw error;
      }
    },
    async request(url, options) {
      const label = url.includes('/v1/blobs/')
        ? 'Attachment'
        : url.includes('/v1/auth/')
          ? 'Account'
          : 'Relay';
      emit('→   ' + label + ' request', (options.body?.byteLength ?? 0) + ' B');
      try {
        const result = await io.request(url, options);
        emit('←   ' + label + ' response', result.byteLength + ' B');
        return result;
      } catch (error) {
        emit('    ' + label + ' request failed');
        throw error;
      }
    }
  };
  const dispatch: RemoteOptions['action'] =
    action &&
    (async (request, files, progress, peer) => {
      const name = operations.has(request.type) ? request.type : 'unknown request';
      const start = performance.now();
      const log = (label: string) => trace(peer.deviceId, label);
      log('Phone  ' + name);
      try {
        const result = await action(
          request,
          files,
          (update) => {
            log(
              update.done
                ? '    Turn finished'
                : update.permits
                  ? '    Approval list updated'
                  : update.permit
                    ? '    Approval requested'
                    : update.updates?.length
                      ? '    Progress update'
                      : update.stopLine
                        ? '    Turn started'
                        : '    Turn update'
            );
            progress(update);
          },
          peer
        );
        log('Done   ' + name + ' ' + Math.round(performance.now() - start) + ' ms');
        return result;
      } catch (error) {
        log('Failed ' + name);
        throw error;
      }
    });
  return { io: observed, action: dispatch, trace };
}
