// Run with the preview's own Node 24. Everything the sample can scan comes
// from this new temporary home. No profile, login or machine history is needed.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SAMPLE_PORT = 4688;

function dir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

function database(path, seed) {
  dir(dirname(path));
  const db = new DatabaseSync(path);
  try {
    seed(db);
  } finally {
    db.close();
  }
}

export function sampleProfile(root) {
  const home = dir(join(root, 'Garden club'));
  const local = dir(join(home, 'AppData', 'Local'));
  for (const [file, words] of [
    [
      'Documents/Café Garden Project.txt',
      'The café garden opens on Saturday. Bring herbs for the raised beds, labels and the blue watering can.'
    ],
    [
      'Documents/Greenhouse rota.md',
      '# Greenhouse rota\n\nWater the seedlings on Monday and Thursday. Check the tomatoes and air the greenhouse each afternoon.'
    ],
    [
      'Documents/Seed library.md',
      '# Seed library\n\nCollect the violet seeds for the community seed exchange at the garden gate.'
    ],
    [
      'Desktop/Spring planting plan.txt',
      'Sow peas and carrots this month. Save a tray of seedlings for the new volunteers.'
    ],
    [
      'Downloads/Garden club newsletter.txt',
      'Spring garden day starts at ten in the greenhouse. Bring gloves and share a pot of herbs.'
    ]
  ]) {
    const path = join(home, file);
    dir(dirname(path));
    writeFileSync(path, words + '\n');
  }

  // Chromium stores microseconds since 1601. Notification time uses 100 ns ticks.
  const ago = (minutes) => (BigInt(Date.now() - minutes * 60_000) + 11_644_473_600_000n) * 1000n;
  database(join(local, 'Microsoft/Edge/User Data/Default/History'), (db) => {
    db.exec(
      'CREATE TABLE urls(id INTEGER PRIMARY KEY,url TEXT,title TEXT,visit_count INTEGER,last_visit_time INTEGER); CREATE TABLE visits(id INTEGER PRIMARY KEY,url INTEGER,visit_time INTEGER,transition INTEGER,from_visit INTEGER,visit_duration INTEGER)'
    );
    const url = db.prepare('INSERT INTO urls VALUES (?,?,?,?,?)');
    // Each visit is its own destination. The reader ignores intermediate redirects.
    const visit = db.prepare('INSERT INTO visits VALUES (?,?,?,0x20000000,0,30000000)');
    for (const [i, title] of [
      'Allotment calendar',
      'Greenhouse guide',
      'Seed exchange',
      'Planting herbs',
      'Spring workshops',
      'Garden volunteers'
    ].entries()) {
      const at = ago(20 + i * 40);
      url.run(i + 1, 'https://garden.example.org/club/' + (i + 1), title, 1, at);
      visit.run(i + 1, i + 1, at);
    }
  });
  database(join(local, 'Microsoft/Windows/Notifications/wpndatabase.db'), (db) => {
    db.exec(
      "CREATE TABLE NotificationHandler(RecordId INTEGER PRIMARY KEY, PrimaryId TEXT); CREATE TABLE Notification(Id INTEGER PRIMARY KEY, HandlerId INTEGER, Type TEXT, Payload BLOB, ArrivalTime INTEGER); INSERT INTO NotificationHandler VALUES(1,'com.squirrel.slack.slack'),(2,'MSTeams_8wekyb3d8bbwe!MSTeams')"
    );
    const alert = db.prepare("INSERT INTO Notification VALUES (?,?,'toast',?,?)");
    const preview = (name, text) =>
      Buffer.from(
        '<toast><visual><binding template="ToastGeneric"><text>' +
          name +
          '</text><text>' +
          text +
          '</text></binding></visual></toast>'
      );
    alert.run(
      1,
      1,
      preview('Mara Quill', 'Can you bring the violet seeds to the garden tomorrow?'),
      ago(21) * 10n
    );
    alert.run(
      2,
      2,
      preview('Wren Calder', 'The greenhouse is ready for Saturday. I have the tools.'),
      ago(7) * 10n
    );
  });

  // Build from an allowlist so AI logins, launch hooks and the normal PATH
  // never cross into the sample. Give WebView2 a separate cache as well.
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  const temp = dir(join(root, 'Temp'));
  return {
    SystemRoot: system,
    WINDIR: system,
    SystemDrive: system.slice(0, 2),
    ComSpec: join(system, 'System32', 'cmd.exe'),
    PATH: [
      join(system, 'System32'),
      system,
      join(system, 'System32', 'WindowsPowerShell', 'v1.0')
    ].join(';'),
    USERPROFILE: home,
    HOME: home,
    APPDATA: dir(join(home, 'AppData/Roaming')),
    LOCALAPPDATA: local,
    TEMP: temp,
    TMP: temp,
    WEBVIEW2_USER_DATA_FOLDER: dir(join(root, 'WebView')),
    UULI_HOME: dir(join(root, 'Memory')),
    UULI_SCAN_HOME: home,
    UULI_SANDBOX: '1',
    UULI_NO_WATCH: '1',
    UULI_PORT: String(SAMPLE_PORT),
    UULI_WINDOWS_SAMPLE: '1'
  };
}

// WinINet can make a protected compatibility junction in a new profile.
// Remove only the junction, never the contents of whatever it points to.
export function clearSample(root) {
  const alias = join(root, 'Garden club', 'AppData/Local/Microsoft/Windows/INetCache/Content.IE5');
  if (process.platform === 'win32' && lstatSync(alias, { throwIfNoEntry: false })?.isSymbolicLink())
    rmdirSync(alias);
  rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 });
}

export async function checkSamplePort() {
  // Keep the regular app on 4600, with its own WebView and sign-in cookie.
  await new Promise((resolve, reject) => {
    const check = createServer();
    check.once('error', () =>
      reject(Error('The sample port is busy. Close any open garden sample and try again.'))
    );
    check.listen(SAMPLE_PORT, '127.0.0.1', () => check.close(resolve));
  });
}

async function launch() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
    throw Error('Run the sample on Windows with Uuli installed.');
  const exe = join(process.env.LOCALAPPDATA, 'Uuli', 'uuli.exe');
  if (!existsSync(exe)) throw Error('Install the Uuli Windows preview first.');
  await checkSamplePort();
  const root = mkdtempSync(join(tmpdir(), 'uuli-garden-'));
  try {
    console.log('Opening the garden club sample. Choose Start sample in Uuli.');
    console.log('Close the sample window when finished. Its data is temporary.');
    const app = spawnSync(exe, [], {
      env: sampleProfile(root),
      cwd: dirname(exe),
      stdio: 'ignore'
    });
    if (app.error || app.status !== 0) throw Error('Could not run the installed preview.');
  } finally {
    clearSample(root);
  }
}
if (import.meta.main)
  launch().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
