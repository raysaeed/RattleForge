// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What the page reads out of a program and out of the prover's words. Both decide what it says after a proof.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisesNothing, readContracts } from '../src/contracts.ts';
import { readRefusal, startInvariants } from '../src/refusal.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const names = (source) => readContracts(source).functions.map(({ name }) => name);

test('a contract with all that a function can say', () => {
  const [half] = readContracts('/// ensures { no }\n#[total]\npub fn half<\'a, T: Fn(u8) -> [u8; 2]>(n: &\'a u32) -> u32\n    requires { n.now < 10 } requires small { "}" ≡ "}" }\n    ensures { {- } -} result * 2 ≤ n.now -- }\n    }\n{ let c = \'{\'; "ensures { x }"; n / 2 }').functions;
  const { name, line, needs, keeps, ends, neverPanics } = half;
  assert.deepEqual({ name, line, needs, keeps: keeps.length, ends, neverPanics }, { name: 'half', line: 3, needs: ['n.now < 10', '"}" ≡ "}"'], keeps: 1, ends: true, neverPanics: true });
});

test('marks', () => {
  const read = (source) => readContracts(source).functions.map(({ name, ends, neverPanics }) => [name, ends, neverPanics]);
  assert.deepEqual(read('#![total]\nfn a() {}\n#[partial] fn b() {}\n#[partial] #[never_panics] fn c() {}\nfn d() panics_only_if { x } {}'), [['a', true, true], ['c', false, true]]);
  assert.deepEqual(read('#![total(derives)]\nfn a() {}'), []);
  assert.deepEqual(read('#[inline]\nfn a() {}\n#[total]\nstruct S;\nfn b() {}'), []);
});

test('where the text of a function is', () => {
  const texts = (source) => readContracts(source).functions.map(({ name, from, body, to, within }) => [name, source.slice(from, body), source.slice(body, to), within]);
  assert.deepEqual(texts('#![total]\n/// Doc\n#[inline]\n// why\npub(crate) const fn a() ensures { x } { if b { "}" } else { \'{\' } }\nfn c() {}'), [
    ['a', '#[inline]\n// why\npub(crate) const fn a() ensures { x } ', '{ if b { "}" } else { \'{\' } }', ''], ['c', 'fn c() ', '{}', '']]);
  assert.deepEqual(texts('struct S;\nimpl<T: Fn() -> [u8; 2]>\n  Tr for S<T> { const N: u8 = { 1 }; fn a(&self) ensures { x } { m!{ } } }\nfn b() ensures { y } { fn d() ensures { z } {} prove! { {- } -} w } }\ntrait Q { fn e() ensures { v }; fn f() ensures { u } {} }'), [
    ['a', 'fn a(&self) ensures { x } ', '{ m!{ } }', 'impl<T: Fn() -> [u8; 2]> Tr for S<T>'],
    ['b', 'fn b() ensures { y } ', '{ fn d() ensures { z } {} prove! { {- } -} w } }', ''],
    ['d', 'fn d() ensures { z } ', '{}', ''],
    ['e', '', '', 'trait Q'], ['f', 'fn f() ensures { u } ', '{}', 'trait Q']]);
  assert.deepEqual(texts('type A = impl B;\nfn a() ensures { x } {}')[0][3], '');
});

test('what may not be in the program is left out', () => {
  assert.deepEqual(names('#[cfg(test)]\nmod t { fn a() ensures { b } {} }\n#[cfg(windows)] fn c() ensures { d } { fn e() ensures { f } {} }\n#[test] fn g() ensures { h } {}\nfn kept() ensures { i } {}'), ['kept']);
  const macros = readContracts('macro_rules! m { () => { fn a() ensures { b } {} } }\nm! { fn c() ensures { d } {} }\nfn main() {}');
  assert(promisesNothing(macros));
  assert(macros.hidden);
  assert(promisesNothing(readContracts('// fn a() ensures { b } {}\n/* /* */ fn c() ensures { d } {} */\nfn main() { let s = r#"fn e() ensures { f } {}"#; }')));
});

test('invariants, facts and code from outside', () => {
  const found = readContracts('struct Even { n: u8, ghost even: { n % 2 ≡ 0 }, constructor: u8 }\nfn main() { prove! { 1 ≡ 1 }; }');
  assert.deepEqual(found.invariants, [{ type: 'Even', line: 1, text: 'n % 2 ≡ 0' }]);
  assert.deepEqual(found.facts, [{ line: 2, text: '1 ≡ 1' }]);
  for (const source of ['extern "C" { fn a(); }', 'unsafe extern "C" { safe fn a() ensures { b }; }', 'mod m { extern "Rust" { fn a(); } }', '#[cfg(unix)] extern "C" {}', 'm! { extern "C" {} }', '#[no_mangle] pub extern "C" fn a() {}']) {
    assert(readContracts(source).outside, source);
  }
  assert(!readContracts('// extern "C"\nfn main() { println!("extern"); }').outside);
});

