// Build-time checks for the private sidecars. Never put a PDB or DWARF file in stage.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// MSF 7.0 stream 1 starts with version, signature, age and GUID. Compare both
// GUID and age to the executable's CodeView record, not just the PDB filename.
export function pdbIdentity(pdb: Buffer) {
  if (!pdb.subarray(0, 32).equals(Buffer.from('Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0')))
    throw Error('Expected an MSF 7 PDB');
  const word = (offset: number) => pdb.readUInt32LE(offset);
  const size = word(32);
  const length = word(44);
  if (
    ![512, 1024, 2048, 4096, 8192, 16384, 32768].includes(size) ||
    length > pdb.length ||
    Math.ceil(length / size) * 4 > size
  )
    throw Error('Invalid PDB directory');
  const block = (n: number) => {
    const b = pdb.subarray(n * size, (n + 1) * size);
    if (b.length !== size) throw Error('Missing PDB block');
    return b;
  };
  const map = block(word(52));
  const dir = Buffer.concat(
    Array.from({ length: Math.ceil(length / size) }, (_, i) => block(map.readUInt32LE(i * 4)))
  ).subarray(0, length);
  const count = dir.readUInt32LE(0);
  const first = dir.readUInt32LE(4);
  const info = dir.readUInt32LE(8);
  if (count < 2 || info < 28 || info === 0xffffffff) throw Error('Missing PDB info');
  const skip = first === 0xffffffff ? 0 : Math.ceil(first / size);
  const header = block(dir.readUInt32LE(4 * (1 + count + skip)));
  return Buffer.concat([header.subarray(12, 28), header.subarray(8, 12)]).toString('hex');
}

export function verifyCodeView(exe: Buffer, identity: string) {
  if (
    !/^[a-f0-9]{40}$/.test(identity) ||
    !exe.includes(Buffer.concat([Buffer.from('RSDS'), Buffer.from(identity, 'hex')]))
  )
    throw Error('Windows executable does not match its PDB');
}

export function linuxIdentity(binary: string, debug: string) {
  const read = (flag: string, path: string) =>
    execFileSync('readelf', [flag, path], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, LC_ALL: 'C' }
    });
  const id = (path: string) => /Build ID: ([a-f0-9]+)/.exec(read('-n', path))?.[1];
  const build = id(binary);
  if (!build || build !== id(debug)) throw Error('Linux executable does not match its debug file');
  const lines = (path: string) => /\.debug_line\s/.test(read('-SW', path));
  if (!lines(debug) || lines(binary))
    throw Error('Expected private Linux line tables only in the debug file');
  return build;
}

// Tauri patches the package type in place after we split the Linux line tables.
export function verifyPackage(binary: Buffer, packaged: Buffer, format: 'DEB' | 'RPM') {
  if (binary.equals(packaged)) return;
  const marker = '__TAURI_BUNDLE_TYPE_VAR_';
  const stamped = Buffer.from(marker + format);
  for (const original of ['UNK', 'DEB', 'RPM']) {
    const offset = binary.indexOf(marker + original);
    if (offset < 0 || !packaged.subarray(offset, offset + stamped.length).equals(stamped)) continue;
    if (
      binary.subarray(0, offset).equals(packaged.subarray(0, offset)) &&
      binary.subarray(offset + stamped.length).equals(packaged.subarray(offset + stamped.length))
    )
      return;
  }
  throw Error('Packaged executable differs outside the Tauri format marker');
}

if (import.meta.main) {
  const [exe, id] = process.argv.slice(2);
  if (id === 'DEB' || id === 'RPM') verifyPackage(readFileSync(exe), readFileSync(0), id);
  else verifyCodeView(readFileSync(exe), id);
}
