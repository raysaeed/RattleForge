// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Prove's download on a bad line, in a real Chrome or Chromium: files that fail, a line that is cut, one that goes silent
// and one that is very slow. What arrived has to stay, and the bar with it.
//
//   CHROME=path/to/chrome node tests/line.mjs [SCREENSHOT_DIR]
//
// PART=faults, cut, slow, code or library runs one part.

import assert from 'node:assert/strict';
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { PAGE, open, serve } from './browser.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
/** The prover's files that were asked for, by name. */
let asked = [];
const { server, line, home, off, on } = await serve((path) => { if (path.endsWith('.zst')) asked.push(path.split('/').at(-1)); });
const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const { parts, chunks } = JSON.parse(readFileSync(join(PAGE, 'engine/prover-wasm/dist/prover.json'), 'utf8'));
const weigh = (from, to) => chunks.slice(from, to).reduce((sum, it) => sum + it.compressed, 0) / 1e6;
const OWN = weigh(0, parts.own), MORE = weigh(parts.own);
const sent = (names) => names.reduce((sum, name) => sum + statSync(join(PAGE, 'engine/prover-wasm/dist', name)).size, 0) / 1e6;
let passed = 0, failed = 0;

async function part(name, job, { limit } = {}) {
  if (process.env.PART && process.env.PART !== name) return;
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  // (sw.js would answer in place of the site)
  const context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block', executablePath: process.env.CHROME, args, viewport: { width: 1440, height: 860 } });
  // The proof's time limit is 8 minutes, which no test can wait for.
  if (limit) await context.route(/assets\/.*\.js$/, async (route) => {
    const response = await route.fetch(), text = await response.text();
    await route.fulfill({ response, body: text.replaceAll('48e4', String(limit)) });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try { await job(page, context); } finally {
    Object.assign(line, { speed: 0, answer: null });
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
async function check(name, job) {
  const began = Date.now();
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''} [${((Date.now() - began) / 1000).toFixed(1)} s]`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message} (line ${[...error.stack.matchAll(/line\.mjs:(\d+)/g)].map(([, at]) => at).join(', ')})`);
  }
}
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `line-${name}.png`), animations: 'disabled' });
/** Opens the page, and from then on writes down each state of a bar and the words beside it. */
async function start(page, { ready = true } = {}) {
  await page.goto(home);
  if (!ready) return;
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await page.evaluate(() => document.getElementById('welcome')?.hidePopover?.());
  await open(page, 'Split the bill');
}
const watch = (page) => page.evaluate(() => {
  window.seen = [];
  const get = (id) => document.getElementById(id);
  const look = () => {
    for (const [part, status] of [['proof', 'proof-status'], ['whole', 'whole-status']]) {
      const place = get(`${part}-progress`), state = document.body.dataset[part];
      const now = { part, state, says: get(status).textContent, bar: !place.hidden, paused: place.classList.contains('paused'), mb: parseInt(place.querySelector('.count').textContent) || 0 };
      const last = window.seen.findLast((it) => it.part === part);
      if (JSON.stringify(now) !== JSON.stringify(last)) window.seen.push(now);
    }
  };
  window.watcher?.disconnect();
  window.watcher = new MutationObserver(look);
  window.watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
});
const seen = (page, part) => page.evaluate((it) => window.seen.filter(({ part }) => part === it), part);
/** From the first megabyte to the end of the download, the bar was there, and never went back. */
function steady(list) {
  const from = list.findIndex(({ mb }) => mb > 0), to = list.findLastIndex(({ state, mb }) => state === 'load' && mb > 0);
  const during = list.slice(from, to + 1);
  assert(during.length > 5, 'there was something to see');
  assert.deepEqual(during.filter(({ bar }) => !bar), [], 'the bar was always there');
  during.reduce((last, { mb }) => { assert(mb >= last, `the bar went from ${last} back to ${mb}`); return mb; }, 0);
}
const state = (page, wanted, part = 'proof', timeout = 150_000) => page.waitForFunction(([part, wanted]) => wanted.includes(document.body.dataset[part]), [part, [wanted].flat()], { timeout });
const reaches = (page, mb, part = 'proof') => page.waitForFunction(([part, mb]) => parseInt(document.querySelector(`#${part}-progress .count`).textContent) >= mb, [part, mb]);
const says = (page, words, id = 'proof-status') => page.waitForFunction(([id, words]) => document.getElementById(id).textContent === words, [id, words]);
const text = (page, id) => page.locator(`#${id}`).innerText();
const TRYING = 'Connection lost. Trying again…';
const goes = async (context) => { await off(); await context.setOffline(true); };
const back = async (context) => { await on(); await context.setOffline(false); };
/** Gives how many megabytes came more than once. */
const twice = (names, whole) => Math.max(0, sent(names) - whole);

