import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, statSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PNG } from 'pngjs';

function color(png: ReturnType<typeof PNG.sync.read>, x: number, y: number) {
  const start = (y * png.width + x) * 4;
  return [...png.data.subarray(start, start + 3)];
}

const skip = process.platform !== 'darwin';
let dir: string, bin: string;
before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'inspect-loopback-'));
  bin = join(dir, 'inspect');
  execFileSync('/usr/bin/swiftc', [
    '-module-cache-path',
    join(dir, 'cache'),
    '-o',
    bin,
    join(import.meta.dirname, '../../desktop/helpers/preview-inspect.swift')
  ]);
});
after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test(
  'the Mac helper rejects foreign origins and reserved ports before WebKit starts',
  { skip },
  () => {
    const output = join(dir, 'capture.png');
    for (const url of [
      'https://example.invalid/',
      'file:///tmp/page',
      'http://localhost:4321/',
      'http://127.0.0.1:4600/',
      'http://127.0.0.1:4610/',
      'http://127.0.0.1:4333/'
    ]) {
      const input = JSON.stringify({
        url,
        output,
        allowedPorts: [url.includes('4600') ? 4600 : url.includes('4610') ? 4610 : 4321],
        width: 390,
        height: 844,
        colorScheme: 'light',
        waitMs: 0,
        overlap: 0,
        actions: [],
        fullPage: false
      });
      const result = spawnSync(bin, [], { input, timeout: 5000 });
      assert.equal(result.status, 1, result.stderr.toString());
      assert.ok(!existsSync(output));
    }
  }
);

