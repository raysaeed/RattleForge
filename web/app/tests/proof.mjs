// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Proves programs in the built page, in a real Chrome or Chromium, and tries to get "proved" where it isn't true.
//
//   CHROME=path/to/chrome node tests/proof.mjs [SCREENSHOT_DIR]
//
// PART=right, wrong, trouble, library, always or broken runs one part, so that some can run side by side. Each takes 2 to
// 3 GB. The first three are about a program's own code, and the others about the library code that it uses.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { memoryOf, open, serve, write } from './browser.mjs';

const executablePath = process.env.CHROME;
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const requests = [];
const { server, home } = await serve((path) => requests.push(path));
const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
let passed = 0;
let failed = 0;
const problems = [];

/** Runs `job` with a fresh profile on disk, as a private one would keep the prover's files in memory. */
async function part(name, job) {
  if (process.env.PART && process.env.PART !== name) return;
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  // (sw.js would answer in place of the worker that `broken` puts in)
  const context = await chromium.launchPersistentContext(profile, { serviceWorkers: name === 'broken' ? 'block' : 'allow', executablePath, args, viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await open(page, 'Split the bill');
  await job(page, context);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
async function check(name, job) {
  const began = Date.now();
  let peak = 0;
  const watch = setInterval(() => { peak = Math.max(peak, memoryOf(executablePath)); }, 400);
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''} [${((Date.now() - began) / 1000).toFixed(1)} s${process.env.PART ? '' : `, at most ${(peak / 1e9).toFixed(1)} GB`}]`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  } finally { clearInterval(watch); }
}
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const proof = (page) => page.evaluate(() => document.body.dataset.proof);
const said = (page) => page.locator('#proof-status').textContent();
const pane = (page) => page.locator('#pane-proof').innerText();
const working = (page) => page.waitForFunction(() => document.body.dataset.proof === 'work', null, { timeout: 90000 });
/** The button is gold until the code is proved, then green with two checks, the second one faint until the library is checked. */
async function looks(page, own, library) {
  const [label, checks, second, green] = await page.evaluate(() => {
    const it = document.getElementById('prove'), [, last] = it.querySelectorAll('.checks path');
    return [it.getAttribute('aria-label'), it.querySelector('.checks').checkVisibility(), Number(getComputedStyle(last).opacity), !getComputedStyle(it).backgroundImage.includes('255, 223, 74')];
  });
  const proved = own === 'proved';
  assert.deepEqual([green, checks, second === 1], [proved, proved, library === 'passed'], `${own}, ${library}`);
  assert.equal(label, `Prove. ${proved ? `Your code is proved, and the library code ${library === 'passed' ? 'is checked' : library === 'refused' ? 'didn’t pass' : `isn’t checked${await page.locator('#check-library').isHidden() && await page.locator('#whole-retry').isHidden() ? '' : '. Press again to check it'}`}`
    : library === 'passed' ? 'Checked, but this code promises nothing' : own === 'stale' ? 'Your code changed since the last proof' : 'Your code isn’t proved yet'}`);
}
async function prove(page) {
  await page.click('#prove');
  await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof), null, { timeout: 150000 });
  const now = await proof(page);
  if (await page.locator('#prove').isVisible()) await looks(page, now, await whole(page));
  // (it stays with what is saved where the download broke off)
  assert.equal(await page.locator('#proof-progress').isVisible(), await page.locator('#proof-retry').isVisible());
  return now;
}
async function writeFile(page, name, text) {
  if (!await page.locator('#files .tab').filter({ hasText: new RegExp(`^${name}$`) }).count()) {
    await page.click('#add-file');
    await page.locator('#file-kinds button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click();
  } else await page.locator('#files .tab').filter({ hasText: new RegExp(`^${name}$`) }).click();
  await write(page, text);
}
/** A change that means nothing, after which Prove has something to do again. */
async function touch(page) {
  await page.click('.cm-content');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' ');
}
const again = (page) => page.locator('#proof-again').textContent();
/** Presses something that would prove, and nothing may start. Gives what the page says to it. */
async function pressIdle(page, press) {
  const before = requests.length;
  await page.evaluate(() => {
    window.began = 0;
    window.watch = new MutationObserver(() => { if (['load', 'work'].includes(document.body.dataset.proof) || ['load', 'work'].includes(document.body.dataset.whole)) window.began++; });
    window.watch.observe(document.body, { attributes: true });
  });
  await press();
  await page.waitForFunction(() => document.getElementById('proof-again').textContent);
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => { window.watch.disconnect(); return window.began; }), 0, 'nothing started');
  assert.equal(await page.locator('#cancel-proof').isVisible(), false);
  assert.equal(await page.locator('#pane-proof').isVisible(), true, 'the Proof tab is open');
  assert.deepEqual(requests.slice(before), []);
  return again(page);
}
const ALREADY = 'Already proved. Nothing changed, so there’s no need to run it again.';
/** Prove on a proved program, where the library's proofs aren't here yet: a question, and nothing starts before its answer. */
async function pressAsks(page, press) {
  const before = requests.length;
  await press();
  await page.locator('#ask-library').waitFor();
  assert.equal(await page.locator('#ask-library h3').innerText(), 'Check the library too?');
  assert.equal(await page.locator('#ask-library p').innerText(), 'The second tick is for the library code that your program uses. That downloads 149 MB, only this once, and takes 1.8 GB of space.');
  await page.waitForTimeout(400);
  assert.deepEqual([await proof(page), await whole(page), await page.locator('#cancel-proof').isVisible(), requests.length], ['proved', 'none', false, before], 'nothing started');
}
const NOT_YET = 'Your code is proved, and the library code isn’t checked. Press again to check it';
const fresh = async (page) => { await page.click('#programs-button'); await page.click('#new-program'); };
const HALF = (body, contract = 'ensures { result * 2 ≤ n }') => `#![dialect(Rust)]\n\nfn half(n: u32) -> u32\n    ${contract}\n{\n    ${body}\n}\n\nfn main() {\n    println!("{}", half(7));\n}\n`;

/** How the check of the library code ended, by whichever button it's done. */
const whole = (page) => page.evaluate(() => document.body.dataset.whole);
const seal = async (page) => (await page.locator('#prove').getAttribute('aria-label')).replace('Prove. ', '');
const wholePane = (page) => page.locator('#whole').innerText();
async function checkLibrary(page, button = '#check-library') {
  if (button) await page.click(button);
  await page.waitForFunction(() => !document.getElementById('prove').hidden, null, { timeout: 240000 });
  const now = await whole(page), own = await proof(page);
  await looks(page, own, now);
  assert.equal(await page.locator('#whole-progress').isVisible(), await page.locator('#whole-retry').isVisible());
  return now;
}
/** Both parts, one after the other. */
async function proveBoth(page) {
  assert.equal(await prove(page), 'proved', await pane(page));
  return checkLibrary(page);
}
const offered = async (page) => await page.locator('#check-library').isVisible() && await page.locator('#check-library').isEnabled();
/** The library's own button: gold, or green and done. */
async function libraryButton(page, done) {
  const now = await page.locator('#check-library').evaluate((it) => { const { backgroundImage } = getComputedStyle(it); return [it.innerText.trim(), it.disabled, it.checkVisibility(), backgroundImage.includes('255, 223, 74')]; });
  assert.deepEqual(now, done ? ['Library checked', true, true, false] : ['Check the library code too', false, true, true]);
}
const always = async (page, on) => {
  await page.click('#more-button');
  await page.setChecked('#always-library', on);
  await page.keyboard.press('Escape');
};
/** What the menu says of removing the prover: whether it has the button, and what stands under it. */
async function removal(page) {
  await page.click('#more-button');
  await page.waitForTimeout(300);
  const now = await page.evaluate(() => [document.getElementById('remove-prover').checkVisibility(), document.getElementById('removed').textContent]);
  await page.keyboard.press('Escape');
  return now;
}
const tooWide = (page) => page.evaluate(() => [...document.querySelectorAll('header *, #top *, .card-head *, #pane-proof *, footer *')]
  .filter((one) => one.checkVisibility() && one.getBoundingClientRect().right > innerWidth + 1).map((one) => one.id || one.className || one.tagName));

await part('right', async (page) => {
  await check('the prover’s large files aren’t loaded before the first proof', async () => {
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.deepEqual(requests.filter((path) => path.endsWith('.zst')), []);
    assert.equal(await seal(page), 'Your code isn’t proved yet');
    assert.deepEqual(await removal(page), [false, ''], 'nothing to remove yet');
  });
  await check('an example is proved', async () => {
    assert.equal(await prove(page), 'proved', await pane(page));
    assert.match(await pane(page), /^Your code is proved\s+It keeps each of these promises for every input[^]*result \* people ≤ cents[^]*This trusts that Rattle’s library code does what it says/);
    assert.doesNotMatch(await pane(page), /may still run forever/, 'that is behind Learn more');
    assert.equal(await whole(page), 'none');
    const only = files('library');
    assert(!requests.some((path) => only.has(path.split('/').at(-1))), 'the library’s proofs weren’t downloaded');
    await page.waitForFunction(() => /^Downloads 149 MB the first time and takes 1\.8 GB of space\.$/.test(document.getElementById('library-note').textContent));
    await libraryButton(page, false);
    await shot(page, 'proved');
    await page.click('#proof-more summary');
    const text = await pane(page);
    assert.match(text, /may still run forever[^]*takes what that promises as true[^]*64-bit PC with Linux[^]*no proof covers that tool/);
    await shot(page, 'proved-learn-more');
    await page.click('#proof-more summary');
    return text.match(/Your code took \d+ seconds/)[0];
  });
  await check('pressed again with nothing changed, it asks before it downloads the library’s proofs: by button, by key and on a phone', async () => {
    await pressAsks(page, () => page.click('#prove'));
    await shot(page, 'ask-library');
    await page.click('#ask-library .ghost');
    assert.equal(await page.locator('#ask-library').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'prove');
    assert.deepEqual([await proof(page), await whole(page), await seal(page), await offered(page)], ['proved', 'none', NOT_YET, true], 'the first proof stays');
    assert.match(await pane(page), /result \* people ≤ cents[^]*For the second tick, press Prove again\./);
    // From another tab of the results, it opens the Proof tab too.
    await page.click('#tab-output');
    await page.click('.cm-content');
    await pressAsks(page, () => page.keyboard.press('Alt+Enter'));
    assert.equal(await page.locator('#pane-proof').isVisible(), true);
    await page.keyboard.press('Escape');
    const usual = page.viewportSize();
    for (const [width, height] of [[390, 844], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await pressAsks(page, () => page.click('#prove'));
      const box = await page.locator('#ask-library').boundingBox();
      assert(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, JSON.stringify(box));
      await shot(page, `ask-library-${width}`);
      await page.click('#ask-library .ghost');
    }
    await page.setViewportSize(usual);
  });
  await check('any change makes it run for real again, and a change that was undone doesn’t', async () => {
    await touch(page);
    assert.equal(await proof(page), 'stale');
    assert.equal(await again(page), '');
    await page.keyboard.press('Control+z');
    assert.equal(await proof(page), 'proved');
    await pressAsks(page, () => page.click('#prove'));
    await page.keyboard.press('Escape');
    // A proof file counts as much as the program.
    await page.locator('#files .tab', { hasText: 'Invariants' }).click();
    await touch(page);
    await page.click('#prove');
    await working(page);
    assert.equal(await said(page), 'Proving your code');
    assert.equal(await page.locator('#cancel-proof').getAttribute('aria-label'), 'Cancel. Proving your code');
    // One that was canceled runs again, with the same text.
    await page.click('#cancel-proof');
    await page.waitForFunction(() => document.body.dataset.proof === 'stopped');
    await page.keyboard.press('Control+z');
    await page.locator('#files .tab', { hasText: 'Program' }).click();
    assert.equal(await prove(page), 'proved');
    assert.equal(await again(page), '');
  });
  await check('a proved page fits a phone', async () => {
    const usual = page.viewportSize();
    for (const width of [430, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert.deepEqual(await tooWide(page), [], `${width} wide`);
      if (width === 390) {
        await page.locator('#library').scrollIntoViewIfNeeded();
        await shot(page, 'phone-proved');
      }
    }
    await page.setViewportSize(usual);
  });
  await check('an edit takes it back, and an undo gives it again', async () => {
    await page.locator('.cm-line', { hasText: 'cents / people' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    assert.equal(await proof(page), 'stale');
    await looks(page, 'stale', 'none');
    assert.equal(await seal(page), 'Your code changed since the last proof');
    assert.equal(await offered(page), false, 'the library goes with a proof of this text only');
    assert.equal(await page.locator('#proof-more').isVisible(), false);
    await shot(page, 'edited');
    for (let n = 0; n < 8 && await proof(page) === 'stale'; n++) await page.keyboard.press('Control+z');
    assert.equal(await proof(page), 'proved');
    await looks(page, 'proved', 'none');
    assert.match(await page.locator('#proof-detail').textContent(), /for every input/);
    assert.equal(await offered(page), true);
  });
  await check('an edit in a proof file takes it back too', async () => {
    await page.locator('#files .tab', { hasText: 'Invariants' }).click();
    await page.click('.cm-content');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('-- x');
    assert.equal(await proof(page), 'stale');
    await page.locator('#files .tab', { hasText: 'Program' }).click();
    assert.equal(await proof(page), 'stale');
  });
  await check('a file that is removed takes it back, and its undo gives it again', async () => {
    await page.locator('.cm-content').click();
    await page.locator('#files .tab', { hasText: 'Invariants' }).click();
    for (let n = 0; n < 8 && await proof(page) === 'stale'; n++) await page.keyboard.press('Control+z');
    assert.equal(await proof(page), 'proved');
    await page.getByRole('button', { name: 'Remove Invariants' }).click();
    await page.click('#remove-go');
    assert.equal(await proof(page), 'stale');
    assert.equal(await offered(page), false);
    await page.locator('#toast button').click();
    assert.equal(await proof(page), 'proved');
    await page.locator('#files .tab', { hasText: 'Program' }).click();
  });
  await check('a second proof needs no download, and programs run while it works', async () => {
    await touch(page);
    const before = requests.length;
    await page.click('#prove');
    await working(page);
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.match(await page.locator('#output').textContent(), /2 people pay 42\.25 each/);
    assert.equal(await proof(page), 'work');
    // How long it takes can't be known, so the bar says only that it's at work.
    assert.deepEqual(await page.evaluate(() => { const bar = document.querySelector('#proof-progress .bar'); return [bar.checkVisibility() || document.getElementById('pane-proof').hidden, bar.parentElement.hidden, bar.getAttribute('aria-valuenow'), bar.nextElementSibling.textContent]; }), [true, false, null, '']);
    const began = Date.now();
    await page.waitForFunction(() => document.body.dataset.proof === 'proved', null, { timeout: 90000 });
    assert.deepEqual(requests.slice(before).filter((path) => path.includes('prover-wasm/dist')), []);
    return `proved ${Date.now() - began} ms after the run`;
  });
  await check('a second press with too little room for the library’s proofs says so, and keeps the first proof', async () => {
    const before = requests.length;
    await page.evaluate(() => { window.usual = navigator.storage.estimate; navigator.storage.estimate = async () => ({ quota: 2e9, usage: 1.3e9 }); });
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.whole === 'failed');
    assert.equal(await page.locator('#ask-library').isVisible(), false);
    assert.match(await wholePane(page), /There may not be enough disk space\s+The library check needs 1\.8 GB more of disk space[^]*Press the button again to try anyway\. Your code is still proved\./);
    await looks(page, 'proved', 'failed');
    // Then it's the reader's choice, and the download is still asked for.
    await page.click('#prove');
    await page.locator('#ask-library').waitFor();
    await page.click('#ask-library .ghost');
    assert.deepEqual([await proof(page), requests.length], ['proved', before]);
    await page.evaluate(() => { navigator.storage.estimate = window.usual; });
  });
  await check('running is as fast after a proof', async () => {
    const times = [];
    for (let n = 0; n < 7; n++) {
      times.push(await page.evaluate(() => new Promise((resolve) => {
        const began = performance.now();
        document.getElementById('run').click();
        const watch = new MutationObserver(() => { if (document.body.dataset.state === 'finished') { watch.disconnect(); resolve(performance.now() - began); } });
        watch.observe(document.body, { attributes: true });
      })));
    }
    times.sort((a, b) => a - b);
    return `middle of seven ${Math.round(times[3])} ms`;
  });
  await check('after a reload, no download either', async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const before = requests.length;
    await open(page, 'First line');
    assert.equal(await prove(page), 'proved', await pane(page));
    assert.deepEqual(requests.slice(before).filter((path) => path.endsWith('.zst')), []);
    await shot(page, 'proved-first-line');
  });
  await check('the example with macros', async () => {
    await open(page, 'Contracts and macros');
    assert.equal(await prove(page), 'proved', await pane(page));
    await page.click('#proof-more summary');
    assert.match(await pane(page), /ends, and never panics/);
    assert.doesNotMatch(await pane(page), /may still run forever/);
  });
  await check('an atomic in a static', async () => {
    await fresh(page);
    await write(page, `#![dialect(Rust)]\nuse std::sync::atomic::{AtomicUsize, Ordering};\n\nstatic CALLS: AtomicUsize = AtomicUsize::new(0);\n\nfn half(n: u32) -> u32\n    ensures { result * 2 ≤ n }\n{\n    CALLS.fetch_add(1, Ordering::SeqCst);\n    n / 2\n}\n\nfn main() {\n    println!("{} {}", half(3), CALLS.load(Ordering::SeqCst));\n}\n`);
    assert.equal(await prove(page), 'proved', await pane(page));
  });
});

await part('wrong', async (page) => {
  await check('a program with no contracts', async () => {
    await open(page, 'Maze');
    assert.equal(await prove(page), 'nothing');
    assert.equal(await said(page), 'No promises to prove');
    assert.deepEqual(requests.filter((path) => path.endsWith('.zst')), []);
    await shot(page, 'no-contracts');
  });
  await check('contracts that only look like some', async () => {
    await fresh(page);
    await write(page, '#![dialect(Rust)]\n\n// fn half(n: u32) -> u32 ensures { result * 2 ≤ n } { n }\n/* fn a() ensures { b } {} /* */ fn c() ensures { d } {} */\nmacro_rules! never { () => { fn half(n: u32) -> u32 ensures { result * 2 ≤ n } { n } } }\n\nfn main() {\n    println!("fn half() ensures {{ x }} {{}}");\n}\n');
    assert.equal(await prove(page), 'nothing');
  });
  await check('the example with a hidden bug, and then its fix', async () => {
    await open(page, 'Halfway');
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.match(await page.locator('#output').textContent(), /Halfway from 10 to 20 is 15/);
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 13\s+This addition could crash, but halfway promises that it never does\s+It crashes when low \+ high goes over 4,294,967,295\./);
    assert.match(await page.locator('.unproved-line').innerText(), /\(low \+ high\) \/ 2/);
    await shot(page, 'refused');
    await page.locator('#proof-words summary').click();
    assert.match(await page.locator('#proof-text').textContent(), /goal add-allowed, line 13/);
    await page.locator('.reasons button').first().click();
    assert.match(await page.locator('#cursor').textContent(), /^Line 13,/);
    const text = () => page.evaluate(() => JSON.parse(localStorage['rattleforge.program.example-halfway'] ?? '{}').text);
    const there = () => page.locator('.fix .go').isVisible();
    assert(await there());
    // What the reader wrote elsewhere stays, through the fix and its undo.
    await page.locator('.cm-line', { hasText: 'halfway(0, 999)' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // mine');
    assert.equal(await prove(page), 'open');
    await page.click('.fix .go');
    await page.waitForTimeout(400);
    const fixed = await text();
    assert.match(fixed, /\n\{\n {4}low \+ \(high - low\) \/ 2\n\}\n[^]*\/\/ mine/);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'prove');
    assert.equal(await proof(page), 'stale');
    await shot(page, 'fixed');
    await page.locator('#toast button').click();
    await page.waitForTimeout(400);
    assert.match(await text(), /\n {4}\(low \+ high\) \/ 2\n {4}\/\/ To fix it[^]*\/\/ mine/);
    // Ctrl+Z works too, as after any edit.
    await page.click('.cm-content');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(400);
    assert.equal(await text(), fixed);
    await page.keyboard.press('Control+z');
    // Whoever has changed that line keeps it.
    await page.locator('.cm-line', { hasText: '(low + high) / 2' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 0');
    assert.equal(await prove(page), 'open');
    assert.equal(await there(), false);
    for (let n = 0; n < 8 && !await page.locator('.cm-line').filter({ hasText: /^ {4}\(low \+ high\) \/ 2$/ }).count(); n++) await page.keyboard.press('Control+z');
    assert.equal(await prove(page), 'open');
    await page.click('.fix .go');
    assert.equal(await prove(page), 'proved', await pane(page));
    assert.equal(await page.locator('.unproved-line').count(), 0);
  });
  await check('wrong code', async () => {
    await fresh(page);
    await write(page, HALF('n / 2 + 1'));
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 6\s+The promise of half isn’t proved\s+result \* 2 ≤ n/);
    await shot(page, 'refused-promise');
    // A refusal isn't an answer to keep: the same text can be tried again.
    await page.click('#prove');
    await working(page);
    await page.waitForFunction(() => document.body.dataset.proof === 'open', null, { timeout: 90000 });
  });
  await check('a wrong promise', async () => {
    await write(page, HALF('n / 2', 'ensures { n ≤ result * 2 }'));
    assert.equal(await prove(page), 'open');
  });
  await check('a caller that breaks a contract', async () => {
    await write(page, HALF('n / 2', 'requires { 10 ≤ n }\n    ensures { result * 2 ≤ n }'));
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 11\s+This call of half isn’t shown to give what half needs\s+10 ≤ n\s+Here n = 7/);
  });
  await check('a mistake inside a contract', async () => {
    await write(page, HALF('n / 2', 'ensures { resut * 2 ≤ n }'));
    assert.equal(await prove(page), 'open');
    assert.equal(await said(page), 'A mistake to fix first');
    assert.match(await pane(page), /Line 4\s+resut is not in scope/);
  });
  await check('plain Rattle, where an overflow needs a proof even without contracts', async () => {
    await write(page, 'fn add(a: u32, b: u32) -> u32 {\n    a + b\n}\n\n#[unconfined]\nfn main() {\n    println!("{}", add(3, 4));\n}\n');
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 2\s+This addition could overflow\s+a \+ b must not go over 4,294,967,295\.\s+For example a = 4294967295, b = 1/);
    await shot(page, 'refused-overflow');
    await write(page, 'fn add(a: u32, b: u32) -> u32 {\n    a.wrapping_add(b)\n}\n\n#[unconfined]\nfn main() {\n    println!("{}", add(3, 4));\n}\n');
    assert.equal(await prove(page), 'nothing', 'safe, but it promises nothing');
  });
});

const HEAD = 'from RattleGenerated.Prelude use ThisTarget\nmod proofs ⦃this_target : ThisTarget⦄ where\n\npub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\nfrom Rattle.program.crate.needs use half-returns-goal\n';
/** Looks at the bar in each frame until `stopBar`, and gives all that it showed. */
const watchBar = (page, id) => page.evaluate((it) => {
  const seen = (window.bar = []);
  const place = document.getElementById(it);
  window.barStop = false;
  const look = () => {
    if (place.checkVisibility() && !place.classList.contains('works')) {
      const [, count, total] = /^(\d+) of (\d+) MB$/.exec(place.querySelector('.count').textContent);
      seen.push({ count: +count, total: +total, wide: parseFloat(place.querySelector('i').style.width), arrived: +place.querySelector('.bar').getAttribute('aria-valuenow'), spoken: place.querySelector('.spoken').textContent });
    }
    if (!window.barStop) requestAnimationFrame(look);
  };
  look();
}, id);
const stopBar = async (page) => {
  const seen = await page.evaluate(() => { window.barStop = true; return window.bar; });
  assert(seen.length > 5, `${seen.length} frames with the bar`);
  for (const [index, now] of seen.entries()) {
    assert(now.wide <= now.arrived + 1.01, `never more than has arrived: ${JSON.stringify(now)}`);
    assert(Math.abs(now.wide - now.count / now.total * 100) < 1.1, `the count and the bar agree: ${JSON.stringify(now)}`);
    assert(!index || now.count >= seen[index - 1].count, 'it only goes up');
    assert(now.count < now.total, 'gone before it would sit full');
  }
  return { first: seen[0].count, last: seen.at(-1).count, total: seen[0].total, steps: new Set(seen.map(({ count }) => count)).size, spoken: [...new Set(seen.map(({ spoken }) => spoken))].filter(Boolean) };
};
const slowly = (context, wait) => context.route(/\.zst$/, async (route) => { await new Promise((resolve) => setTimeout(resolve, wait)); await route.continue(); });

await part('trouble', async (page, context) => {
  await check('a cancel during the download, which then goes on where it was', async () => {
    await slowly(context, 120); // (from this computer, it would be over in two seconds)
    await watchBar(page, 'proof-progress');
    await page.click('#prove');
    await page.waitForFunction(() => / of \d+ MB/.test(document.querySelector('#proof-progress .count').textContent) && Number(getComputedStyle(document.body).getPropertyValue('--loaded')) > 0.3);
    assert.match(await pane(page), /Downloading the prover\s+\d+ of 141 MB\s+(?:25 percent downloaded\s+)?It takes 1\.3 GB of space, and is only needed the first time/);
    await shot(page, 'loading');
    await page.click('#cancel-proof');
    assert.equal(await said(page), 'Canceled');
    assert.equal(await page.locator('#proof-progress').isVisible(), false);
    const before = await stopBar(page);
    const had = requests.filter((path) => path.endsWith('.zst')).length;
    await page.waitForTimeout(300);
    await watchBar(page, 'proof-progress');
    await page.click('#prove');
    await page.waitForFunction(() => document.getElementById('proof-progress').classList.contains('works') && /The download is done\. Now it’s being made ready\./.test(document.getElementById('proof-detail').textContent), null, { timeout: 60000, polling: 'raf' });
    await working(page);
    const after = await stopBar(page);
    // It starts from the pieces that were kept, not from nothing. (Each is about 4 MB.)
    // The bar takes a moment to catch up with several that arrive at once, so it may have shown less than there was.
    assert(after.first > 20 && after.first < before.last + 40, JSON.stringify([before, after]));
    assert.equal(after.total, 141);
    assert(before.steps + after.steps > 60, 'it moves smoothly');
    assert(after.spoken.length > 0 && after.spoken.length < 4 && after.spoken.every((it) => /^(25|50|75) percent downloaded$/.test(it)), JSON.stringify(after.spoken));
    await context.unroute(/\.zst$/);
    const pieces = files('own').size;
    const all = requests.filter((path) => path.endsWith('.zst')).length;
    assert(had > 2 && all - had < pieces, `${had} pieces, then ${all - had} of ${pieces}`);
    return `${had} pieces before, ${all - had} after. The bar went from ${before.first} to ${before.last} MB, then from ${after.first} to ${after.last}`;
  });
  await check('the bar stays calm for who asks for less motion', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.click('#cancel-proof');
    await page.click('#more-button');
    // (the files are free a moment after the cancel)
    await page.waitForFunction(() => {
      const gone = document.getElementById('removed').textContent.startsWith('Removed');
      if (!gone) document.getElementById('remove-prover').click();
      return gone;
    }, null, { polling: 300 });
    await page.keyboard.press('Escape');
    await slowly(context, 60);
    await watchBar(page, 'proof-progress');
    await page.click('#prove');
    await page.waitForFunction(() => parseInt(document.querySelector('#proof-progress .count').textContent) > 40);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#proof-progress i'), '::after').animationName), 'none');
    await working(page);
    assert.deepEqual(await page.evaluate(() => { const fill = document.querySelector('#proof-progress i'), { animationName } = getComputedStyle(fill); return [animationName, fill.offsetWidth === fill.parentElement.offsetWidth]; }), ['none', true], 'one still light');
    const bar = await stopBar(page);
    await context.unroute(/\.zst$/);
    await page.emulateMedia({ reducedMotion: null });
    return `${bar.steps} steps`;
  });
  await check('a cancel during a proof', async () => {
    await shot(page, 'proving');
    const began = Date.now();
    await page.click('#cancel-proof');
    assert.equal(await proof(page), 'stopped');
    const took = Date.now() - began;
    while (page.workers().some((worker) => worker.url().includes('prover-wasm')) && Date.now() - began < 5000) await page.waitForTimeout(50);
    assert.equal(page.workers().filter((worker) => worker.url().includes('prover-wasm')).length, 0);
    return `${took} ms`;
  });
  await check('another program opened during a proof', async () => {
    await page.click('#prove');
    await working(page);
    await open(page, 'Maze');
    assert.equal(await proof(page), 'idle');
    await page.waitForTimeout(1500);
    assert.equal(await proof(page), 'idle');
  });
  await check('a loop without its invariant, with help to write it', async () => {
    await open(page, 'Split the bill');
    const invariant = await page.evaluate(async () => {
      [...document.querySelectorAll('#files .tab')].find((one) => one.textContent === 'Invariants').click();
      return null;
    });
    assert.equal(invariant, null);
    await page.click('.cm-content');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.locator('#files .tab', { hasText: 'Program' }).click();
    assert.equal(await page.locator('#files .tab', { hasText: 'Invariants' }).count(), 0, 'an empty file goes away');
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 25\s+This call of split_bill isn’t shown to give what split_bill needs/);
    await shot(page, 'needs-invariant');
    await page.locator('#proof-body button', { hasText: 'Start the invariants' }).click();
    await shot(page, 'invariants');
    const text = await page.evaluate(() => document.querySelector('.cm-content').innerText);
    assert.match(text, /loop-people = λ now\. ⊤/);
    assert.equal(await prove(page), 'open', 'an invariant that says nothing proves nothing');
    assert.match(await pane(page), /This call of split_bill/, 'the start has to be right AnTT');
    await page.locator('#files .tab', { hasText: 'Invariants' }).click();
    await write(page, text.replaceAll('\u00a0', ' ').replace('λ now. ⊤', 'λ now. 2 ≤ now.people-iterator.start'));
    assert.equal(await prove(page), 'proved', await pane(page));
  });
  await check('an axiom, and a hole, in place of a proof', async () => {
    await fresh(page);
    await write(page, HALF('n'));
    await writeFile(page, 'Proofs', `${HEAD}axiom cheat {𝓁} : half-returns-goal {𝓁}\npub half-returns {𝓁} : half-returns-goal {𝓁}\nhalf-returns = cheat\n`);
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /this rests on the axiom/);
    await writeFile(page, 'Proofs', `${HEAD}pub half-returns {𝓁} : half-returns-goal {𝓁}\nhalf-returns = ?\n`);
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Proofs, line 7\s+this hole needs/);
  });
  await check('a foreign function that promises anything', async () => {
    await fresh(page);
    await write(page, `#![dialect(Rust)]\n\nunsafe extern "C" {\n    safe fn magic(n: u32) -> u32\n        ensures { result * 2 ≤ n };\n}\n\n${HALF('magic(n)').replace('#![dialect(Rust)]\n\n', '')}`);
    assert.equal(await prove(page), 'failed');
    assert.equal(await said(page), 'This program can’t be proved here');
  });
  await check('an edit while it proves', async () => {
    await write(page, HALF('n / 2'));
    await page.click('#prove');
    await working(page);
    await page.locator('.cm-line', { hasText: 'n / 2' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof), null, { timeout: 90000 });
    assert.equal(await proof(page), 'stale');
    assert.equal(await seal(page), 'Your code changed since the last proof');
  });
  await check('words for a page that a proof took with it', async () => {
    await page.evaluate(() => localStorage.setItem('rattleforge.proving', '1'));
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await said(page), 'The page closed during a proof');
    await page.reload();
    assert.notEqual(await said(page), 'The page closed during a proof');
  });
  await check('the prover can be removed', async () => {
    const size = () => page.evaluate(async () => { let names = []; for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name); return names.length; });
    assert(await size() > 0);
    assert.deepEqual(await removal(page), [true, '']);
    await page.click('#more-button');
    await page.focus('#remove-prover');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('remove-prover').hidden);
    assert.equal(await page.locator('#removed').innerText(), 'Removed. The next proof downloads it again.');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'removed', 'a keyboard keeps its place');
    assert.equal(await size(), 0);
    for (const [width, height] of [[390, 844], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await page.locator('#removed').scrollIntoViewIfNeeded();
      await shot(page, `removed-${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.keyboard.press('Escape');
    assert.equal((await removal(page))[0], false, 'nor when the menu opens again');
    // Whatever is left of it can be removed too, but not the empty file that asks for room.
    const leave = (name) => page.evaluate(async (it) => { await (await navigator.storage.getDirectory()).getFileHandle(it, { create: true }); }, name);
    await leave('prover-room');
    assert.equal((await removal(page))[0], false);
    await leave('prover-of-another-version');
    assert.deepEqual(await removal(page), [true, '']);
    await page.click('#more-button');
    await page.click('#remove-prover');
    await page.waitForFunction(() => document.getElementById('remove-prover').hidden);
    assert.equal(await size(), 0);
    await page.keyboard.press('Escape');
  });
  await check('some pieces come at once, and after a lost connection two tabs go on from what is there', async () => {
    const packs = () => requests.filter((path) => path.endsWith('.zst'));
    let now = 0, most = 0;
    const count = (step) => (request) => { if (request.url().endsWith('.zst')) most = Math.max(most, now += step); };
    const [started, ended] = [count(1), count(-1)];
    context.on('request', started);
    for (const end of ['requestfinished', 'requestfailed']) context.on(end, ended);
    await open(page, 'Split the bill');
    await slowly(context, 250);
    const before = packs().length;
    await page.click('#prove');
    await page.waitForFunction(() => Number(getComputedStyle(document.body).getPropertyValue('--loaded')) > 0.4 && document.body.dataset.proof === 'load');
    await context.setOffline(true);
    await page.waitForFunction(() => document.body.dataset.proof === 'failed', null, { timeout: 60000 });
    assert.match(await pane(page), /Connection lost\s+\d+ of 141 MB\s+(?:\d+ percent downloaded\s+)?You’re offline\. \d+ of 141 MB is saved, and Retry goes on from there\.\s+Retry/);
    const had = packs().length - before;
    const together = most;
    assert(together > 1 && together <= 24, `${together} at once`);
    const other = await context.newPage();
    await other.goto(home);
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    await open(other, 'Halfway');
    // (the first goes on by itself)
    await Promise.all([context.setOffline(false), other.click('#prove')]);
    for (const [tab, wanted] of [[page, 'proved'], [other, 'open']]) await tab.waitForFunction((it) => document.body.dataset.proof === it, wanted, { timeout: 120000 });
    await other.close();
    await context.unroute(/\.zst$/);
    const rest = packs().slice(before + had);
    assert.equal(new Set(rest).size, rest.length, 'two tabs ask for no piece twice');
    assert(rest.length < files('own').size - 5, `${had} pieces, then ${rest.length}`);
    // (what comes next is about a device that has no prover yet)
    await page.click('#more-button');
    await page.click('#remove-prover');
    await page.waitForFunction(() => document.getElementById('remove-prover').hidden);
    await page.keyboard.press('Escape');
    return `at most ${together} at once, ${had} pieces before and ${rest.length} after`;
  });
  await check('no room on the disk', async () => {
    const session = await context.newCDPSession(page);
    await session.send('Storage.overrideQuotaForOrigin', { origin: home.slice(0, -1), quotaSize: 200e6 });
    await fresh(page);
    await write(page, HALF('n / 2'));
    // The browser says so before anything is downloaded.
    const pieces = () => requests.filter((path) => path.endsWith('.zst')).length;
    const before = pieces();
    assert.equal(await prove(page), 'failed');
    assert.equal(await said(page), 'There may not be enough disk space');
    assert.match(await page.locator('#proof-detail').textContent(), /^Prove needs 1\.3 GB of disk space, and this browser has (?:less than that|room for about \d+ MB)\. If this is a private or incognito window, open the page in a normal one, or try another browser\. Otherwise, make room, then try again\.$/);
    assert.equal(pieces(), before);
    await shot(page, 'no-room');
    // It fits the smallest phones, with its button.
    for (const [width, height] of [[360, 740], [320, 568]]) {
      await page.setViewportSize({ width, height });
      assert.deepEqual(await tooWide(page), []);
      const go = page.locator('#proof-body button', { hasText: 'Try anyway' });
      await go.scrollIntoViewIfNeeded();
      const box = await go.boundingBox(), dock = await page.locator('#dock').boundingBox();
      assert(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= dock.y, JSON.stringify([box, dock]));
      await shot(page, `no-room-${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.click('#more-button');
    await page.click('#get-prover');
    await page.waitForFunction(() => /Prove needs 1\.3 GB of disk space, and[^]*press the button again to try anyway/.test(document.getElementById('offline-note').textContent));
    assert.equal(pieces(), before);
    await page.keyboard.press('Escape');
    // It may be wrong, so the reader can go on, and then the disk itself ends it.
    await page.locator('#proof-body button', { hasText: 'Try anyway' }).click();
    await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof), null, { timeout: 90000 });
    assert.equal(await said(page), 'There isn’t enough disk space');
    assert.match(await page.locator('#proof-detail').textContent(), /If this is a private or incognito window, open the page in a normal one, or try another browser\. Otherwise, make room/);
    assert(pieces() > before);
    await session.send('Storage.overrideQuotaForOrigin', { origin: home.slice(0, -1) });
  });
  await check('a private window, which has too little room, and a browser that says so itself', async () => {
    const other = await chromium.launch({ executablePath, args });
    for (const [estimate, words] of [[null, /this browser has less than that\. If this is a private or incognito window, open the page in a normal one, or try another browser\./], [{ quota: 500e6, usage: 100e6 }, /this browser has room for about 400 MB\. If this is a private or incognito window/]]) {
      const alone = await other.newPage();
      if (estimate) await alone.addInitScript((it) => { StorageManager.prototype.estimate = async () => it; }, estimate);
      await alone.goto(home);
      await alone.waitForFunction(() => document.body.dataset.state === 'ready');
      const before = requests.filter((path) => path.endsWith('.zst')).length;
      await open(alone, 'Halfway');
      assert.equal(await prove(alone), 'failed');
      assert.equal(await said(alone), 'There may not be enough disk space');
      assert.match(await alone.locator('#proof-detail').textContent(), words);
      assert.equal(requests.filter((path) => path.endsWith('.zst')).length, before);
      assert.deepEqual(await alone.evaluate(async () => { const names = []; for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name); return names; }), [], 'the question leaves no file');
    }
    await other.close();
  });
  await check('a damaged download', async () => {
    await page.route(/\.zst$/, async (route) => {
      try {
        const response = await route.fetch();
        const body = await response.body();
        body[body.length >> 1] ^= 1;
        await route.fulfill({ response, body });
      } catch { /* the page has given up already */ }
    });
    assert.equal(await prove(page), 'failed');
    assert.equal(await said(page), 'The download arrived damaged');
    assert.equal(await page.locator('#proof-retry').isVisible(), true);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await check('an older browser says which version Prove needs, with no download, and Run works', async () => {
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';
    const FIREFOX = 'Mozilla/5.0 (Android 15; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0';
    // (the first lacks only the second memory, which AnTT's side of the prover is joined with)
    const OLD = [
      ['iphone', IPHONE, (bytes) => bytes[8] !== 5 || bytes[10] !== 2, /Prove needs iOS 27\.3 or newer\s+To update, open Settings, General, Software Update\. Run works without it\./],
      ['firefox', FIREFOX, (bytes) => bytes[8] !== 5 || bytes[11] !== 4, /Prove needs Firefox 134 or newer\s+Update your browser, then open this page again\. Run works without it\./],
    ];
    const before = requests.length;
    for (const [name, agent, can, words] of OLD) {
      for (const width of [390, 320]) {
        const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
        const phone = await chromium.launchPersistentContext(profile, { executablePath, args, userAgent: agent, viewport: { width, height: width === 390 ? 844 : 568 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
        const other = await phone.newPage();
        await other.addInitScript(`{ const usual = WebAssembly.validate, can = ${can}; WebAssembly.validate = (bytes) => can(bytes) && usual(bytes); }`);
        await other.goto(home);
        await other.waitForFunction(() => document.body.dataset.state === 'ready');
        await other.waitForFunction(() => /^Prove needs/.test(document.getElementById('welcome-note').textContent));
        await shot(other, `old-${name}-welcome-${width}`);
        await other.click('#welcome-run');
        await other.waitForFunction(() => document.body.dataset.state === 'finished');
        assert.equal(await prove(other), 'failed');
        assert.match(await pane(other), words);
        assert.doesNotMatch(await pane(other), /64-bit|memory/);
        assert(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'it fits');
        await shot(other, `old-${name}-${width}`);
        await other.click('#more-button');
        await other.waitForFunction((it) => document.getElementById('offline-prove').textContent === it, name === 'iphone' ? 'Needs iOS 27.3' : 'Needs Firefox 134');
        await phone.close();
        rmSync(profile, { recursive: true, force: true });
      }
    }
    assert.deepEqual(requests.slice(before).filter((path) => path.endsWith('.zst')), []);
  });
  await check('a browser without what the prover needs, and a small device', async () => {
    const other = await context.newPage();
    // Before 64-bit memory came, a browser refused a module with one.
    await other.addInitScript(() => { const usual = WebAssembly.validate; WebAssembly.validate = (bytes) => bytes.length > 13 && usual(bytes); });
    await other.goto(home);
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    await open(other, 'Split the bill');
    assert.equal(await prove(other), 'failed');
    assert.match(await pane(other), /Prove needs a newer browser\s+Update this one, or use Chrome or Edge 137, Firefox 134, or newer\. Run works without it\./);
    await other.addInitScript(() => Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 }));
    await other.reload();
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await prove(other), 'failed');
    assert.equal(await said(other), 'This device may be too small');
    assert(await other.locator('#proof-body button', { hasText: 'Try anyway' }).isVisible());
    await other.close();
  });
});