await part('faults', async (page) => {
  await start(page);
  await check('files that fail in four ways, and Prove goes on by itself', async () => {
    // Each file is refused, dropped, or cut in the middle the first time, or comes with a bit that is wrong.
    const once = new Set(), did = { refused: 0, dropped: 0, cut: 0, wrong: 0 };
    let n = 0;
    line.answer = (path, response) => {
      if (!path.endsWith('.zst') || once.has(path)) return false;
      once.add(path);
      const file = join(PAGE, path), way = ['refused', 'dropped', 'cut', ...(did.wrong < 2 ? ['wrong'] : [])][++n % 23 === 0 ? (n / 23 - 1) % 4 : -1];
      if (!way) return false;
      did[way]++;
      if (way === 'refused') response.writeHead(503).end();
      else if (way === 'dropped') response.destroy();
      else {
        const bytes = readFileSync(file);
        response.writeHead(200, { 'Content-Length': bytes.length });
        if (way === 'cut') response.write(bytes.subarray(0, bytes.length >> 1), () => setTimeout(() => response.destroy(), 50));
        else { bytes[bytes.length >> 1] ^= 1; response.end(bytes); }
      }
      return true;
    };
    line.speed = 12e6;
    await watch(page);
    await page.click('#prove');
    await state(page, ['proved', 'failed', 'open']);
    assert.equal(await text(page, 'proof-status'), 'Your code is proved');
    assert(Object.values(did).every((it) => it > 0), JSON.stringify(did));
    return Object.entries(did).map(([way, times]) => `${times} ${way}`).join(', ');
  });
  await check('a file that the site doesn’t have is told at once, and it isn’t called a lost connection', async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await removes(page);
    line.speed = 0;
    let gone = 0;
    const name = chunks[3].name.replace('.zst', '.2.zst');
    line.answer = (path, response) => path.endsWith(name) && !!response.writeHead(404).end() && !!++gone;
    await page.click('#prove');
    await state(page, 'failed', 'proof', 15_000);
    assert.equal(gone, 1);
    assert.equal(await text(page, 'proof-status'), 'The download stopped');
    assert.match(await text(page, 'proof-detail'), /^The site didn’t send one of the files\. \d+ of 141 MB is saved, and Retry goes on from there\.$/);
    line.answer = null;
    await page.click('#proof-retry');
    await state(page, 'proved');
  });
  await check('a crash of the prover isn’t called a lost connection', async () => {
    line.answer = (path, response) => {
      if (!path.endsWith('page-worker.mjs')) return false;
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cross-Origin-Embedder-Policy': 'require-corp' });
      response.end(readFileSync(join(PAGE, path), 'utf8').replace('const handle =', 'throw new WebAssembly.RuntimeError("unreachable"); const handle ='));
      return true;
    };
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#prove');
    await state(page, 'failed');
    assert.equal(await text(page, 'proof-status'), 'The prover stopped working');
    assert.equal(await page.locator('#proof-retry').isVisible(), false);
    assert.match(await page.locator('#proof-words').innerText(), /^The prover’s own words/);
    line.answer = null;
  });
});

async function removes(page) {
  // (a page that was opened again has proved nothing, so Prove begins anew)
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await page.click('#more-button');
  await page.waitForFunction(() => {
    const gone = document.getElementById('removed').textContent.startsWith('Removed');
    if (!gone) document.getElementById('remove-prover').click();
    return gone;
  }, null, { polling: 300 });
  await page.keyboard.press('Escape');
}

