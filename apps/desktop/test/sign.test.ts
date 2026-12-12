import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findMachO, machOKind } from '../scripts/sign.ts';

const reader = (buf: Buffer) => (offset: number, length: number) =>
  buf.subarray(offset, offset + length);

/** A 64-bit little-endian Mach-O header of this file type, as arm64 writes it. */
function thin(fileType: number): Buffer {
  const b = Buffer.alloc(32);
  b.writeUInt32BE(0xcffaedfe, 0);
  b.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  b.writeUInt32LE(fileType, 12);
  return b;
}

/** A universal file with one slice, at offset 64. */
function fat(slice: Buffer): Buffer {
  const b = Buffer.alloc(64 + slice.length);
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(1, 4);
  b.writeUInt32BE(0x0100000c, 8);
  b.writeUInt32BE(64, 16);
  b.writeUInt32BE(slice.length, 20);
  slice.copy(b, 64);
  return b;
}

test('machOKind tells programs, libraries and modules apart by their header', () => {
  assert.equal(machOKind(reader(thin(2))), 'executable');
  assert.equal(machOKind(reader(thin(6))), 'library');
  assert.equal(machOKind(reader(thin(8))), 'module');
  assert.equal(machOKind(reader(thin(1))), 'object');
  assert.equal(machOKind(reader(thin(0xa))), 'other');
});

test('machOKind reads a universal file by its first slice', () => {
  assert.equal(machOKind(reader(fat(thin(6)))), 'library');
});

test('machOKind leaves out a Java class file, text and short files', () => {
  const java = Buffer.alloc(32);
  java.writeUInt32BE(0xcafebabe, 0);
  java.writeUInt32BE(0x00000041, 4); // minor 0, major 65
  assert.equal(machOKind(reader(java)), undefined);
  assert.equal(machOKind(reader(Buffer.from('#!/bin/sh\necho not a program here\n'))), undefined);
  assert.equal(machOKind(reader(Buffer.from([0xcf, 0xfa]))), undefined);
});

test('findMachO finds files by content, deepest first, and skips links', () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-sign-test-'));
  try {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'tool'), thin(2));
    writeFileSync(join(dir, 'a', 'b', 'addon.node'), thin(8));
    writeFileSync(join(dir, 'a', 'libnamed-like-text.txt'), thin(6));
    writeFileSync(join(dir, 'a', 'readme.dylib'), 'only words, though the name says library');
    // Windows makes a link only for an administrator or in developer mode.
    if (process.platform !== 'win32') symlinkSync(join(dir, 'tool'), join(dir, 'a', 'tool-link'));
    if (process.platform === 'darwin') copyFileSync(process.execPath, join(dir, 'a', 'node-copy'));

    const found = findMachO(dir).map((f) => [f.path.slice(dir.length + 1), f.kind]);
    const expected: Array<[string, string]> = [
      [join('a', 'b', 'addon.node'), 'module'],
      [join('a', 'libnamed-like-text.txt'), 'library'],
      ...(process.platform === 'darwin'
        ? [[join('a', 'node-copy'), 'executable'] as [string, string]]
        : []),
      ['tool', 'executable']
    ];
    assert.deepEqual(found, expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
