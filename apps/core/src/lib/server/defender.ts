// Defender: how safe this Mac is today, checked read-only. The report never changes a setting; each
// finding says why and how to fix it. Secrets are counted and their files named, never read out.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run as runFile } from '@uuli/platform';
import { BROWSERS } from '@uuli/funnel';
import { NO_HOME, readHome } from './homes.ts';

export type Level = 'good' | 'warn' | 'bad' | 'info';

import { firewallState, type FirewallState } from '../firewall.ts';

export interface Finding {
  firewall?: FirewallState;
  id: string;
  area: 'protection' | 'exposure' | 'secrets' | 'software';
  level: Level;
  title: string;
  /** What Uuli saw, plainly. */
  detail: string;
  /** Why it matters, in one or two sentences. */
  why?: string;
  /** How to fix it, one step each. */
  fix?: string[];
  /** A System Settings pane to open. */
  pane?: string;
  /** Names of the files or items involved (never their contents). */
  items?: string[];
  extensions?: { browser: string; names: string[] }[];
}

// Through the platform's runner, which never starts a Mac path on Windows.
const run = async (file: string, args: string[], ms = 15_000) => {
  const r = await runFile(file, args, {
    timeoutMs: ms,
    maxBuffer: 16 * 1024 * 1024,
    killSignal: 'SIGTERM'
  });
  return { ok: r.ok, out: r.stdout, err: r.stderr };
};

const PANE = {
  security: 'x-apple.systempreferences:com.apple.preference.security',
  firewall: 'x-apple.systempreferences:com.apple.Network-Settings.extension?Firewall',
  updates: 'x-apple.systempreferences:com.apple.Software-Update-Settings.extension',
  lock: 'x-apple.systempreferences:com.apple.Lock-Screen-Settings.extension',
  users: 'x-apple.systempreferences:com.apple.Users-Groups-Settings.extension',
  sharing: 'x-apple.systempreferences:com.apple.Sharing-Settings.extension',
  login: 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension',
  timemachine: 'x-apple.systempreferences:com.apple.Time-Machine-Settings.extension'
};

