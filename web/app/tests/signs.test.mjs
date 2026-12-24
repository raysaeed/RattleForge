// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Promises with the signs of Rust, and what the page offers instead. Each of these changes was proved in the browser once,
// so a new one has to be too before it goes in here.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { lessons } from '../src/lessons.ts';
import { applyEdits, placeOf, readSigns } from '../src/signs.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
/** What becomes of a clause, or its message where only the reader can change it. */
const fixed = (head, clause, word = 'ensures') => {
  const source = `fn f${head} ${word} { ${clause} } { body }`;
  const [hint] = readSigns(source);
  if (!hint) return null;
  if (!hint.edits) return hint.message;
  const after = applyEdits(source, hint.edits);
  assert.deepEqual(readSigns(after), [], after);
  return after.slice(source.indexOf('{') + 2, after.lastIndexOf(' } { body }'));
};

test('numbers that can go below zero', () => {
  const two = (a, b) => assert.equal(fixed('(a: i32, b: i32) -> i32', a), b);
  two('a <= result && b <= result', 'a ≤ℤ result × b ≤ℤ result');
  two('a ≤ result', 'a ≤ℤ result');
  two('result > 0', 'result >ℤ pos 0');
  two('result == a + b - 1', 'result ≡ a +ℤ b -ℤ pos 1');
  two('result == (a + b) * 2', 'result ≡ (a +ℤ b) *ℤ pos 2');
  two('result >= -5 && (result == a || result == b)', 'result ≥ℤ (pos 0 -ℤ pos 5) × (result ≡ a ⊎ result ≡ b)');
  two('a > 5 ==> result == a', 'a >ℤ pos 5 → result ≡ a');
  two('result==a+1', 'result ≡ a +ℤ pos 1');
  for (const type of ['i8', 'i16', 'i64', 'i128', 'isize']) assert.equal(fixed(`(a: ${type}) -> ${type}`, 'result>=a'), 'result ≥ℤ a');
  assert.equal(fixed('(a: &i32, b: &i32) -> i32', 'a <= result && b <= result'), 'a.now ≤ℤ result × b.now ≤ℤ result');
  assert.equal(fixed('(a: &mut i32)', 'a.new == a.old + 1'), 'a.new ≡ a.old +ℤ pos 1');
});

test('numbers from zero up', () => {
  const two = (a, b, word) => assert.equal(fixed('(a: u32, b: u32) -> u32', a, word), b);
  two('result >= a && result >= b && (result == a || result == b)', 'result ≥ a × result ≥ b × (result ≡ a ⊎ result ≡ b)');
  two('!(a == 0)', '¬ (a ≡ 0)', 'requires');
  two('a != 0', 'a ≢ 0', 'requires');
  two('a<9&&b<9', 'a < 9 × b < 9', 'requires');
  two('result = a ∧ result >= a', 'result ≡ a × result ≥ a');
  two('a ≡ 0 => result ≡ 0', 'a ≡ 0 → result ≡ 0');
});

test('lists, values and references', () => {
  assert.equal(fixed('(a: &Vec<u64>, i: usize) -> u64', 'i<a.len() && a.len()>0', 'requires'), 'i < length a.now × length a.now > 0');
  assert.equal(fixed('(a: Vec<u32>) -> usize', 'result == a.len()'), 'result ≡ length a');
  assert.equal(fixed('(a: &str) -> usize', 'result == a.len() + 0'), 'result ≡ length a.now + 0');
  assert.equal(fixed('(a: u32, on: bool) -> bool', 'result == (a >= 10 && on)'), '(result ≡ true) ↔ (a ≥ 10 × on ≡ true)');
  assert.equal(fixed('(a: bool, b: bool) -> bool', 'a && !b', 'requires'), 'a ≡ true × b ≡ false');
  assert.equal(fixed('(a: bool) -> bool', 'result == !a'), 'result ≡ not a');
  assert.equal(fixed('(a: u32) -> bool', 'result'), 'result ≡ true');
});

test('what only the reader knows gets words and no button', () => {
  assert.match(fixed('<T>(a: T) -> T', 'size a <= size result'), /^Write `≤` for `<=`, or `≤ℤ`/);
  assert.match(fixed('(a: u32) -> u32', '0 ≤ a < 10', 'requires'), /^Compare two things at a time/);
  assert.match(fixed('(a: &mut u32)', 'a < 10'), /^Write `a.old` or `a.new`/);
  // Before the call there is only one value to mean.
  assert.equal(fixed('(a: &mut u32)', 'a < 10', 'requires'), 'a.old < 10');
  assert.match(fixed('(a: i32) -> i32', 'result == a / 2'), /`==` is written `≡`/);
});

test('what is right, or not known, stays', () => {
  for (const [head, clause] of [
    ['(a: bool, b: bool) -> bool', 'result ≡ a && b'], ['(a: bool, b: bool) -> bool', 'result ≡ (a || b)'], ['(a: u32) -> bool', 'result ≡ ltb a 3'],
    ['(a: u32) -> u32', '-- a <= b\n result ≡ a {- a == b -}'], ['(a: u32) -> Option<u32>', 'result ≡ Some a'], ['(a: f64) -> f64', 'result ≤ a'],
    ['(a: i32) -> i32', '∀ (a : ℕ) → a ≤ 5'], ['(a: (u8, u8)) -> u8', 'a.field-0 ≤ 5'], ['(a: &mut Vec<u8>) -> &mut Vec<u8>', 'result ≡ a'], ['(a: char) -> char', 'result ≡ a'],
  ]) assert.equal(fixed(head, clause), null, clause);
  // A program may bring a `==` of its own.
  assert.deepEqual(readSigns('ghost { from RattleLemmas.Tests use ◌==◌ };\nfn f(a: u32) -> bool ensures { result ≡ (a == 0) } {}'), []);
  assert.deepEqual(readSigns('fn f(a: u32) -> bool ensures { result ≡ (a == 0) } {}', { 'specs/Lib.antt': 'pub ◌==◌ : A' }), []);
  // Code isn't a promise.
  assert.deepEqual(readSigns('fn main() { let ok = 1 <= 2 && 3 == 3; }'), []);
});

test('no promise in Rattle’s own code gets a hint, nor does one in the examples and lessons', () => {
  const files = execFileSync('git', ['ls-files', '*.rt'], { cwd: repo, encoding: 'utf8', maxBuffer: 1e9 }).trim().split('\n');
  assert(files.length > 5000);
  for (const file of files) {
    const source = readFileSync(repo + file, 'utf8');
    for (const hint of readSigns(source)) assert.fail(`${file}:${placeOf(source, hint).line}: ${hint.message}`);
  }
  for (const { start } of lessons) assert.deepEqual(readSigns(start), []);
});

test('a half-typed promise, and any other text, breaks nothing', () => {
  const whole = 'fn f(a: i32, b: &[u8]) -> i32\n    requires { a<b.len() && !(a == -5) }\n    ensures { (a <= result) || result == b.len() ==> 𝒳 }\n{ a }\n';
  for (let end = 0; end <= whole.length; end++) {
    for (const source of [whole.slice(0, end), whole.slice(0, end) + ' }\n{ a }', whole.slice(end)]) {
      for (const { edits, from, to } of readSigns(source)) {
        assert(from < to && to <= source.length);
        if (edits) applyEdits(source, edits);
      }
    }
  }
  assert.deepEqual(placeOf('a\n𝒳 b', { from: 5, to: 6 }), { line: 2, column: 3, length: 1 });
});
