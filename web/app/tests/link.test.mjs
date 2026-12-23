// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Programs in links: that they come back whole, and that a link that somebody else wrote can do no harm.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync } from 'node:zlib';
import { LONGEST, fromLink, isLink, toLink } from '../src/link.ts';

const program = (changes = {}) => ({ name: 'Mine', text: 'fn main() {}\n', stdin: '', files: {}, ...changes });
const write = (value) => `#share1=${gzipSync(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64').replaceAll('/', '-').replace(/=+$/, '')}z`;
const refused = (link, kind) => assert.rejects(fromLink(link), (error) => error.kind === kind);

test('a program comes back whole', async () => {
  for (const one of [
    program(),
    program({ name: 'سانپ 🐍 2', text: '// ℕ ≤ ⦃x⦄\r\n\t"\\u{0}\u0000\ud800"\n'.repeat(40), stdin: '3\n\n4' }),
    program({ files: { 'specs/Lib.antt': 'a', 'proofs/Invariants.antt': 'b', 'proofs/Lib.antt': 'c' } }),
  ]) assert.deepEqual(await fromLink(await toLink(one)), one);
});

test('only letters that survive being posted', async () => {
  for (let n = 0; n < 60; n++) assert.match(await toLink(program({ text: randomBytes(300).toString('latin1') })), /^#share1=[A-Za-z0-9+-]+z$/);
});

test('what apps do to a link', async () => {
  const link = await toLink(program({ text: randomBytes(900).toString('base64') }));
  assert(link.includes('+'));
  for (const same of [link.replaceAll('+', '%2B'), `${link}.`, `${link})`, `${link}_`, `${link}%20and%20more`]) assert.equal((await fromLink(same)).name, 'Mine');
  for (let end = '#share1='.length; end < link.length; end += 7) await refused(link.slice(0, end), 'damaged');
  await refused(`${link.slice(0, 200)}…${link.slice(-20)}`, 'damaged');
  // Some bits stand for nothing, such as those that fill up the last letter. With only such a one changed, the link
  // still has the very same program. Any other change is refused.
  const whole = await fromLink(link);
  for (let at = 10; at < link.length - 1; at++) {
    const found = await fromLink(link.slice(0, at) + (link[at] === 'A' ? 'B' : 'A') + link.slice(at + 1)).catch((error) => error);
    if (found.kind) assert.equal(found.kind, 'damaged');
    else assert.deepEqual(found, whole);
  }
});

test('links that nobody made with the button', async () => {
  for (const hash of ['', '#', '#top', '#share', '#share=1', '#sharex1=z']) assert(!isLink(hash));
  await refused('#share2=anything', 'newer');
  for (const value of ['', 'null', '7', '{}', '[]', '["a","b","c"]', '["a","b","c",null]', '["a",1,"c",{}]', [{}, 'b', 'c', {}], ['a', 'b', 'c', { 'src/main.rt': 'x' }], ['a', 'b', 'c', { '../../x': 'x' }], ['a', 'b', 'c', { 'proofs/Lib.antt': 5 }], '["a","b","c",{"__proto__":"x"}]']) await refused(write(value), 'damaged');
  assert.equal({}.polluted, undefined);
  // 100 MB of zeros in a link of about 130,000 letters, and 20 MB in one that is short enough to be read.
  await refused(write(JSON.stringify(['a', '0'.repeat(1e8), '', {}])), 'large');
  const bomb = write(JSON.stringify(['a', '0'.repeat(2e7), '', {}]));
  assert(bomb.length < LONGEST);
  const before = process.memoryUsage().arrayBuffers;
  await refused(bomb, 'large');
  assert(process.memoryUsage().arrayBuffers - before < 5e6);
});

test('a name is one plain line', async () => {
  const name = async (text) => (await fromLink(write([text, '', '', {}]))).name;
  assert.equal(await name('a\u202eb\u2066c\n\n d\u0000'), 'a b c  d');
  assert.equal(await name(' \n\u200f '), 'Shared program');
  assert.equal(Array.from(await name('🐍'.repeat(500))).length, 60);
  assert.equal(await name('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
});

test('too long for a link', async () => {
  assert.equal(await toLink(program({ text: randomBytes(24_000).toString('base64') })), null);
  assert.equal(await toLink(program({ stdin: ' '.repeat(2e6) })), null);
  const link = await toLink(program({ text: randomBytes(17_000).toString('base64') }));
  assert(link.length > 20_000 && link.length <= LONGEST);
  assert.equal(await toLink(program(), 40), null);
});