await part('cut', async (page, context) => {
  await start(page);
  await check('the line is cut near 40 MB and comes back soon: it goes on by itself', async () => {
    asked = [];
    line.speed = 6e6;
    await watch(page);
    await page.click('#prove');
    await reaches(page, 20);
    await shot(page, 'downloading');
    await reaches(page, 40);
    await goes(context);
    await says(page, TRYING);
    await page.waitForTimeout(3000);
    assert.match(await text(page, 'proof-detail'), /^\d+ of 141 MB is saved, and it goes on from there\.$/);
    assert.equal(await page.locator('#cancel-proof').isVisible(), true);
    await shot(page, 'trying');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'trying-phone');
    await page.setViewportSize({ width: 1440, height: 860 });
    await back(context);
    await says(page, 'Downloading the prover');
    await shot(page, 'back');
    await reaches(page, 60);
  });
  await check('it stays away: “Connection lost” and Retry beside the bar, which stays with what is saved', async () => {
    await goes(context);
    const began = Date.now();
    await state(page, 'failed');
    const took = (Date.now() - began) / 1000;
    assert(took > 20 && took < 45, `${took} s`);
    assert.equal(await text(page, 'proof-status'), 'Connection lost');
    const mb = parseInt(await page.locator('#proof-progress .count').textContent());
    assert.equal(await text(page, 'proof-detail'), `You’re offline. ${mb} of 141 MB is saved, and Retry goes on from there.`);
    assert.equal(await page.locator('#proof-progress').isVisible(), true);
    assert.match(await page.locator('#proof-words').innerText(), /^Technical details/);
    await shot(page, 'lost');
    for (const [width, height] of [[390, 844], [320, 568]]) {
      await page.setViewportSize({ width, height });
      const box = await page.locator('#proof-retry').boundingBox(), dock = await page.locator('#dock').boundingBox();
      assert(box.x >= 0 && box.x + box.width <= width && box.height >= 44 && box.y + box.height <= dock.y, JSON.stringify([box, dock]));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await shot(page, `lost-${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 860 });
    return `after ${took.toFixed(0)} s, ${mb} MB saved`;
  });
  await check('Retry without a connection says so, and stays', async () => {
    const before = await text(page, 'proof-detail');
    await page.click('#proof-retry');
    await page.waitForTimeout(1500);
    assert.equal(await text(page, 'proof-status'), 'Connection lost');
    assert.equal(await text(page, 'proof-detail'), before);
    assert.equal(await page.locator('#proof-retry').isVisible(), true);
  });
  await check('the line is back though the browser says nothing: Retry goes on, and the bar never left or went back', async () => {
    // (the browser thought that it was online all the time, so it can't tell)
    await page.evaluate(() => addEventListener('online', (event) => event.stopImmediatePropagation(), true));
    await back(context);
    await page.waitForTimeout(500);
    if (await page.locator('#proof-retry').isVisible()) await page.click('#proof-retry');
    await reaches(page, 80);
    line.speed = 0;
    await state(page, 'proved');
    steady(await seen(page, 'proof'));
    const more = twice(asked, OWN);
    assert(more < 25, `${more} MB came twice`);
    return `${more.toFixed(1)} MB was asked for twice, in two cuts`;
  });
  await check('the page is closed in the middle: nothing that arrived is lost', async () => {
    await removes(page);
    line.speed = 6e6;
    await page.click('#prove');
    await reaches(page, 40);
    const mb = parseInt(await page.locator('#proof-progress .count').textContent());
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await watch(page);
    await page.click('#prove');
    await page.waitForFunction(() => window.seen.some(({ part, mb }) => part === 'proof' && mb > 0));
    const first = (await seen(page, 'proof')).find((it) => it.mb > 0).mb;
    assert(first >= mb, `from ${mb} to ${first}`);
    return `${mb} MB before, ${first} after`;
  });
  await check('after “Connection lost”, the download goes on by itself once the browser is online', async () => {
    await goes(context);
    await state(page, 'failed');
    await back(context);
    await says(page, 'Downloading the prover');
    line.speed = 0;
    await state(page, 'proved');
    steady(await seen(page, 'proof'));
  });
  await check('Cancel while it tries again: at once, and nothing goes on', async () => {
    await removes(page);
    line.speed = 6e6;
    await page.click('#prove');
    await reaches(page, 10);
    await goes(context);
    await says(page, TRYING);
    await page.click('#cancel-proof');
    await says(page, 'Canceled');
    await back(context);
    await page.waitForTimeout(1500);
    assert.equal(await text(page, 'proof-status'), 'Canceled');
    assert.equal(await page.locator('#proof-progress').isVisible(), false);
  });
  await check('Settings: the same words, bar and Retry', async () => {
    await page.click('#more-button');
    await page.click('#get-prover');
    await page.waitForFunction(() => parseInt(document.querySelector('#offline-progress .count').textContent) > 15);
    await goes(context);
    await says(page, TRYING, 'offline-prove');
    await page.waitForFunction(() => /^Connection lost\. You’re offline\. What’s here is saved, and Retry goes on from there\.$/.test(document.getElementById('offline-note').textContent));
    assert.equal(await text(page, 'get-prover'), 'Retry');
    assert.equal(await page.locator('#offline-progress').isVisible(), true);
    await shot(page, 'settings');
    // The browser says that it's online again, and it goes on.
    await back(context);
    await says(page, 'Downloading', 'offline-prove');
    line.speed = 0;
    await says(page, 'Once the page is saved too', 'offline-prove');
    assert.equal(await page.locator('#get-prover').isVisible(), false);
    assert.equal(await page.locator('#offline-progress').isVisible(), false);
  });
});

await part('slow', async (page) => {
  // A proof takes less than half a minute here, and may take no longer than that.
  await start(page);
  await check('a line so slow that the download takes longer than a proof may: it isn’t stopped', async () => {
    line.speed = 2.2e6;
    await page.click('#prove');
    const began = Date.now();
    await page.waitForFunction(() => document.body.dataset.proof !== 'load', null, { timeout: 200_000 });
    const took = (Date.now() - began) / 1000;
    assert(took > 45, `${took} s`);
    await state(page, ['proved', 'failed']);
    assert.equal(await text(page, 'proof-status'), 'Your code is proved');
    return `${took.toFixed(0)} s for the download, with a limit of 40 s`;
  });
  await check('nor is the library check', async () => {
    line.speed = 2.5e6;
    await page.click('#check-library');
    const began = Date.now();
    await page.waitForFunction(() => document.body.dataset.whole === 'work', null, { timeout: 200_000 });
    const took = (Date.now() - began) / 1000;
    assert(took > 45, `${took} s`);
    await state(page, ['passed', 'failed'], 'whole');
    assert.equal(await text(page, 'whole-status'), 'The library code is proved too');
    return `${took.toFixed(0)} s for the download`;
  });
}, { limit: 40_000 });

await part('slow', async (page) => {
  await start(page);
  await check('a proof that takes too long: it says what was stopped, and what is saved stays', async () => {
    await page.click('#prove');
    await state(page, 'failed');
    assert.match(await page.locator('#pane-proof').innerText(), /The proof took over 8 minutes, so it was stopped\s+This says nothing about your program\. Press Prove to try again, or split it into smaller functions, which are faster to prove\./);
    assert.equal(await page.locator('#proof-retry').isVisible(), false);
    asked = [];
    await page.click('#prove');
    await state(page, ['load', 'work']);
    await state(page, 'failed');
    assert.deepEqual(asked, []);
  });
  await check('a line that says nothing for a while counts as lost, and it asks again', async () => {
    await removes(page);
    line.speed = 6e6;
    await page.click('#prove');
    await reaches(page, 20);
    // From now on no file sends a byte, and those under way stop too.
    const open = [];
    line.answer = (path, response) => path.endsWith('.zst') && !!open.push(response);
    line.speed = 1;
    await says(page, TRYING);
    line.answer = null;
    line.speed = 0;
    line.free = 0;
    for (const response of open) response.destroy();
    await page.waitForFunction(() => document.body.dataset.proof === 'work', null, { timeout: 60_000 });
  });
}, { limit: 2000 });

await part('code', async (page) => {
  let left = 0, gone = '';
  const loses = (name, times) => { [gone, left] = [name, times]; };
  line.answer = (path, response) => gone && path.endsWith(gone) && left-- > 0 && !!response.writeHead(503).end();
  loses('rattle.mjs', 2);
  await check('the compiler’s own download breaks twice, and goes on by itself', async () => {
    await start(page, { ready: false });
    await says(page, TRYING, 'status');
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    // One of its big files is cut in the middle.
    let cut = 0;
    const before = line.answer;
    line.answer = (path, response) => {
      if (cut || !/library\.pack\.gz$/.test(path)) return false;
      cut++;
      const file = join(PAGE, path);
      response.writeHead(200, { 'Content-Length': statSync(file).size, 'Cross-Origin-Embedder-Policy': 'require-corp' });
      createReadStream(file, { end: 1e6 }).on('data', (part) => response.write(part)).on('end', () => setTimeout(() => response.destroy(), 200));
      return true;
    };
    await page.reload();
    await says(page, TRYING, 'status');
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(cut, 1);
    line.answer = before;
  });
  await check('the compiler doesn’t come: Retry, which works', async () => {
    loses('rattle.mjs', 1000);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'unavailable');
    assert.match(await text(page, 'pane-output'), /The compiler didn’t load\s+Check your connection, then press Retry\. Your code is still here\.\s+Retry/);
    left = 0;
    await page.click('#retry');
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
  });
  await check('each file of the prover’s own code fails twice, and Prove goes on by itself', async () => {
    for (const name of ['page.mjs', 'prover.json', 'page-worker.mjs', 'zstddec.mjs']) {
      // (the page gets the first two as it opens, so Prove finds that under way)
      loses(name, 3);
      await start(page);
      await page.click('#prove');
      // (while other files still arrive, nobody needs to hear of one that is asked for again)
      if (name !== 'zstddec.mjs') await says(page, TRYING);
      await page.waitForFunction(() => parseInt(document.querySelector('#proof-progress .count').textContent) > 0 || document.body.dataset.proof === 'work', null, { timeout: 30_000 });
      assert(left < 3, `${name} was asked for`);
      await page.click('#cancel-proof');
      await says(page, 'Canceled');
    }
    // Nor does Cancel wait for them.
    loses('page.mjs', 1000);
    await start(page);
    await page.click('#prove');
    await says(page, TRYING);
    await page.click('#cancel-proof');
    await page.waitForFunction(() => document.getElementById('proof-status').textContent === 'Canceled', null, { timeout: 1000 });
  });
  await check('the worker’s code never comes, as on the MacBook: “Connection lost”, not a prover that stopped working', async () => {
    await start(page);
    loses('page-worker.mjs', 1000);
    await page.click('#prove');
    await state(page, 'failed');
    assert.equal(await text(page, 'proof-status'), 'Connection lost');
    assert.match(await text(page, 'proof-detail'), /(is saved, and Retry goes on from there|Press Retry once you’re connected)\.$/);
    left = 0;
    await page.click('#proof-retry');
    await state(page, 'proved');
  });
});

await part('library', async (page, context) => {
  await start(page);
  await page.click('#prove');
  await state(page, 'proved');
  await check('the library’s download: cut near 40 MB, given up, and Retry goes on with the library alone', async () => {
    asked = [];
    line.speed = 6e6;
    await watch(page);
    await page.click('#check-library');
    await reaches(page, 40, 'whole');
    await goes(context);
    await says(page, TRYING, 'whole-status');
    await page.waitForTimeout(1500);
    await shot(page, 'library-trying');
    await state(page, 'failed', 'whole');
    assert.equal(await text(page, 'whole-status'), 'Connection lost');
    const mb = parseInt(await page.locator('#whole-progress .count').textContent());
    assert.equal(await text(page, 'whole-detail'), `You’re offline. ${mb} of 149 MB is saved, and Retry goes on from there. Your code is still proved.`);
    assert.equal(await page.locator('#whole-progress').isVisible(), true);
    assert.equal(await page.locator('#check-library').isVisible(), false, 'one button for it is enough');
    assert.equal(await page.evaluate(() => document.body.dataset.proof), 'proved');
    await shot(page, 'library-lost');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#whole-retry').scrollIntoViewIfNeeded();
    await shot(page, 'library-lost-phone');
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.evaluate(() => { document.getElementById('whole-retry').addEventListener('click', () => { window.own = document.body.dataset.proof; }); });
    await back(context);
    await page.waitForTimeout(200);
    if (await page.locator('#whole-retry').isVisible()) await page.click('#whole-retry');
    line.speed = 0;
    await state(page, ['passed', 'failed'], 'whole');
    assert.equal(await text(page, 'whole-status'), 'The library code is proved too');
    const list = await seen(page, 'whole');
    steady(list);
    assert.deepEqual((await seen(page, 'proof')).filter((it) => it.state !== 'proved'), [], 'the code wasn’t proved again');
    const more = twice(asked, MORE);
    assert(more < 14, `${more} MB came twice`);
    return `${mb} MB saved, ${more.toFixed(1)} MB was asked for twice`;
  });
});

console.log(`${passed} passed, ${failed} failed`);
server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