await part('library', async (page, context) => {
  const pieces = () => requests.filter((path) => path.endsWith('.zst')).length;
  await check('the library code is checked after a proof, if asked for, and only its own part is downloaded', async () => {
    assert.equal(await prove(page), 'proved', await pane(page));
    const before = pieces();
    await slowly(context, 60);
    await watchBar(page, 'whole-progress');
    // Prove a second time, and yes to the download.
    await page.focus('#prove');
    await page.keyboard.press('Enter');
    await page.locator('#ask-library').waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'cancel-proof', 'a keyboard keeps its place');
    assert.equal(await proof(page), 'proved', 'its own result stays');
    assert.equal(await seal(page), NOT_YET);
    await page.waitForFunction(() => /^\d+ of 149 MB$/.test(document.querySelector('#whole-progress .count').textContent) && /^It takes 1\.8 GB of space, and is only needed the first time\.$/.test(document.getElementById('whole-detail').textContent), null, { timeout: 30000 });
    await page.waitForFunction(() => parseInt(document.querySelector('#whole-progress .count').textContent) > 70);
    await shot(page, 'library-loading');
    await page.waitForFunction(() => document.body.dataset.whole === 'work', null, { timeout: 150000 });
    const bar = await stopBar(page);
    // The program's own part, which is here already, isn't counted.
    assert(bar.first < 15 && bar.last > 140 && bar.total === 149, JSON.stringify(bar));
    await context.unroute(/\.zst$/);
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    await page.click('#tab-proof');
    assert.equal(await page.locator('#whole-status').innerText(), 'Checking the library');
    assert.equal(await page.locator('#cancel-proof').getAttribute('aria-label'), 'Cancel. Checking the library');
    await shot(page, 'library-working');
    assert.equal(await checkLibrary(page, null), 'passed', await pane(page));
    assert.equal(pieces() - before, files('library').size);
    assert.match(await wholePane(page), /^The library code is proved too\s+Your code and all the library code it uses were checked together\.$/);
    assert.equal(await offered(page), false);
    assert.doesNotMatch(await pane(page), /This trusts that|second tick|Downloads/, 'nothing is taken on trust now');
    await libraryButton(page, true);
    await page.locator('#check-library').scrollIntoViewIfNeeded();
    await shot(page, 'library-button-green');
    await shot(page, 'library-passed');
    await page.click('#proof-more summary');
    const text = await pane(page);
    assert.match(text, /nothing in them was left unproved[^]*no proof covers that tool/);
    await page.click('#proof-more summary');
    return text.match(/Your code took \d+ seconds, and the library code \d+/)[0];
  });
  await check('a page that passed fits a phone', async () => {
    const usual = page.viewportSize();
    for (const width of [430, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert.deepEqual(await tooWide(page), [], `${width} wide`);
      if (width === 390) { await page.locator('#whole').scrollIntoViewIfNeeded(); await shot(page, 'library-phone'); }
    }
    await page.setViewportSize(usual);
  });
  await check('an edit takes both back, and an undo gives them again', async () => {
    await page.locator('.cm-line', { hasText: 'cents / people' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    assert.deepEqual([await proof(page), await whole(page), await seal(page)], ['stale', 'stale', 'Your code changed since the last proof']);
    await looks(page, 'stale', 'stale');
    assert.equal(await page.locator('#check-library').isVisible(), false, 'it goes with the proof');
    for (let n = 0; n < 8 && await proof(page) === 'stale'; n++) await page.keyboard.press('Control+z');
    assert.deepEqual([await proof(page), await whole(page), await seal(page)], ['proved', 'passed', 'Your code is proved, and the library code is checked']);
    await looks(page, 'proved', 'passed');
    await libraryButton(page, true);
  });
  await check('a cancel leaves the first result, and the button to go on', async () => {
    assert.equal(await pressIdle(page, () => page.click('#prove')), ALREADY);
    assert.deepEqual([await proof(page), await whole(page)], ['proved', 'passed']);
    await touch(page);
    assert.equal(await prove(page), 'proved');
    assert.equal(await whole(page), 'none', 'a new proof starts over');
    assert.equal(await page.locator('#library-note').textContent(), '', 'nothing left to download');
    const before = pieces();
    // All of it is here by now, so a second press asks nothing.
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.whole === 'work');
    assert.equal(await page.locator('#ask-library').isVisible(), false);
    await page.click('#cancel-proof');
    await page.waitForFunction(() => document.body.dataset.whole === 'stopped');
    await page.locator('#check-library').waitFor({ timeout: 1000 }); // (a moment later, once the page has looked at what is left to download)
    assert.deepEqual([await proof(page), await seal(page), await offered(page)], ['proved', NOT_YET, true]);
    assert.match(await wholePane(page), /canceled\s+Your code is still proved/);
    // One that was canceled goes on with the next press.
    await page.focus('#prove');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.dataset.whole === 'work');
    assert.equal(await checkLibrary(page, null), 'passed');
    await libraryButton(page, true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'prove');
    assert.equal(await proof(page), 'proved');
    assert.equal(await pressIdle(page, () => page.keyboard.press('Alt+Enter')), ALREADY);
    await shot(page, 'two-ticks');
    await touch(page);
    assert.equal(await prove(page), 'proved');
    await libraryButton(page, false);
    assert.equal(pieces(), before);
  });
  await check('an edit during it ends it', async () => {
    await page.click('#check-library');
    await page.waitForFunction(() => document.body.dataset.whole === 'work');
    await page.locator('.cm-line', { hasText: 'cents / people' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    assert.deepEqual([await proof(page), await seal(page)], ['stale', 'Your code changed since the last proof']);
    await page.waitForFunction(() => !document.getElementById('prove').hidden, null, { timeout: 3000 });
    assert.equal(await checkLibrary(page, null), 'stale');
    assert.match(await wholePane(page), /The library check was stopped/);
    assert.equal(await offered(page), false);
  });
  await check('a program with a bug gets no such button', async () => {
    await open(page, 'Halfway');
    assert.equal(await offered(page), false);
    assert.equal(await prove(page), 'open');
    assert.equal(await offered(page), false);
    assert.equal(await page.locator('#proof-more').isVisible(), false);
  });
  await check('a program that uses library code with no proof', async () => {
    await fresh(page);
    await write(page, `#![dialect(Rust)]\n\nfn half(n: u32) -> u32\n    ensures { result * 2 ≤ n }\n{\n    n / 2\n}\n\nfn main() {\n    let mut all: Vec<u32> = Vec::with_capacity(4);\n    println!("{} {}", half(7), all.spare_capacity_mut().len() > 3);\n}\n`);
    assert.equal(await proveBoth(page), 'refused', await pane(page));
    assert.equal(await proof(page), 'proved');
    assert.match(await wholePane(page), /^Your code is proved, but the library code it uses isn’t/);
    assert.equal(await offered(page), false);
    await shot(page, 'library-refused');
    assert.equal(await pressIdle(page, () => page.click('#prove')), ALREADY, 'a refusal is final for the same text');
  });
  await check('after a reload both parts are here, and neither is downloaded again', async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const before = pieces();
    await open(page, 'First line');
    assert.equal(await proveBoth(page), 'passed', await pane(page));
    assert.equal(pieces(), before);
  });
});

await part('always', async (page) => {
  await check('the setting is off at first, also for those who had two buttons, and lasts', async () => {
    await page.evaluate(() => localStorage.setItem('rattleforge.buttons', 'two'));
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.deepEqual([await page.locator('#prove > span').innerText(), await page.locator('#always-library').isChecked()], ['Prove', false]);
    assert.equal(await page.evaluate(() => localStorage.getItem('rattleforge.buttons')), null);
    await always(page, true);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#more-button');
    assert.equal(await page.locator('#always-library').isChecked(), true);
    await shot(page, 'settings');
    await page.keyboard.press('Escape');
  });
  await check('Prove then does both, and shows the own result first', async () => {
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.proof === 'proved' && ['load', 'work'].includes(document.body.dataset.whole), null, { timeout: 150000 });
    assert.equal(await seal(page), NOT_YET);
    assert.equal(await checkLibrary(page, null), 'passed', await pane(page));
  });
  await check('a program that promises nothing isn’t called proved', async () => {
    await open(page, 'Maze');
    assert.equal(await checkLibrary(page, '#prove'), 'passed', await pane(page));
    assert.equal(await said(page), 'No promises to prove');
    assert.match(await wholePane(page), /promises nothing about its answers, so this doesn’t either/);
    await shot(page, 'library-no-contracts');
  });
  await check('a wrong program stops at its own result', async () => {
    await open(page, 'Halfway');
    assert.equal(await checkLibrary(page, '#prove'), 'none');
    assert.equal(await proof(page), 'open');
  });
  await check('turned off again, Prove is about the own code', async () => {
    await always(page, false);
    await open(page, 'Split the bill');
    assert.equal(await prove(page), 'proved');
    assert.deepEqual([await whole(page), await offered(page)], ['none', true]);
    // Turned on after a proof, Prove goes on from there.
    await always(page, true);
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.whole === 'work');
    assert.equal(await proof(page), 'proved');
    assert.equal(await checkLibrary(page, null), 'passed');
    // With both done, there's nothing left to do, whatever the setting says.
    assert.equal(await pressIdle(page, () => page.click('#prove')), ALREADY);
    await looks(page, 'proved', 'passed');
    await shot(page, 'again-both');
    await always(page, false);
    assert.equal(await pressIdle(page, () => page.click('#prove')), ALREADY);
    assert.equal(await whole(page), 'passed');
  });
});

