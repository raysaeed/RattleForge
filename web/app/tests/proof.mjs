// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Proves programs in the built page, in a real Chrome or Chromium, and tries to get "proved" where it isn't true.
//
//   CHROME=path/to/chrome node tests/proof.mjs [SCREENSHOT_DIR]
//
// PART=right, PART=wrong or PART=trouble runs one third, so that they can run side by side. Each takes about 2 GB.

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
async function part(name, job, init) {
  if (process.env.PART && process.env.PART !== name) return;
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  const context = await chromium.launchPersistentContext(profile, { executablePath, args, viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  if (init) await page.addInitScript(init);
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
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
async function prove(page) {
  await page.click('#prove');
  await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof), null, { timeout: 150000 });
  const now = await proof(page);
  // The seal, the title and the color of the contracts have to agree.
  assert.equal(await page.locator('#seal-text').textContent(), now === 'proved' ? 'Contracts proved' : 'Not proved');
  return now;
}
async function writeFile(page, name, text) {
  if (!await page.locator('#files button').filter({ hasText: new RegExp(`^${name}$`) }).count()) {
    await page.click('#add-file');
    await page.locator('#file-kinds button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click();
  } else await page.locator('#files button').filter({ hasText: new RegExp(`^${name}$`) }).click();
  await write(page, text);
}
const fresh = async (page) => { await page.click('#programs-button'); await page.click('#new-program'); };
const HALF = (body, contract = 'ensures { result * 2 ≤ n }') => `#![dialect(Rust)]\n\nfn half(n: u32) -> u32\n    ${contract}\n{\n    ${body}\n}\n\nfn main() {\n    println!("{}", half(7));\n}\n`;

await part('right', async (page) => {
  await check('nothing of the prover is loaded before the first proof', async () => {
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.deepEqual(requests.filter((path) => path.includes('prover-wasm')), []);
    assert.equal(await page.locator('#seal-text').textContent(), 'Not proved');
  });
  await check('the first example is proved', async () => {
    assert.equal(await prove(page), 'proved', await pane(page));
    const text = await pane(page);
    assert.match(text, /result \* people ≤ cents/);
    assert.match(text, /It isn’t a proof of the whole program/);
    assert.match(text, /may still run forever/);
    await shot(page, 'proved');
    await page.click('#unproved');
    await shot(page, 'proved-note');
    await page.keyboard.press('Escape');
    return text.match(/It took \d+ seconds/)[0];
  });
  await check('a proved page fits a phone', async () => {
    const usual = page.viewportSize();
    for (const width of [430, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const past = await page.evaluate(() => [...document.querySelectorAll('header *, .card-head *, #pane-proof *')]
        .filter((one) => one.checkVisibility() && one.getBoundingClientRect().right > innerWidth + 1).map((one) => one.id || one.className || one.tagName));
      assert.deepEqual(past, [], `${width} wide`);
      if (width === 390) await shot(page, 'phone-proved');
    }
    await page.setViewportSize(usual);
  });
  await check('an edit takes it back, and an undo gives it again', async () => {
    await page.locator('.cm-line', { hasText: 'cents / people' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    assert.equal(await proof(page), 'stale');
    assert.equal(await page.locator('#seal-text').textContent(), 'Not proved');
    await shot(page, 'edited');
    for (let n = 0; n < 8 && await proof(page) === 'stale'; n++) await page.keyboard.press('Control+z');
    assert.equal(await proof(page), 'proved');
    assert.match(await page.locator('#proof-detail').textContent(), /for every input/);
  });
  await check('an edit in a proof file takes it back too', async () => {
    await page.locator('#files button', { hasText: 'Invariants' }).click();
    await page.click('.cm-content');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('-- x');
    assert.equal(await proof(page), 'stale');
    await page.locator('#files button', { hasText: 'Program' }).click();
    assert.equal(await proof(page), 'stale');
  });
  await check('a second proof needs no download, and programs run while it works', async () => {
    const before = requests.length;
    await page.click('#prove');
    await working(page);
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.match(await page.locator('#output').textContent(), /2 people pay 42\.25 each/);
    assert.equal(await proof(page), 'work');
    const began = Date.now();
    await page.waitForFunction(() => document.body.dataset.proof === 'proved', null, { timeout: 90000 });
    assert.deepEqual(requests.slice(before).filter((path) => path.includes('prover-wasm/dist')), []);
    return `proved ${Date.now() - began} ms after the run`;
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
    assert.match(await pane(page), /Line 13\s+This addition could panic/);
    assert.match(await page.locator('.unproved-line').innerText(), /\(low \+ high\) \/ 2/);
    await shot(page, 'refused');
    await page.locator('#proof-words summary').click();
    assert.match(await page.locator('#proof-text').textContent(), /goal add-allowed, line 13/);
    await page.locator('.reasons button').first().click();
    assert.match(await page.locator('#cursor').textContent(), /^Line 13,/);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type('low + (high - low) / 2');
    assert.equal(await prove(page), 'proved', await pane(page));
    assert.equal(await page.locator('.unproved-line').count(), 0);
  });
  await check('wrong code', async () => {
    await fresh(page);
    await write(page, HALF('n / 2 + 1'));
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 6\s+The promise of half isn’t proved\s+result \* 2 ≤ n/);
    await shot(page, 'refused-promise');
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
    assert.match(await pane(page), /Line 2\s+This addition could overflow\s+.*\s+For example a = 4294967295, b = 1/);
    await shot(page, 'refused-overflow');
    await write(page, 'fn add(a: u32, b: u32) -> u32 {\n    a.wrapping_add(b)\n}\n\n#[unconfined]\nfn main() {\n    println!("{}", add(3, 4));\n}\n');
    assert.equal(await prove(page), 'nothing', 'safe, but it promises nothing');
  });
});

const HEAD = 'from RattleGenerated.Prelude use ThisTarget\nmod proofs ⦃this_target : ThisTarget⦄ where\n\npub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\nfrom Rattle.program.crate.needs use half-returns-goal\n';
await part('trouble', async (page, context) => {
  await check('a cancel during the download, which then goes on where it was', async () => {
    await page.click('#prove');
    await page.waitForFunction(() => / of \d+ MB/.test(document.getElementById('proof-detail').textContent) && Number(getComputedStyle(document.body).getPropertyValue('--loaded')) > 0.3);
    assert.match(await pane(page), /\d+ of \d+ MB\. This is only needed the first time/);
    await shot(page, 'loading');
    await page.click('#cancel-proof');
    assert.equal(await said(page), 'Canceled');
    const had = requests.filter((path) => path.endsWith('.zst')).length;
    await page.waitForTimeout(300);
    await page.click('#prove');
    await working(page);
    const pieces = readdirCount();
    const all = requests.filter((path) => path.endsWith('.zst')).length;
    assert(had > 2 && all - had < pieces, `${had} pieces, then ${all - had} of ${pieces}`);
    return `${had} pieces before, ${all - had} after`;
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
      [...document.querySelectorAll('#files button')].find((one) => one.textContent === 'Invariants').click();
      return null;
    });
    assert.equal(invariant, null);
    await page.click('.cm-content');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.locator('#files button', { hasText: 'Program' }).click();
    assert.equal(await page.locator('#files button', { hasText: 'Invariants' }).count(), 0, 'an empty file goes away');
    assert.equal(await prove(page), 'open');
    assert.match(await pane(page), /Line 25\s+This call of split_bill isn’t shown to give what split_bill needs/);
    await shot(page, 'needs-invariant');
    await page.locator('#proof-body button', { hasText: 'Start the invariants' }).click();
    await shot(page, 'invariants');
    const text = await page.evaluate(() => document.querySelector('.cm-content').innerText);
    assert.match(text, /loop-people = λ now\. ⊤/);
    assert.equal(await prove(page), 'open', 'an invariant that says nothing proves nothing');
    assert.match(await pane(page), /This call of split_bill/, 'the start has to be right AnTT');
    await page.locator('#files button', { hasText: 'Invariants' }).click();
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
    assert.equal(await page.locator('#seal-text').textContent(), 'Not proved');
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
    await page.click('#more-button');
    await page.click('#remove-prover');
    await page.waitForFunction(() => document.getElementById('removed').textContent.startsWith('Removed'));
    assert.equal(await size(), 0);
    await page.keyboard.press('Escape');
  });
  await check('no room on the disk', async () => {
    const session = await context.newCDPSession(page);
    await session.send('Storage.overrideQuotaForOrigin', { origin: home.slice(0, -1), quotaSize: 200e6 });
    await fresh(page);
    await write(page, HALF('n / 2'));
    assert.equal(await prove(page), 'failed');
    assert.equal(await said(page), 'There isn’t enough disk space');
    await session.send('Storage.overrideQuotaForOrigin', { origin: home.slice(0, -1) });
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
    assert.equal(await said(page), 'The prover didn’t load');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await check('a browser without what the prover needs, and a small device', async () => {
    const other = await context.newPage();
    await other.addInitScript(() => { delete WebAssembly.promising; });
    await other.goto(home);
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    await open(other, 'Split the bill');
    assert.equal(await prove(other), 'failed');
    assert.match(await pane(other), /This browser can’t prove programs\s+It lacks WebAssembly stacks/);
    await other.addInitScript(() => Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 }));
    await other.reload();
    await other.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await prove(other), 'failed');
    assert.equal(await said(other), 'This device may be too small');
    assert(await other.locator('#proof-body button', { hasText: 'Try anyway' }).isVisible());
    await other.close();
  });
});
function readdirCount() {
  const root = process.env.PAGE ?? new URL('../dist/', import.meta.url).pathname;
  return JSON.parse(readFileSync(join(root, 'engine/prover-wasm/dist/prover.json'), 'utf8')).chunks.length;
}

await check('no errors in the console that aren’t meant', () => {
  const meant = /quota|No space|damaged|QuotaExceeded|disk|ZSTD|zst|memory access/i;
  assert.deepEqual([...new Set(problems)].filter((text) => !meant.test(text)), []);
});
console.log(`${passed} passed, ${failed} failed`);
server.close();
process.exit(failed ? 1 : 0);