test(
  'offscreen WebKit inspects only its loopback page and continues after navigation',
  { skip, timeout: 120000 },
  async (t) => {
    async function fixture(handler: RequestListener) {
      const server = createServer(handler);
      t.after(() => {
        server.close();
        server.closeAllConnections();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      return address.port;
    }
    let escaped = 0,
      popups = 0;
    const other = await fixture((_, res) => {
      escaped++;
      res.end();
    });
    const foreign = 'http://127.0.0.1:' + other + '/';
    const secret = 'fixture' + '-value';
    const boundary = (limit: number) => '/'.padEnd(limit - 10, 'x') + secret;
    const port = await fixture((req, res) => {
      if (req.url === '/protected') {
        if (req.headers.cookie === 'fixture=ok') return res.end('<title>Orchard</title>');
        if (req.headers['x-uuli-preview'] !== 'fixture-proof') {
          res.writeHead(401);
          return res.end();
        }
        res.writeHead(303, {
          location: '/protected',
          'set-cookie': 'fixture=ok; Path=/; HttpOnly; SameSite=Strict'
        });
        return res.end();
      }
      if (req.url === '/popup') popups++;
      if (req.url === '/local' || req.url === '/external') {
        res.writeHead(302, {
          location: req.url === '/local' ? foreign : 'https://example.invalid/'
        });
        return res.end();
      }
      if (req.url === '/download')
        res.setHeader('Content-Disposition', 'attachment; filename=test.txt');
      res.setHeader('Content-Type', 'text/html');
      if (req.url === boundary(512))
        return res.end(
          `<!doctype html><title>${boundary(256)}</title><script>console.warn('${boundary(240)}')</script>`
        );
      if (req.url === '/redirect-on-load')
        return res.end(`<!doctype html><title>Loading</title>
          <script>onload=()=>setTimeout(()=>location.replace('/next'),25)</script>`);
      if (req.url === '/tall')
        return res.end(`<!doctype html><style>
          body { margin: 0; height: 3600px; background: red }
          header { height: 100px; background: lime }
          main { height: 3100px; background: blue }
        </style><header></header><main></main>`);
      if (req.url === '/viewport')
        return res.end(`<!doctype html>
          <style>
            body { margin: 0 }
            nav { position: sticky; top: 0; height: 20px; margin-bottom: -20px; background: lime }
            aside { position: fixed; top: 0; width: 20px; height: 20px; background: yellow }
            section { height: 100vh; background: red }
            main { height: 980px; background: blue }
            footer { height: 20px; background: cyan }
            .resized footer { background: black }
            @media print { section { background: black } }
          </style>
          <nav></nav><aside></aside><section></section><main></main><footer></footer>
          <script>
            function checkHeight() {
              if (innerHeight !== 844) document.body.classList.add('resized');
            }
            checkHeight();
            addEventListener('resize', checkHeight);
          </script>`);
      if (req.url === '/next')
        return res.end(`<!doctype html><title>Next</title>
   <script>
     const timer=window.setTimeout;
     window.setTimeout=(fn,ms,...args)=>{
       if(ms===100) document.title='Repeated initial delay';
       return timer(fn,ms,...args);
     };
   </script>
   <style>body{margin:0;height:1800px;background:linear-gradient(red 0 200px,blue 200px)}</style>`);
      res.end(`<!doctype html><title>Start</title><input id="field"><button>Copy</button>
   <a href="/next">Continue</a><img src="${foreign}blocked">
   <script>
   const frame=document.createElement('iframe');
   frame.name='childFrame';
   document.body.append(frame);
   const safe=[window,frame.contentWindow,frame.contentDocument?.defaultView,window.frames[0],window.childFrame]
     .every(w=>!w||(!w.AudioContext&&!w.webkitAudioContext&&!w.RTCPeerConnection&&!w.webkitRTCPeerConnection&&!w.WebTransport));
   document.querySelector('button').onclick=()=>{
     // Keep the sentinel on the page, even if the helper stops blocking copy.
     let sentinel='';
     document.addEventListener('copy',e=>{ e.preventDefault(); sentinel='copied'; });
     const fallback=Object.getOwnPropertyDescriptor(Document.prototype,'execCommand');
     const copy=!navigator.clipboard && fallback?.configurable===false &&
       !String(document.execCommand).includes('[native code]') ? document.execCommand('copy') : 'unsafe';
     const popup=window.open('/popup');
     const prevented=['copy','cut','paste','dragstart','drop'].every(name=>!document.dispatchEvent(new Event(name,{bubbles:true,cancelable:true})));
     document.title=JSON.stringify({safe,copy,sentinel,share:!!navigator.share,canShare:!!navigator.canShare,
       popup:!!popup,prevented,field:document.querySelector('input').value});
     console.warn('checked');
   };
   </script>`);
    });
    async function capture(path: string, actions: object[] = [], fullPage = false) {
      const run = mkdtempSync(join(dir, 'run-'));
      const output = join(run, 'page.png');
      const json = await new Promise<string>((resolve, reject) => {
        const child = execFile(bin, [], { timeout: 20000 }, (err, out) =>
          err ? reject(err) : resolve(out)
        );
        child.stdin!.end(
          JSON.stringify({
            url: 'http://127.0.0.1:' + port + path,
            ...(path === '/protected' && { proof: 'fixture-proof' }),
            allowedPorts: [port],
            output,
            width: 390,
            height: 844,
            waitMs: 100,
            overlap: secret.length,
            colorScheme: 'light',
            actions,
            fullPage
          })
        );
      });
      assert.equal(statSync(join(run, 'rules')).mode & 0o777, 0o700);
      assert.equal(statSync(output).mode & 0o777, 0o600);
      return { report: JSON.parse(json), png: PNG.sync.read(readFileSync(output)) };
    }
    const protectedPage = await capture('/protected');
    assert.equal(protectedPage.report.title, 'Orchard');
    assert.equal(protectedPage.report.status, 200);
    assert.ok(!JSON.stringify(protectedPage.report).includes('fixture-proof'));
    const { report } = await capture(boundary(512));
    assert.equal(report.path, boundary(512));
    assert.equal(report.title, boundary(256));
    assert.equal(report.events[0][1], boundary(240));
    const first = await capture('/', [
      { type: 'fill', selector: '#field', value: 'fixture' },
      { type: 'click', text: 'Copy' }
    ]);
    assert.equal(first.report.activationPolicy, 'prohibited');
    assert.equal(first.report.status, 200);
    assert.deepEqual(JSON.parse(first.report.title), {
      safe: true,
      copy: false,
      sentinel: '',
      share: false,
      canShare: false,
      popup: false,
      prevented: true,
      field: 'fixture'
    });
    assert.equal(popups, 0);
    assert.deepEqual(first.report.actions, [
      { type: 'fill', ok: true },
      { type: 'click', ok: true }
    ]);
    assert.deepEqual(first.report.events, [['warn', 'checked']]);
    assert.ok(first.report.blocked >= 1);
    assert.equal(first.png.width, 390);
    const next = await capture(
      '/',
      [
        { type: 'click', text: 'Continue' },
        { type: 'scroll', y: 400 }
      ],
      true
    );
    assert.equal(next.report.path, '/next');
    assert.equal(next.report.title, 'Next');
    assert.deepEqual(next.report.actions, [
      { type: 'click', ok: true, navigation: true },
      { type: 'scroll', ok: true }
    ]);
    assert.equal(next.report.scrollY, 400);
    assert.equal(next.png.height, 1800);
    assert.deepEqual(color(next.png, 0, 0), [255, 0, 0]);
    assert.deepEqual(color(next.png, next.png.width - 1, 1799), [0, 0, 255]);
    await t.test('full page keeps 100vh and draws fixed and sticky bars once', async () => {
      const { report, png } = await capture('/viewport', [], true);
      assert.equal(report.height, 844);
      assert.equal(report.scrollHeight, 1844);
      assert.equal(png.width, 390);
      assert.equal(png.height, 1844);
      assert.deepEqual(color(png, 100, 843), [255, 0, 0]);
      assert.deepEqual(color(png, 100, 844), [0, 0, 255], '100vh must end at the requested height');
      assert.deepEqual(color(png, 10, 10), [255, 255, 0]);
      assert.deepEqual(color(png, 100, 10), [0, 255, 0]);
      for (const y of [854, 1698]) {
        assert.deepEqual(color(png, 10, y), [0, 0, 255], 'fixed bar repeated');
        assert.deepEqual(color(png, 100, y), [0, 0, 255], 'sticky bar repeated');
      }
      assert.deepEqual(color(png, 100, 1823), [0, 0, 255]);
      assert.deepEqual(color(png, 100, 1824), [0, 255, 255], 'innerHeight changed during capture');
    });
    await t.test('tall pages are cropped at 3200 CSS pixels before scaling', async () => {
      const { report, png } = await capture('/tall', [], true);
      assert.equal(report.scrollHeight, 3600);
      assert.equal(png.height, 2048);
      assert.equal(png.width, Math.floor((390 * 2048) / 3200));
      // Sample inside the content, away from macOS's optional scrollbar gutter.
      assert.deepEqual(color(png, 120, 63), [0, 255, 0]);
      assert.deepEqual(color(png, 120, 64), [0, 0, 255]);
      assert.deepEqual(color(png, 120, 2047), [0, 0, 255]);
    });
    const redirected = await capture('/redirect-on-load', [{ type: 'scroll', y: 250 }]);
    assert.equal(redirected.report.path, '/next');
    assert.equal(redirected.report.title, 'Next');
    assert.equal(redirected.report.scrollY, 250);
    for (const path of ['/download', '/local', '/external'])
      await assert.rejects(capture(path), { code: 1 });
    assert.equal(escaped, 0);
  }
);