test('every contract of Rattle’s own test programs, but for macros and closures', () => {
  const files = execFileSync('git', ['ls-files', 'rattle/tests/programs/**/*.rt', 'rattle/examples/**/*.rt'], { cwd: repo, encoding: 'utf8' }).trim().split('\n');
  let count = 0;
  for (const file of files) {
    const source = readFileSync(repo + file, 'utf8');
    const { functions, hidden } = readContracts(source);
    // Each has its whole text: it starts where a line's code does, and ends with the brace that upstream's style puts below its first letter.
    for (const { name, from, body, to } of functions) {
      if (body === to) continue;
      const lines = source.slice(from, to).split('\n');
      const indent = /[^\n]*$/.exec(source.slice(0, from))[0];
      assert.match(indent, /^ *$/, `${file}: ${name}`);
      assert(source[body] === '{' && (source.slice(body, to).includes('\n') ? lines.at(-1) === `${indent}}` : source[to - 1] === '}'), `${file}: ${name}`);
    }
    const listed = functions.reduce((sum, { keeps }) => sum + keeps.length, 0);
    // Upstream's style puts each clause of a function on a line of its own, indented by four or eight.
    const there = source.match(/^(?: {4}| {8})ensures\b.*\{/gm)?.length ?? 0;
    assert(listed <= there, `${file}: ${listed} of ${there}`);
    if (!hidden && !/\|[^|\n]*\|\s*(?:->[^\n]*)?\n\s*(?:requires|ensures)|async (?:move )?(?:requires|ensures)|\basync\b|\|$/m.test(source)) assert.equal(listed, there, file);
    count += listed;
  }
  assert(count > 300, `only ${count}`);
});

const OPEN = `error: \`main\` has goals that its tactic doesn't prove
  --> src/program/src/main.rt:22:1
   |
22 | fn main() {
   | ^
    given loop-people : main-loop-people → Type κ
      -- each loop's invariant is ⊤ until Invariants.antt gives these
      target : Target
    goal split_bill-share-requires, line 25 : ⟦0 < people⟧ where people = in-Some.field-0
    goal println!half-requires, line 27 : ⟦10 ≤ n⟧ where n = 7
    goal overflow_add-result, line 28 : (args.a + args.b) < (2 ^ 32)
      -- The hypotheses hold, and the goal fails, at \`known.args.a\`
      -- = \`4294967295\`, \`known.args.b\` = \`1\`
    give those in proofs/Invariants.antt, like this:
      from RattleGenerated.Prelude use ThisTarget
      mod invariants ⦃this_target : ThisTarget⦄ where
      from Rattle.program.crate.given use main-given
      abbrev pub main {𝓁} : main-given {𝓁, _}
      main = record { loop-people = ..; }
    if a goal is false, fix the code, its contract or an invariant

found 1 error
`;
test('open goals, in words with their lines', () => {
  const { kind, reasons, invariants } = readRefusal(OPEN);
  assert.equal(kind, 'open');
  assert.deepEqual(reasons.map(({ line, title, detail }) => [line, title, detail]), [
    [25, 'This call of `split_bill` isn’t shown to give what `split_bill` needs', '0 < people'],
    [27, 'This call of `half` isn’t shown to give what `half` needs', '10 ≤ n'],
    [28, 'This addition could overflow', '(a + b) < (2 ^ 32)'],
  ]);
  assert.deepEqual(reasons.map(({ plain }) => plain), [undefined, undefined, '`a + b` must not go over 4,294,967,295.']);
  assert.equal(reasons[1].here, 'n = 7');
  assert.equal(reasons[2].example, 'a = 4294967295, b = 1');
  assert.match(startInvariants(invariants), /^from RattleGenerated[^]*main = record \{ loop-people = λ now\. ⊤; \}\n/);
});

test('when it crashes, in plain words only where they say the same', () => {
  const plain = (goal, name = 'add-allowed', fn = 'f') => readRefusal(`error: \`${fn}\` has goals that its tactic doesn't prove\n --> src/program/src/main.rt:4:1\n    goal ${name}, line 6 : ${goal}\n`).reasons[0].plain;
  const panics = (condition) => plain(`(${condition}) → (f-panics_only_if this-call args.a args.b)`);
  for (const [condition, words] of [
    // (the prover's own words for programs of ours, in this order: u32, u64, three u8, i32, a negation, usize)
    ['(2 ^ 32) ≤ (args.low + args.high)', '`low + high` goes over 4,294,967,295'],
    ['(2 ^ 64) ≤ (args.a + args.b)', '`a + b` goes over 18,446,744,073,709,551,615'],
    ['(2 ^ 8) ≤ ((args.a + args.b) + args.c)', '`(a + b) + c` goes over 255'],
    ['Not (FitsBits 32 (args.a -ℤ args.b))', '`a - b` goes over 2,147,483,647, or below −2,147,483,648'],
    ['Not (FitsBits 32 ((pos 0) -ℤ args.a))', '`0 - a` goes over 2,147,483,647, or below −2,147,483,648'],
    ['(address_space target) ≤ (args.a + 1)', '`a + 1` goes over the largest `usize`'],
    ['args.a < args.b', '`a` is less than `b`'],
    ['args.b ≡ 0', '`b` is 0'],
    ['32 ≤ args.b', '`b` is 32 or more'],
    ['(2 ^ 32) ≤ ((args.a + 1) * (args.b + 1))', '`(a + 1) * (b + 1)` goes over 4,294,967,295'],
    // Anything else stays as the prover has it.
    ['(2 ^ 32) ≤ (length args.a.now)', '`(2 ^ 32) ≤ (length a.now)`'],
    ['(2 ^ 32) ≤ (in-Some.field-0 + 1)', '`(2 ^ 32) ≤ (in-Some.field-0 + 1)`'],
    ['(args.a < args.b) ⊎ (args.b ≡ 0)', '`(a < b) ⊎ (b ≡ 0)`'],
    ['Not (args.a ≡ 0)', '`Not (a ≡ 0)`'],
    ['InRange (int_sort i32) args.a', '`InRange (int_sort i32) a`'],
  ]) assert.equal(panics(condition), `It crashes when ${words}.`);
  assert.equal(plain('(⟦len ≤ index⟧ where index = args.i, len = length args.a.now) → (f-panics_only_if this-call args.a args.i)', 'check_bound-allowed'), 'It crashes when the index isn’t less than the length.');
  assert.equal(plain('args.b ≤ args.a', 'overflow_sub-result'), '`b` must not be more than `a`.');
  assert.equal(plain('⟦result ≤ n⟧ where n = args.n', 'returns'), undefined);
});

test('mistakes, limits, and words that nobody foresaw', () => {
  const typo = 'error: `resut` is not in scope; did you mean `result`?\n --> src/program/src/main.rt:3:15\n  |\n3 |     ensures { resut * 2 ≤ n }\n  |               ^^^^^\n\n';
  const twice = readRefusal(`${typo}${typo}found 2 errors\n`);
  assert.equal(twice.kind, 'mistake');
  assert.deepEqual(twice.reasons, [{ file: 'src/main.rt', line: 3, column: 15, length: 5, title: '`resut` is not in scope; did you mean `result`?', detail: undefined }]);
  assert.equal(readRefusal(`${typo}${OPEN}`).kind, 'mistake');
  assert.equal(readRefusal('error: this rests on the axiom `a`\n --> src/program/proofs/Lib.antt:1:1\n').reasons[0].file, 'proofs/Lib.antt');
  assert.equal(readRefusal('error: no proof can be generated yet for an upcast\n --> src/program/src/main.rt:3:1\n').kind, 'limit');
  // What a newcomer from Rust meets most has plain words, once a line, and the prover's own below them.
  const say = (...messages) => readRefusal(messages.map((it, at) => `error: ${it}\n --> src/program/src/main.rt:4:${at + 1}\n\n`).join('')).reasons.map(({ title, detail }) => [title.slice(0, 32), detail]);
  const below = 'expected type ℕ, but this has type ℤ';
  assert.deepEqual(say(below, `computed as far as they go, the two types are ℕ (expected) and ℤ (found): ${below}`), [['Numbers that can go below zero, ', below]]);
  assert.equal(say('expected type ℕ, but this has type RattleIeee.Float.Float')[0][0], 'expected type ℕ, but this has ty');
  const other = readRefusal('something else');
  assert.deepEqual([other.kind, other.reasons.length, other.reasons[0].detail], ['mistake', 1, 'something else']);
});
