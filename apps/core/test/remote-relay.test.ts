import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { RemoteClient, type Action, type Media, type RemoteOptions } from '@uuli/remote-protocol';
import { PNG } from 'pngjs';
import { devPush } from '../src/lib/server/remote/dev-push.ts';
import { useThrowawayHome } from './home.ts';

const run = process.env.UULI_LOCAL_RELAY_TEST === '1';
if (run) useThrowawayHome('remote-relay', { scan: true, tmp: true });
const { desktopIO } = await import('../src/lib/server/ai/remote-transport.ts');

async function until(condition: () => boolean) {
  const until = Date.now() + 5000;
  while (!condition() && Date.now() < until) await wait(20);
  assert.ok(condition());
}

test(
  'two clients through the loopback Worker, with photos, offline receipt and revoke',
  {
    skip: !run,
    timeout: 30000
  },
  async (t) => {
    const base = 'http://127.0.0.1:8788';
    const email = crypto.randomUUID() + '@example.test';
    const actions: Action[] = [],
      files: Media[] = [];
    const events: string[] = [];
    function device(kind: 'desktop' | 'mobile'): RemoteOptions {
      let saved: string | null = null;
      return {
        kind,
        mode: 'relay',
        label: kind,
        offlineDrops: true,
        relayUrl: base,
        authUrl: base,
        io: desktopIO,
        load: async () => saved,
        save: async (value) => {
          saved = value;
        },
        changed() {},
        record: async (event, _bytes, _transport, send) => {
          events.push(event);
          return send();
        },
        action: async (action, media, progress) => {
          actions.push(action);
          files.push(...media);
          progress({ chatId: 'story', text: 'Reading the flyer' });
          return { chatId: 'story' };
        }
      };
    }
    const macOptions = device('desktop'),
      phoneOptions = device('mobile');
    const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
    const { phoneLedger } = await import('#lib/server/remote/ledger.ts');
    const { fakeCli } = await import('./fake-cli.ts');
    const { ownAxes } = await import('./fake-embed.ts');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const { openPermitCall, askLocal, closePermitCall } = await import('#lib/server/ai/permits.ts');
    const { memory } = await import('@uuli/memory');
    const models = await import('@uuli/models');
    const home = process.env.UULI_SCAN_HOME!;
    const bin = join(home, 'bin'),
      profileDir = join(home, '.claude');
    mkdirSync(bin);
    mkdirSync(profileDir);
    writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
    writeFileSync(join(profileDir, 'settings.json'), '{}');
    const original = process.env.PATH;
    process.env.PATH = bin + delimiter + original;
    t.after(() => {
      process.env.PATH = original;
    });
    const mem = await memory();
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      privateMode: false,
      aiReadsText: true,
      agent: { cli: 'claude', profileDir }
    });
    useCliRunner(fakeCli(() => ({ text: 'The show starts at six.' })).runner);
    models.useEmbedder(ownAxes());
    models.useReactor(async () => null);
    const deliveries: string[] = [];
    const transport = devPush(
      () => desktop.status().peers,
      async (body, valid) => {
        assert.ok(valid());
        deliveries.push(JSON.parse(Buffer.from(body).toString()).kind);
      }
    );
    const bridge = desktopBridge(
      () => true,
      async () => {},
      transport
    );
    t.after(() => {
      bridge.close();
      models.useEmbedder(null);
      models.useReactor(null);
      useCliRunner(null);
    });
    const ledger = phoneLedger(() => true);
    let uploadsDeleted = 0,
      dropsDeleted = 0;
    macOptions.io = {
      ...desktopIO,
      async request(url, options) {
        const bytes = await desktopIO.request(url, options);
        if (options.method === 'DELETE') {
          if (url.includes('/blobs/')) uploadsDeleted++;
          if (url.includes('/drops/')) dropsDeleted++;
        }
        return bytes;
      }
    };
    macOptions.record = ledger;
    const spy = macOptions.action!;
    macOptions.action = (a, f, p, peer) =>
      f[0]?.bytes.length === 10 * 1024 * 1024 ? spy(a, f, p, peer) : bridge.action(a, f, p, peer);
    const done = Promise.withResolvers<void>();
    const changes: string[][] = [];
    phoneOptions.progress = (p) => {
      if (p.permits) changes.push(p.permits.map((item) => item.approvalId));
      if (p.done) done.resolve();
    };
    let desktop = new RemoteClient(macOptions);
    const phone = new RemoteClient(phoneOptions);
    t.after(() => {
      desktop.stop();
      phone.stop();
    });
    await desktop.start();
    await desktop.devLogin(email);
    await phone.start();
    await phone.devLogin(email);
    assert.equal(desktop.status().relayOnline, true);
    assert.equal(phone.status().relayOnline, true);
    const mac = desktop.status().deviceId,
      mobile = phone.status().deviceId;
    assert.equal((await phone.desktops())[0].deviceId, mac);
    await phone.pair(desktop.offer());
    await until(() => !!desktop.status().pending);
    assert.equal(desktop.status().pending?.code, phone.status().pending?.code);
    await assert.rejects(phone.send(mac, { type: 'tasks.list' }));
    await desktop.confirm(mobile);
    await until(() => !!phone.status().peers[0]?.connected);
    await phone.send(mac, {
      type: 'alerts.set',
      mode: 'grouped',
      previewKey: 'cd'.repeat(32),
      sandboxToken: 'ab'.repeat(32)
    });
    await phone.send(mac, { type: 'alerts.test' });
    assert.deepEqual(deliveries, ['test']);
    await phone.send(mac, { type: 'alerts.set', mode: 'off' });
    const folder = (await phone.send(mac, { type: 'folders.create', name: 'Rehearsal' }))
      .createdFolder!;
    assert.equal(folder.name, 'Rehearsal');
    // Missing live file permissions do not prevent ordinary chats or allow project setup.
    assert.equal(
      (await phone.send(mac, { type: 'folders.setup', folderId: folder.id })).folderSetup,
      undefined
    );
    // Configure a real chat over the encrypted channel before its first message.
    const configured = (await phone.send(mac, { type: 'chats.create', setup: {} })).chatId!;
    const line = crypto.randomUUID();
    const source = '<html><title>Garden list</title><script>window.Uuli?.store({})</script></html>';
    await mem.db.query("insert into chat_messages(chat_id,id,role,text) values($1,$2,'uuli',$3)", [
      configured,
      line,
      '~~~html\n' + source + '\n~~~'
    ]);
    await phone.send(mac, { type: 'artifacts.save', chatId: configured, line, index: 0 });
    const artifact = (await phone.send(mac, { type: 'artifacts.list' })).artifacts![0];
    assert.ok(artifact.live);
    const ref = { id: artifact.id, chatId: configured };
    assert.equal(
      (await phone.send(mac, { ...ref, type: 'artifacts.read', offset: 0 })).artifactPart?.text,
      source
    );
    const { artifacts } = await import('#lib/server/artifacts.ts');
    await phone.send(mac, {
      ...ref,
      type: 'artifacts.sync',
      revision: 0,
      edits: [{ key: 'watered', value: 'true' }]
    });
    assert.equal(
      (await artifacts({ ...ref, type: 'artifacts.sync', revision: -1, edits: [] })).artifactState
        ?.values.watered,
      'true'
    );
    await artifacts({
      ...ref,
      type: 'artifacts.sync',
      revision: 1,
      edits: [{ key: 'watered', value: 'false' }]
    });
    assert.equal(
      (await phone.send(mac, { ...ref, type: 'artifacts.sync', revision: 1, edits: [] }))
        .artifactState?.values.watered,
      'false'
    );
    await phone.send(mac, { ...ref, type: 'artifacts.remove' });
    assert.deepEqual((await phone.send(mac, { type: 'artifacts.list' })).artifacts, []);
    const initial = (await phone.send(mac, { type: 'workspace.read', chatId: configured }))
      .workspace!;
    assert.ok(initial.modes.includes('plan'));
    const plan = (
      await phone.send(mac, {
        type: 'workspace.change',
        chatId: configured,
        revision: initial.revision,
        change: { action: 'mode', mode: 'plan' }
      })
    ).workspace!;
    assert.equal(plan.mode, 'plan');
    const project = (
      await phone.send(mac, {
        type: 'workspace.change',
        chatId: configured,
        revision: plan.revision,
        change: { action: 'create', name: 'Rehearsal room' }
      })
    ).workspace!.project!;
    assert.equal(project.name, 'Rehearsal room');
    const file = {
      bytes: new Uint8Array(10 * 1024 * 1024).fill(4),
      filename: 'play.png',
      mimeType: 'image/png'
    };
    assert.equal(
      (await phone.send(mac, { type: 'chats.send', text: 'Read this flyer' }, [file])).chatId,
      'story'
    );
    assert.equal(files.length, 1);
    assert.deepEqual(files[0].bytes, file.bytes);
    const png = PNG.sync.write(new PNG({ width: 32, height: 32 }));
    const { chatId } = await phone.send(mac, { type: 'chats.send', text: 'Read the flyer' }, [
      { ...file, bytes: png }
    ]);
    assert.ok(chatId);
    await done.promise;
    const reply = await phone.send(mac, { type: 'chats.read', chatId });
    assert.match(reply.messages!.at(-1)!.text, /show starts at six/);
    const current = (await phone.send(mac, { type: 'workspace.read', chatId })).workspace!;
    assert.ok(current.projects.some((p) => p.id === project.id));
    const linked = await phone.send(mac, {
      type: 'workspace.change',
      chatId,
      revision: current.revision,
      change: { action: 'link', id: project.id }
    });
    assert.equal(linked.workspace?.project?.id, project.id);
    await phone.send(mac, { type: 'permits.list', watch: true });
    const call = openPermitCall(
      { scope: 'chat:' + chatId, chat: chatId, where: 'A chat' },
      [],
      true
    );
    t.after(() => closePermitCall(call));
    const decision = askLocal(
      call,
      { title: 'Commit these files locally?', detail: 'Nothing will be pushed.', commit: true },
      {
        Folder: 'Example project',
        Branch: 'lights',
        Message: 'Fix the cues',
        Reason: 'Review',
        Files: 'stage.md'
      },
      new AbortController().signal
    );
    const { permits } = await phone.send(mac, { type: 'permits.list', watch: true });
    assert.equal(permits![0].choices![0].label, 'Commit locally');
    const approval = {
      type: 'permits.decide',
      chatId,
      approvalId: permits![0].approvalId,
      choice: 0,
      decision: 'allow'
    } as const;
    await until(() => changes.length === 1);
    assert.deepEqual(changes[0], [approval.approvalId]);
    await assert.rejects(phone.send(mac, approval));
    await phone.send(mac, { ...approval, choice: undefined, decision: 'deny' });
    await until(() => changes.length === 2);
    assert.deepEqual(changes[1], []);
    assert.equal(await decision, false);
    await assert.rejects(phone.send(mac, approval));
    assert.equal(actions.length, 1);
    assert.ok(events.includes('blob'));
    desktop.stop();
    await until(() => !phone.status().peers[0]?.connected);
    await phone.drop(mac, { type: 'chats.send', text: 'While away' }, [file]);
    // Simulate waking after the access token expired. The desktop must refresh
    // before it can receive either live traffic or the queued upload.
    const saved = JSON.parse((await macOptions.load())!);
    saved.credentials.expiresAt = Date.now() - 1000;
    await macOptions.save(JSON.stringify(saved));
    desktop = new RemoteClient(macOptions);
    await desktop.start();
    assert.notEqual(
      JSON.parse((await macOptions.load())!).credentials.refreshToken,
      saved.credentials.refreshToken
    );
    await until(() => actions.length === 2 && dropsDeleted === 1);
    assert.equal(uploadsDeleted, 3);
    assert.deepEqual(files[1].bytes, file.bytes);
    await until(() => !!phone.status().peers[0]?.connected);
    await desktop.revoke(mobile);
    await until(() => !phone.status().relayOnline);
    assert.equal(desktop.status().peers.length, 0);
    await assert.rejects(phone.desktops());
    phone.stop();
    const revoked = JSON.parse((await phoneOptions.load())!);
    revoked.credentials.expiresAt = Date.now() - 1000;
    await phoneOptions.save(JSON.stringify(revoked));
    const restarted = new RemoteClient(phoneOptions);
    t.after(() => restarted.stop());
    await restarted.start();
    assert.equal(restarted.status().signedIn, false);
    assert.equal(restarted.status().relayOnline, false);
    const rows = await mem.egress({ limit: 100 });
    assert.ok(
      rows.some((r) => r.purpose === 'remote-blob' && r.bytes === file.bytes.length + 16 && r.ok)
    );
    assert.ok(rows.some((r) => r.purpose === 'remote-frame' && r.ok));
    assert.doesNotMatch(
      JSON.stringify(rows),
      /Read this flyer|play.png|Example project|show starts at six|Rehearsal room/
    );
  }
);