async function protection(): Promise<Finding[]> {
  const out: Finding[] = [];
  const [fv, fw, stealth, gk, sip, lock, auto, su, tm] = await Promise.all([
    run('/usr/bin/fdesetup', ['status']),
    run('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']),
    run('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getstealthmode']),
    run('/usr/sbin/spctl', ['--status']),
    run('/usr/bin/csrutil', ['status']),
    run('/usr/sbin/sysadminctl', ['-screenLock', 'status']),
    run('/usr/bin/defaults', [
      'read',
      '/Library/Preferences/com.apple.loginwindow',
      'autoLoginUser'
    ]),
    run('/usr/bin/defaults', ['read', '/Library/Preferences/com.apple.SoftwareUpdate']),
    run('/usr/bin/tmutil', ['latestbackup'])
  ]);

  const fvOn = /FileVault is On/i.test(fv.out);
  out.push({
    id: 'filevault',
    area: 'protection',
    level: fvOn ? 'good' : 'bad',
    title: fvOn ? 'Your disk is encrypted' : 'Your disk is not encrypted',
    detail: fvOn ? 'FileVault is on.' : 'FileVault is off.',
    why: 'If this Mac is lost or stolen, FileVault keeps everything on it unreadable without your password.',
    fix: fvOn
      ? undefined
      : [
          'Open Privacy & Security.',
          'Find FileVault and click Turn On.',
          'Keep the recovery key somewhere safe that is not this Mac.'
        ],
    pane: fvOn ? undefined : PANE.security
  });

  const firewall = firewallState(fw);
  if (firewall === 'unverified') {
    out.push({
      id: 'firewall',
      firewall,
      area: 'protection',
      level: 'warn',
      title: 'Firewall status unverified',
      detail: 'Uuli couldn’t read the firewall switch. Check again or look in Network settings.',
      pane: PANE.firewall
    });
  } else {
    const fwOn = firewall === 'on';
    out.push({
      id: 'firewall',
      firewall,
      area: 'protection',
      level: fwOn ? 'good' : 'warn',
      title: fwOn ? 'The firewall is on' : 'The firewall is off',
      detail: fwOn
        ? /enabled/i.test(stealth.out)
          ? 'On, in stealth mode.'
          : 'On.'
        : 'Apps on this Mac can accept connections from any network you join.',
      why: 'The firewall helps block unwanted incoming connections on shared networks.',
      fix: fwOn
        ? undefined
        : [
            'Open Network, then Firewall.',
            'Switch the firewall on.',
            'Return to Defender and choose Check again to verify the firewall switch.'
          ],
      pane: fwOn ? undefined : PANE.firewall
    });
  }

  const gkOn = /enabled/i.test(gk.out + gk.err);
  out.push({
    id: 'gatekeeper',
    area: 'protection',
    level: gkOn ? 'good' : 'bad',
    title: gkOn ? 'Gatekeeper checks new apps' : 'Gatekeeper is off',
    detail: gkOn
      ? 'Apps must be signed and checked by Apple before they open.'
      : 'Any app can open, signed or not.',
    why: 'Gatekeeper is what stops a fake installer from running the moment you open it.',
    fix: gkOn
      ? undefined
      : [
          'In Terminal, run: sudo spctl --master-enable',
          'Then, in Privacy & Security, allow apps from the App Store and identified developers.'
        ],
    pane: gkOn ? undefined : PANE.security
  });

  const sipOn = /enabled/i.test(sip.out);
  out.push({
    id: 'sip',
    area: 'protection',
    level: sipOn ? 'good' : 'bad',
    title: sipOn ? 'System Integrity Protection is on' : 'System Integrity Protection is off',
    detail: sipOn
      ? 'macOS protects its own files from change.'
      : 'Software can change macOS itself.',
    why: 'With it off, malware that gets in can hide inside the system.',
    fix: sipOn
      ? undefined
      : [
          'Restart into Recovery (hold the power button on Apple silicon).',
          'Open Terminal from Utilities and run: csrutil enable',
          'Restart.'
        ]
  });

  const delay = /delay is (\d+) seconds/i.exec(lock.err + lock.out);
  const immediate = /immediate/i.test(lock.err + lock.out);
  const secs = immediate ? 0 : delay ? Number(delay[1]) : null;
  if (secs !== null)
    out.push({
      id: 'screenlock',
      area: 'protection',
      level: secs <= 60 ? 'good' : secs <= 300 ? 'warn' : 'bad',
      title:
        secs <= 60
          ? 'The screen locks right away'
          : `Your password is asked ${Math.round(secs / 60)} minutes after the screen sleeps`,
      detail:
        secs <= 60
          ? 'Asks for your password as soon as the screen sleeps or the screen saver starts.'
          : 'Anyone at your desk in that window can use the Mac.',
      why: 'Walking away from an unlocked Mac is the easiest way in.',
      fix:
        secs <= 60
          ? undefined
          : [
              'Open Lock Screen.',
              'Set "Require password after screen saver begins or display is turned off" to Immediately.'
            ],
      pane: secs <= 60 ? undefined : PANE.lock
    });

  const autoLogin = auto.ok && auto.out.trim().length > 0;
  out.push({
    id: 'autologin',
    area: 'protection',
    level: autoLogin ? 'bad' : 'good',
    title: autoLogin ? 'This Mac logs in without a password' : 'A password is needed to log in',
    detail: autoLogin ? 'Automatic login is on.' : 'Automatic login is off.',
    why: 'With automatic login, anyone who turns the Mac on is in.',
    fix: autoLogin ? ['Open Users & Groups.', 'Set "Automatically log in as" to Off.'] : undefined,
    pane: autoLogin ? PANE.users : undefined
  });

  const s = su.out;
  const autoUpdates = /AutomaticallyInstallMacOSUpdates = 1/.test(s);
  const security = /CriticalUpdateInstall = 1/.test(s) && /ConfigDataInstall = 1/.test(s);
  const pending = (s.match(/"Display Name" = "?([^";\n]+)"?;/g) ?? []).map((x) =>
    x.replace(/"Display Name" = "?|"?;/g, '')
  );
  out.push({
    id: 'updates',
    area: 'protection',
    level: pending.length ? 'warn' : security ? 'good' : 'warn',
    title: pending.length
      ? `${pending.length} update${pending.length === 1 ? '' : 's'} waiting`
      : security
        ? 'Security updates install themselves'
        : 'Security updates are not automatic',
    detail: pending.length
      ? `Waiting: ${pending.join(', ')}.`
      : `${security ? 'Security responses and system files update on their own' : 'Security responses do not install on their own'}${autoUpdates ? '; macOS updates too.' : '.'}`,
    why: 'Most attacks use holes that already have a fix. Updates close them.',
    fix:
      pending.length || !security
        ? [
            'Open Software Update.',
            pending.length ? 'Install what is waiting.' : 'Click the (i) by Automatic updates.',
            'Turn on "Install Security Responses and system files".'
          ]
        : undefined,
    pane: pending.length || !security ? PANE.updates : undefined,
    items: pending.length ? pending : undefined
  });

  const backup = tm.ok && /\//.test(tm.out);
  out.push({
    id: 'backup',
    area: 'protection',
    level: backup ? 'good' : 'warn',
    title: backup ? 'Time Machine is backing up' : 'Uuli found no Time Machine backup',
    detail: backup
      ? 'A recent backup exists.'
      : 'No backup was reachable just now. If you back up another way, ignore this.',
    why: 'A backup is what saves you from ransomware, a dead disk or a deleted folder.',
    fix: backup
      ? undefined
      : ['Plug in an external drive.', 'Open Time Machine and add it as a backup disk.'],
    pane: backup ? undefined : PANE.timemachine
  });
  return out;
}