await part('broken', async (page, context) => {
  await check('a damaged download of the library’s proofs', async () => {
    await page.route(/\.zst$/, async (route) => {
      if (!files('library').has(route.request().url().split('/').at(-1))) return route.continue();
      try {
        const response = await route.fetch();
        const body = await response.body();
        body[body.length >> 1] ^= 1;
        await route.fulfill({ response, body });
      } catch { /* the page has given up already */ }
    });
    assert.equal(await proveBoth(page), 'failed');
    assert.equal(await proof(page), 'proved');
    assert.match(await wholePane(page), /The download arrived damaged[^]*Your code is still proved/);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await check('no memory left for it', async () => {
    await page.route(/page-worker\.mjs/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('const handle =', 'if (args[0] === "verdict") throw new RangeError("WebAssembly.Memory(): could not grow"); const handle =') });
    });
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await proveBoth(page), 'failed');
    assert.equal(await proof(page), 'proved');
    assert.match(await wholePane(page), /It ran out of memory/);
    await shot(page, 'library-no-memory');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await check('a proof of the library that was changed on the disk', async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const { files, id } = manifest();
    const [start, size] = files['made/std.theorem'];
    await page.evaluate(async ([name, at]) => {
      const file = await (await navigator.storage.getDirectory()).getFileHandle(name);
      const byte = new Uint8Array(await (await file.getFile()).slice(at, at + 1).arrayBuffer());
      const to = await file.createWritable({ keepExistingData: true });
      await to.write({ type: 'write', position: at, data: new Uint8Array([byte[0] ^ 1]) });
      await to.close();
    }, [`prover-${id}`, start + (size >> 1)]);
    assert.equal(await proveBoth(page), 'failed');
    assert.equal(await proof(page), 'proved');
    assert.match(await wholePane(page), /didn’t trust them\. Press Remove the prover[^]*Your code is still proved/);
    await shot(page, 'library-damaged');
  });
  await check('a browser that can’t check the library code still proves the code', async () => {
    const other = await context.newPage();
    await other.addInitScript(() => { delete WebAssembly.promising; delete WebAssembly.Suspending; });
    await other.goto(home);
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await prove(other), 'proved', await pane(other));
    await other.waitForFunction(() => /^The library check needs a newer browser\. Update this one, or use .* Firefox 153/.test(document.getElementById('library-note').textContent));
    assert.equal(await offered(other), false);
    assert.match(await pressIdle(other, () => other.click('#prove')), /^Already proved\. The library check needs a newer browser\. Update this one/);
    assert.equal(await seal(other), 'Your code is proved, and the library code isn’t checked');
    await always(other, true);
    await touch(other);
    assert.equal(await checkLibrary(other, '#prove'), 'failed');
    assert.equal(await proof(other), 'proved');
    assert.match(await wholePane(other), /The library check needs a newer browser\s+Update this one[^]*Your code is still proved/);
    await shot(other, 'library-old-browser');
    await other.close();
  });
});
function manifest() {
  const root = process.env.PAGE ?? new URL('../dist/', import.meta.url).pathname;
  return JSON.parse(readFileSync(join(root, 'engine/prover-wasm/dist/prover.json'), 'utf8'));
}
/** The names of the files that the prover's pieces are cut into: those that Prove needs, or those that only the check of the library does. */
function files(part) {
  const { chunks, parts, cut } = manifest();
  return new Set((part === 'own' ? chunks.slice(0, parts.own) : chunks.slice(parts.own)).flatMap(({ name, compressed }) =>
    Array.from({ length: Math.ceil(compressed / cut) }, (_, k) => name.replace(/(?=\.zst$)/, `.${k}`))));
}

await check('no errors in the console that aren’t meant', () => {
  const meant = /quota|No space|could not grow|damaged|QuotaExceeded|disk|ZSTD|zst|memory access|Service Worker|reading 'waiting'|^Failed to fetch$/i;
  assert.deepEqual([...new Set(problems)].filter((text) => !meant.test(text)), []);
});
console.log(`${passed} passed, ${failed} failed`);
server.close();
process.exit(failed ? 1 : 0);
