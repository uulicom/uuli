// Run in a Dev desktop session with UULI_PROJECT_HELPER set to the matching binary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const helper = process.env.UULI_PROJECT_HELPER;
test(
  'guest inspector renders a fresh page, drives controls and rejects other ports',
  { skip: !helper || !['linux', 'win32'].includes(process.platform), timeout: 60000 },
  async (t) => {
    const listen = async (server: Server) => {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      t.after(() => {
        server.close();
        server.closeAllConnections();
      });
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      return addr.port;
    };
    let leaked = false;
    const forbidden = await listen(
      createServer((_, res) => {
        leaked = true;
        res.end();
      })
    );
    let revision = 'first';
    const port = await listen(
      createServer((_, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<style>body{background:green;height:1250px}</style><input id="field"><button onclick="document.title=document.querySelector(&quot;#field&quot;).value+&quot;' +
            revision +
            '&quot;">Save</button><img src="http://127.0.0.1:' +
            forbidden +
            '/test">'
        );
      })
    );
    for (const fullPage of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), 'uuli-inspect-'));
      t.after(() => rmSync(dir, { force: true, recursive: true }));
      const output = join(dir, 'capture.png');
      const report = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          helper!,
          ['--uuli-preview-inspect'],
          { timeout: 22000, windowsHide: true },
          (err, out, stderr) => (err ? reject(Error(String(err) + ' ' + stderr)) : resolve(out))
        );
        child.stdin!.end(
          JSON.stringify({
            url: 'http://127.0.0.1:' + port + '/render',
            allowedPorts: [port],
            output,
            overlap: 0,
            width: 390,
            height: 844,
            colorScheme: 'dark',
            waitMs: 400,
            fullPage,
            actions: [
              { type: 'fill', selector: '#field', value: 'test-' },
              { type: 'click', text: 'Save' }
            ]
          })
        );
      });
      const data = JSON.parse(report);
      assert.equal(data.path, '/render');
      assert.equal(data.title, 'test-' + revision, report);
      assert.equal(data.width, 390, report);
      const png = readFileSync(output);
      assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), 390);
      assert.equal(png.readUInt32BE(20), fullPage ? data.scrollHeight : 844);
      assert.equal(leaked, false);
      revision = 'second';
    }
  }
);