const PORTS: Record<string, string> = {
  '22': 'Remote Login (SSH)',
  '5900': 'Screen Sharing',
  '445': 'File Sharing',
  '548': 'File Sharing (AFP)',
  '3283': 'Remote Management',
  '7000': 'AirPlay Receiver',
  '5000': 'AirPlay Receiver',
  '631': 'Printer Sharing',
  '3689': 'Media Sharing'
};
const RISKY = new Set(['22', '5900', '445', '548', '3283']);

async function exposure(): Promise<Finding[]> {
  const n = await run('/usr/sbin/netstat', ['-anv', '-p', 'tcp']);
  const ports = new Set<string>();
  for (const line of n.out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols[5] !== 'LISTEN') continue;
    const local = cols[3];
    if (local.startsWith('127.') || local.startsWith('::1')) continue;
    ports.add(local.split('.').at(-1) ?? '');
  }
  const named = [...ports].filter((p) => PORTS[p]);
  const risky = named.filter((p) => RISKY.has(p));
  const others = [...ports].filter((p) => !PORTS[p] && Number(p) < 49152);
  const out: Finding[] = [];
  out.push({
    id: 'sharing',
    area: 'exposure',
    level: risky.length ? 'warn' : 'good',
    title: risky.length
      ? `${risky.map((p) => PORTS[p]).join(', ')} ${risky.length === 1 ? 'is' : 'are'} open to the network`
      : 'No remote access is switched on',
    detail: risky.length
      ? 'Anyone on the same network can try to log in to these.'
      : named.length
        ? `Listening: ${[...new Set(named.map((p) => PORTS[p]))].join(', ')}.`
        : 'Remote Login, Screen Sharing and File Sharing are off.',
    why: 'Each sharing service is a door. Leave on only the ones you use, and only on networks you trust.',
    fix: risky.length ? ['Open Sharing.', 'Turn off any service you do not use.'] : undefined,
    pane: risky.length ? PANE.sharing : undefined
  });
  if (others.length)
    out.push({
      id: 'listening',
      area: 'exposure',
      level: 'info',
      title: `${others.length} other app${others.length === 1 ? '' : 's'} listen${others.length === 1 ? 's' : ''} for connections`,
      detail: `Ports ${others.sort((a, b) => Number(a) - Number(b)).join(', ')} accept connections from other machines. Often a development server or a sync app.`,
      why: 'Development servers bound to every network are reachable by anyone on your Wi-Fi. Bind them to 127.0.0.1, or keep the firewall on.',
      items: others
    });
  return out;
}

