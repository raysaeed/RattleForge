// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Programs in files: that they come back whole, and that a file that somebody else wrote can do no harm.

import assert from 'node:assert/strict';
import test from 'node:test';
import { LARGEST_FILE, fileName, fromFile, toFile } from '../src/file.ts';

const program = (changes = {}) => ({ name: 'Mine', text: 'fn main() {}\n', stdin: '', files: {}, ...changes });
const read = (content, name = 'a.rattleforge.json') => fromFile(new File([content], name));
const refused = (content, kind, name) => assert.rejects(read(content, name), (error) => error.kind === kind);
const made = (changes) => JSON.stringify({ rattleforge: 1, name: 'a', program: 'b', input: 'c', files: {}, ...changes });

test('a program comes back whole', async () => {
  for (const one of [
    program(),
    program({ name: 'سانپ 🐍 2', text: '// ℕ ≤ ⦃x⦄\r\n\t"\\u{0}\u0000\ud800"\n'.repeat(40), stdin: '3\n\n4' }),
    program({ files: { 'specs/Lib.antt': 'a', 'proofs/Invariants.antt': 'b', 'proofs/Lib.antt': 'c' } }),
    program({ text: 'let x = 1;\n'.repeat(100_000) }),
  ]) assert.deepEqual(await read(toFile(one)), one);
  // (an app may put a mark at its start, or give it another name)
  assert.deepEqual(await read(`\ufeff${toFile(program())}`, 'Mine.txt'), program());
});

test('a file that lost a part is refused, wherever it ends', async () => {
  const whole = toFile(program({ stdin: '7', files: { 'proofs/Lib.antt': 'c' } })).trimEnd();
  for (let end = 0; end < whole.length; end++) await refused(whole.slice(0, end), 'damaged');
});

test('files that nobody made with the button', async () => {
  for (const [content, kind] of [['{}', 'other'], ['null', 'other'], ['7', 'other'], ['[]', 'other'], ['{"name":"a"}', 'other'], [made({ rattleforge: '1' }), 'other'], [made({ rattleforge: 2 }), 'newer'], [made({ rattleforge: 0 }), 'damaged']]) await refused(content, kind);
  for (const changes of [{ name: 5 }, { program: undefined }, { input: null }, { files: null }, { files: { 'src/main.rt': 'x' } }, { files: { '../../x': 'x' } }, { files: { 'proofs/Lib.antt': 5 } }]) await refused(made(changes), 'damaged');
  await refused(made().replace('"files":{}', '"files":{"__proto__":"x"}'), 'damaged');
  await refused(Uint8Array.of(0xff, 0xd8, 0xff), 'other', 'photo.jpg');
  await refused('milk', 'other', 'notes.txt');
  await refused(new Uint8Array(LARGEST_FILE + 1), 'large');
  assert.equal((await read(made({ name: 'a\u202eb\n\n<b>' }))).name, 'a b <b>');
});

test('a plain Rattle file', async () => {
  assert.deepEqual(await read('fn main() {}\r\n', 'Maze two.RT'), program({ name: 'Maze two' }));
  await refused(Uint8Array.of(0xff, 0xd8, 0xff), 'other', 'a.rt');
});

test('names of files', () => {
  for (const [name, wanted] of [['Split the bill', 'Split the bill'], ['a/b\\c:d*e?"<f>|g', 'a b c d e f g'], ['..\\..', 'program'], [' . ', 'program'], ['سانپ 🐍', 'سانپ 🐍'], ['a\u202egnp.exe', 'a gnp.exe']]) assert.equal(fileName(name), `${wanted}.rattleforge.json`);
});
