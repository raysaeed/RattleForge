// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { StringStream } from '@codemirror/language';
import { highlightTree, tagHighlighter } from '@lezer/highlight';
import { guarded as isGuarded } from '../../../tools/browser-run/rattle.mjs';
import { rattle, rattleParser, rattleTags } from '../src/rattle-language.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

function read(source) {
  const state = rattleParser.startState(4);
  const tokens = [];
  source.split('\n').forEach((line, index) => {
    const stream = new StringStream(line, 4, 4);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const kind = rattleParser.token(stream, state)?.replace('rattle-', '') ?? null;
      assert(stream.pos > stream.start, `stuck on line ${index + 1}: ${line}`);
      tokens.push([line.slice(stream.start, stream.pos), kind]);
    }
  });
  return { state, tokens };
}
const kinds = (source) => read(source).tokens.filter(([text]) => text.trim());

test('every .rt file of Rattle ends outside strings, comments and contracts', () => {
  const files = execFileSync('git', ['ls-files', '-z', 'rattle/*.rt'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })
    // Files with mistakes on purpose, such as a string that never ends.
    .split('\0').filter((path) => path && !path.includes('tests/errors/') && !path.includes('/syntax/tests/'));
  assert(files.length > 1000);
  const wrong = [];
  for (const path of files) {
    const { state } = read(readFileSync(repo + path, 'utf8'));
    if (state.comment || state.string || state.contract || state.attribute || state.open.length) wrong.push(path);
  }
  assert.deepEqual(wrong, []);
});

test('a contract is set aside, and the code after it is not', () => {
  const tokens = kinds('fn max(x: u8) -> u8\n    ensures { result ≡ f { a = x } }\n{\n    x\n}');
  const of = (text) => tokens.find(([one]) => one === text)?.[1];
  assert.equal(of('ensures'), 'clause');
  assert.equal(of(' result ≡ f { a = x } '), 'contract');
  assert.equal(of('fn'), 'keyword');
  assert.equal(tokens.at(-2)[0], 'x');
  assert.equal(tokens.at(-2)[1], null);
});

test('clause words are ordinary names elsewhere', () => {
  assert.deepEqual(kinds('let spec = always(total_if);').map(([, kind]) => kind), ['keyword', null, 'operator', 'function', null, null, null, null]);
  assert.equal(kinds('always io { x }')[0][1], 'clause');
});

test('characters, lifetimes, raw strings and nested comments', () => {
  assert.deepEqual(kinds(`'a' 'a b'\\n' '{' '\\u{1F40D}' '🐍'`).map(([, kind]) => kind), ['string', 'lifetime', 'string', 'string', 'string', 'string']);
  assert.deepEqual(kinds('r#"a "quoted" {"# x').map(([, kind]) => kind), ['string', null]);
  assert.deepEqual(kinds('/* a /* b */ c */ x').map(([, kind]) => kind), ['comment', null]);
  assert.deepEqual(kinds('0..10 1.5e3 0xffu8 2.max(3)').map(([text]) => text), ['0', '.', '.', '10', '1.5e3', '0xffu8', '2', '.', 'max', '(', '3', ')']);
});

test('every kind of token reaches the editor with its color', () => {
  const colors = tagHighlighter(Object.entries(rattleTags).map(([name, tag]) => ({ tag, class: name })));
  const source = '#[a]\n/// d\n// c\nfn f<\'l>(x: Vec) -> u8 ensures { x } { p!("\\n", 1 + "s") }';
  const seen = new Set();
  highlightTree(rattle.parser.parse(source), colors, (_from, _to, name) => seen.add(name));
  assert.deepEqual([...seen].sort(), Object.keys(rattleTags).sort());
});

test('indentation follows brackets', () => {
  const { state } = read('fn main() {\n    if a {');
  const indent = (after) => rattleParser.indent(state, after, { unit: 4 });
  assert.equal(indent('x'), 8);
  assert.equal(indent('}'), 4);
});

test('a program without run-time checks is recognized', () => {
  const guarded = ['#![dialect(Rust)]', '// a\n/* b\n */\n#![targets("x86_64-linux")]\n#![dialect( Rust )]\nfn main() {}'];
  const bare = ['', 'fn main() {}', '// #![dialect(Rust)]\nfn main() {}', '/* #![dialect(Rust)] */ fn main() {}', '#![total]\nfn main() {}', 'mod a { #![dialect(Rust)] }'];
  for (const source of guarded) assert.equal(isGuarded(source), true, source);
  for (const source of bare) assert.equal(isGuarded(source), false, source);
});