const TOKEN =
  /(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9-_]{20,}|sk-ant-[A-Za-z0-9-_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z-_]{35}|(?:export\s+)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|APIKEY)[A-Z0-9_]*\s*=\s*['"]?[^\s'"$]{12,})/g;

function secrets(home: string): Finding[] {
  const out: Finding[] = [];
  // SSH keys: unprotected or readable by others.
  const sshDir = join(home, '.ssh');
  const bare: string[] = [];
  const loose: string[] = [];
  if (existsSync(sshDir))
    for (const f of readdirSync(sshDir)) {
      const p = join(sshDir, f);
      let text = '';
      try {
        if (!statSync(p).isFile() || statSync(p).size > 64 * 1024) continue;
        text = readFileSync(p, 'utf8');
      } catch {
        continue;
      }
      if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) continue;
      const mode = statSync(p).mode & 0o077;
      if (mode) loose.push(f);
      // An OpenSSH key without a passphrase uses the cipher "none" in its header.
      const body = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      let unprotected = false;
      try {
        unprotected = Buffer.from(body, 'base64')
          .subarray(0, 64)
          .toString('latin1')
          .includes('none');
      } catch {
        unprotected = false;
      }
      if (/ENCRYPTED/.test(text)) unprotected = false;
      if (unprotected) bare.push(f);
    }
  if (bare.length || loose.length)
    out.push({
      id: 'ssh',
      area: 'secrets',
      level: loose.length ? 'bad' : 'warn',
      title: loose.length
        ? `${loose.length} SSH key${loose.length === 1 ? '' : 's'} other users can read`
        : `${bare.length} SSH key${bare.length === 1 ? ' has' : 's have'} no passphrase`,
      detail: [
        bare.length ? `No passphrase: ${bare.join(', ')}.` : '',
        loose.length ? `Readable by others: ${loose.join(', ')}.` : ''
      ]
        .filter(Boolean)
        .join(' '),
      why: 'A key without a passphrase works for anyone who copies the file, and malware looks for exactly these.',
      fix: [
        ...(loose.length ? ['In Terminal: chmod 600 ~/.ssh/<key name>'] : []),
        ...(bare.length
          ? [
              'Add a passphrase: ssh-keygen -p -f ~/.ssh/<key name>',
              'Let the Keychain remember it: add "UseKeychain yes" to ~/.ssh/config'
            ]
          : [])
      ],
      items: [...new Set([...bare, ...loose])]
    });
  else if (existsSync(sshDir))
    out.push({
      id: 'ssh',
      area: 'secrets',
      level: 'good',
      title: 'Your SSH keys are protected',
      detail: 'Every private key has a passphrase and only you can read it.'
    });

  // Files that commonly hold credentials in plain text.
  const plain = [
    ['.aws/credentials', 'AWS keys'],
    ['.netrc', 'logins for servers'],
    ['.npmrc', 'an npm token', /_authToken/],
    ['.pypirc', 'a PyPI password', /password/],
    ['.docker/config.json', 'Docker registry logins', /"auth"\s*:/],
    ['.git-credentials', 'Git passwords']
  ] as const;
  const found: string[] = [];
  for (const [rel, what, must] of plain) {
    const p = join(home, rel);
    try {
      if (!existsSync(p)) continue;
      if (must && !must.test(readFileSync(p, 'utf8'))) continue;
      found.push(`~/${rel} (${what})`);
    } catch {
      // Unreadable is fine: it is not lying open.
    }
  }
  if (found.length)
    out.push({
      id: 'plain-secrets',
      area: 'secrets',
      level: 'warn',
      title: `${found.length} file${found.length === 1 ? '' : 's'} hold${found.length === 1 ? 's' : ''} logins in plain text`,
      detail: 'Uuli named the files and did not read the values.',
      why: 'Any app or script you run can read these files. Stealer malware goes straight for them.',
      fix: [
        'Move what you can to the Keychain or a password manager (most tools can read from it).',
        'Delete tokens you no longer use, and revoke them at the service.'
      ],
      items: found
    });

  // Tokens pasted into shell history.
  let hits = 0;
  const files: string[] = [];
  for (const f of ['.zsh_history', '.bash_history']) {
    const p = join(home, f);
    try {
      const text = readFileSync(p, 'latin1');
      const n = (text.match(TOKEN) ?? []).length;
      if (n) {
        hits += n;
        files.push(`~/${f}`);
      }
    } catch {
      // No history file.
    }
  }
  out.push(
    hits
      ? {
          id: 'history',
          area: 'secrets',
          level: 'warn',
          title: `${hits} secret${hits === 1 ? '' : 's'} sit${hits === 1 ? 's' : ''} in your shell history`,
          detail: `Tokens or passwords typed or pasted at the command line, in ${files.join(' and ')}. Uuli counted them and did not keep them.`,
          why: 'Shell history is a plain file. Anything that reads your home folder can lift a token from it.',
          fix: [
            'Rotate any token you still use (make a new one, revoke the old one).',
            'Remove the lines from the history file, or clear it.',
            'Next time, read secrets from the Keychain instead of pasting them.'
          ],
          items: files
        }
      : {
          id: 'history',
          area: 'secrets',
          level: 'good',
          title: 'No secrets in your shell history',
          detail: 'Uuli found no tokens or passwords in it.'
        }
  );
  return out;
}

async function signedBy(path: string): Promise<'apple' | 'developer' | 'unsigned' | 'missing'> {
  if (!existsSync(path)) return 'missing';
  const r = await run('/usr/bin/codesign', ['-dv', '--verbose=2', path], 8_000);
  const text = r.err + r.out;
  if (/not signed/i.test(text)) return 'unsigned';
  if (/Authority=Apple/i.test(text) || /Authority=Software Signing/i.test(text)) return 'apple';
  if (/Authority=Developer ID|Authority=Apple Development|TeamIdentifier=[A-Z0-9]{10}/i.test(text))
    return 'developer';
  return 'unsigned';
}

/** Each Chromium browser's data folder, with the name Defender shows, in `BROWSERS` order. */
export function extensionRoots(home: string): { browser: string; base: string }[] {
  return BROWSERS.flatMap((b) =>
    b.chromium ? [{ browser: b.label, base: join(home, b.chromium) }] : []
  );
}

async function software(home: string): Promise<Finding[]> {
  const out: Finding[] = [];
  // Things that start on their own.
  const odd: string[] = [];
  let total = 0;
  for (const dir of [
    join(home, 'Library/LaunchAgents'),
    '/Library/LaunchAgents',
    '/Library/LaunchDaemons'
  ]) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith('.plist'));
    } catch {
      continue;
    }
    for (const f of names) {
      total++;
      const p = await run(
        '/usr/bin/plutil',
        ['-extract', 'ProgramArguments.0', 'raw', '-o', '-', join(dir, f)],
        5_000
      );
      const q = p.ok
        ? p
        : await run(
            '/usr/bin/plutil',
            ['-extract', 'Program', 'raw', '-o', '-', join(dir, f)],
            5_000
          );
      const program = q.out.trim();
      if (!program.startsWith('/')) continue;
      const s = await signedBy(program);
      if (s === 'unsigned' || s === 'missing')
        odd.push(
          `${f.replace(/\.plist$/, '')} (${s === 'missing' ? 'its program is gone' : 'unsigned'})`
        );
    }
  }
  out.push(
    odd.length
      ? {
          id: 'startup',
          area: 'software',
          level: 'warn',
          title: `${odd.length} thing${odd.length === 1 ? '' : 's'} start${odd.length === 1 ? 's' : ''} with your Mac that ${odd.length === 1 ? 'is' : 'are'} unsigned or broken`,
          detail: `Of ${total} launch agents and daemons. Unsigned is not always bad (your own scripts, Homebrew services), but it is where malware hides.`,
          why: 'Malware keeps itself running by adding a launch agent. One you do not recognise is worth a look.',
          fix: [
            'Open Login Items & Extensions and check "Allow in the Background".',
            'Turn off anything you do not recognise, then search its name before deleting it.'
          ],
          pane: PANE.login,
          items: odd
        }
      : {
          id: 'startup',
          area: 'software',
          level: 'good',
          title: 'Everything that starts with your Mac is signed',
          detail: `${total} launch agents and daemons checked.`
        }
  );

  // Apps from unidentified developers.
  const apps = readdirSync('/Applications').filter((a) => a.endsWith('.app'));
  const unsigned: string[] = [];
  for (let i = 0; i < apps.length; i += 8) {
    const batch = apps.slice(i, i + 8);
    const res = await Promise.all(batch.map((a) => signedBy(join('/Applications', a))));
    res.forEach((r, j) => r === 'unsigned' && unsigned.push(batch[j].replace(/\.app$/, '')));
  }
  out.push(
    unsigned.length
      ? {
          id: 'apps',
          area: 'software',
          level: 'warn',
          title: `${unsigned.length} app${unsigned.length === 1 ? ' is' : 's are'} not signed`,
          detail: `Of ${apps.length} in Applications. An unsigned app has no developer Apple can hold to account.`,
          why: 'Cracked and fake apps are usually unsigned. If you did not build it yourself, check where it came from.',
          fix: [
            'Delete any you do not recognise or no longer use.',
            'Reinstall the rest from the developer’s own site or the App Store.'
          ],
          items: unsigned
        }
      : {
          id: 'apps',
          area: 'software',
          level: 'good',
          title: 'Every app is signed',
          detail: `${apps.length} apps in Applications checked.`
        }
  );

  const extensions = extensionFinding(home);
  if (extensions) out.push(extensions);
  return out;
}

// Count an extension once per browser, even when it appears in several profiles.
export function extensionFinding(home: string): Finding | undefined {
  const groups: NonNullable<Finding['extensions']> = [];
  let extCount = 0;
  let broad = 0;
  for (const { browser, base } of extensionRoots(home)) {
    if (!existsSync(base)) continue;
    const names = new Map<string, string>();
    for (const profile of readdirSync(base).filter(
      (d) => d === 'Default' || d.startsWith('Profile ')
    )) {
      const extDir = join(base, profile, 'Extensions');
      if (!existsSync(extDir)) continue;
      for (const id of readdirSync(extDir)) {
        let versions: string[] = [];
        try {
          versions = readdirSync(join(extDir, id));
        } catch {
          continue;
        }
        const v = versions.sort().at(-1);
        if (!v) continue;
        try {
          const m = JSON.parse(readFileSync(join(extDir, id, v, 'manifest.json'), 'utf8')) as {
            name?: string;
            permissions?: string[];
            host_permissions?: string[];
            content_scripts?: { matches?: string[] }[];
            default_locale?: string;
          };
          extCount++;
          const perms = [
            ...(m.permissions ?? []),
            ...(m.host_permissions ?? []),
            ...(m.content_scripts ?? []).flatMap((c) => c.matches ?? [])
          ];
          if (
            !perms.some(
              (p) =>
                p === '<all_urls>' || p === '*://*/*' || p === 'http://*/*' || p === 'https://*/*'
            )
          )
            continue;
          let name = m.name ?? id;
          if (name.startsWith('__MSG_')) {
            const key = name.slice(6, -2);
            for (const loc of [m.default_locale ?? 'en', 'en', 'en_US']) {
              try {
                const msgs = JSON.parse(
                  readFileSync(join(extDir, id, v, '_locales', loc, 'messages.json'), 'utf8')
                ) as Record<string, { message: string }>;
                const hit = Object.entries(msgs).find(
                  ([k]) => k.toLowerCase() === key.toLowerCase()
                );
                if (hit) {
                  name = hit[1].message;
                  break;
                }
              } catch {
                // That locale is not there.
              }
            }
          }
          names.set(id, typeof name === 'string' && name.trim() ? name : id);
        } catch {
          // A broken manifest is not ours to judge.
        }
      }
    }
    if (names.size) {
      broad += names.size;
      groups.push({ browser, names: [...names.values()].sort((a, b) => a.localeCompare(b)) });
    }
  }
  if (!extCount) return;
  return {
    id: 'extensions',
    area: 'software',
    level: broad > 3 ? 'warn' : broad ? 'info' : 'good',
    title: broad
      ? `${broad} browser extension${broad === 1 ? ' can' : 's can'} read every page you visit`
      : 'No extension can read every page',
    detail: broad
      ? 'Including pages where you bank, sign in and type passwords.'
      : `${extCount} extensions checked.`,
    why: 'Extensions get sold, and the new owner gets everything the old one could see. Keep only the ones you need.',
    fix: broad
      ? [
          'Open your browser’s extensions page.',
          'Remove what you do not use; for the rest, set Site access to "On click".'
        ]
      : undefined,
    extensions: broad ? groups : undefined
  };
}

export interface DefenderReport {
  at: string;
  findings: Finding[];
  score: { good: number; warn: number; bad: number; info: number };
}

/** The whole check. Slow (app signatures). */
export async function defenderReport(): Promise<DefenderReport> {
  const home = readHome() ?? NO_HOME;
  const [p, e, s] = await Promise.all([protection(), exposure(), software(home)]);
  const findings = [...p, ...e, ...secrets(home), ...s];
  const score = { good: 0, warn: 0, bad: 0, info: 0 };
  for (const f of findings) score[f.level]++;
  return { at: new Date().toISOString(), findings, score };
}
