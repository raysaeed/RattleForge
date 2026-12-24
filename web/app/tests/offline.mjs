// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Uses the built page with its site gone, and moves from one version to the next, in a real Chrome or Chromium.
//
//   CHROME=path/to/chrome node tests/offline.mjs [SCREENSHOT_DIR]
//
// PART=use, PART=prove, PART=update, PART=button or PART=cleared runs one part, so that they can run side by side.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PAGE, open, serve, write } from './browser.mjs';

const executablePath = process.env.CHROME;
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), 'rattleforge-offline-'));
let passed = 0;
let failed = 0;

async function check(name, job) {
  const began = Date.now();
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''} [${((Date.now() - began) / 1000).toFixed(1)} s]`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  }
}

/** A site, and a browser with a profile of its own on the disk. */
async function part(name, job) {
  if (process.env.PART && process.env.PART !== name) return;
  const requests = [];
  let folder = PAGE;
  const site = await serve((path, status, { method, url, headers }) => requests.push({ path, status, method, url, body: 'content-length' in headers || 'transfer-encoding' in headers }), () => folder);
  const profile = join(temporary, name);
  const netLogs = [];
  let context;
  const it = {
    requests, home: site.home, problems: [],
    use: (next) => { folder = next; },
    async start() {
      netLogs.push(join(temporary, `${name}-${netLogs.length}.json`));
      context = await chromium.launchPersistentContext(profile, {
        executablePath, viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'],
        args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `--log-net-log=${netLogs.at(-1)}`],
      });
      it.context = context;
      return it.tab();
    },
    async tab() {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (error) => it.problems.push(String(error)));
      await it.visit(page);
      return page;
    },
    async visit(page) {
      await page.goto(site.home);
      await isReady(page);
    },
    stop: () => context.close(),
    /** The site is gone, and the browser knows that it has no network. */
    async off() { await site.off(); await context.setOffline(true); },
    async on() { await site.on(); await context.setOffline(false); },
    /** Every address that any part of the browser asked for since it started. Call it after `stop`. */
    addresses: () => [...new Set([...netLogs.map((path) => readFileSync(path, 'utf8')).join('\n').matchAll(/"url":"([^"]+)"/g)].map(([, url]) => url))],
  };
  await job(it);
  await context.close().catch(() => {});
  site.server.close();
  site.server.closeAllConnections();
}

const isReady = (page) => page.waitForFunction(() => document.body.dataset.state === 'ready', null, { timeout: 20000 });
const isKept = (page) => page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Works offline', null, { timeout: 20000 });
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const version = (page) => page.evaluate(() => document.querySelector('meta[name=version]').content);
const text = (page, id) => page.locator(`#${id}`).textContent();
async function run(page) {
  await page.click('#run');
  await page.waitForFunction(() => ['finished', 'crashed', 'errors', 'failed'].includes(document.body.dataset.state), null, { timeout: 30000 });
  return text(page, 'output');
}
/** Waits until nothing is proved any more, the library code included. */
const proofEnds = (page) => page.waitForFunction(() => !document.getElementById('prove').hidden, null, { timeout: 240000 });
const whole = (page) => page.evaluate(() => document.body.dataset.whole);
async function prove(page) {
  await page.click('#prove');
  await proofEnds(page);
  return page.evaluate(() => document.body.dataset.proof);
}
const menu = async (page) => { await page.click('#more-button'); await page.waitForFunction(() => /\w/.test(document.getElementById('offline-prove').textContent)); };
/** What the menu says of the prover: one row for Prove, and one for the check of the library code. */
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('#offline-prove, #offline-library')].filter((one) => !one.hidden).map((one) => one.textContent).join(' | '));
const untilRows = (page, wanted, timeout = 90000) => page.waitForFunction((source) => [...document.querySelectorAll('#offline-prove, #offline-library')].filter((one) => !one.hidden)
  .every((one) => new RegExp(source).test(one.textContent)), wanted.source, { timeout });
const close = (page) => page.keyboard.press('Escape');
const HELLO = '#![dialect(Rust)]\n\nfn main() {\n    println!("written offline");\n}\n';

const nothingSent = (it) => check('the browser’s own network log: only this site was asked, only for its files, and nothing was sent', () => {
  const all = it.addresses();
  assert(all.includes(`${it.home}sw.js`), 'the log has nothing in it');
  // (Chrome itself may ask Google for a few things as it starts, whatever page is open)
  const others = all.filter((url) => /^(https?|wss?):/.test(url) && !url.startsWith(it.home));
  assert.deepEqual(others.filter((url) => !/^https:\/\/([\w-]+\.)*(google|googleapis|gvt1|gstatic)\.com[:/]/.test(url)), []);
  assert.deepEqual(it.requests.filter(({ method, url, body }) => method !== 'GET' || body || url.includes('?')), []);
  return `${it.requests.length} requests, all plain GETs. ${others.length ? `The browser’s own: ${[...new Set(others.map((url) => new URL(url).host))].join(', ')}` : 'None elsewhere, not even the browser’s own'}`;
});

await part('use', async (it) => {
  let page = await it.start();
  await check('a first visit saves the page, and downloads each file once', async () => {
    assert.match(await text(page, 'offline-run'), /Being saved|Works offline/);
    await isKept(page);
    const got = it.requests.filter(({ status }) => status === 200).map(({ path }) => path);
    const twice = got.filter((path, at) => path.endsWith('.gz') && got.indexOf(path) !== at);
    assert.deepEqual(twice, []);
    assert.deepEqual(it.requests.filter(({ path }) => path.endsWith('.zst')), []);
    const { size, isolated } = await page.evaluate(async () => ({ size: (await navigator.storage.estimate()).usage, isolated: crossOriginIsolated }));
    assert(isolated);
    return `${(size / 1e6).toFixed(1)} MB of storage`;
  });
  await check('the browser finds an app that it can install', async () => {
    const session = await it.context.newCDPSession(page);
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
    const { errors, manifest } = await session.send('Page.getAppManifest');
    assert.deepEqual(errors, []);
    assert.equal(manifest?.name ?? 'RattleForge', 'RattleForge');
    assert.deepEqual(installabilityErrors, []);
  });
  await it.off();
  await check('the same page runs programs once the site is gone', async () => {
    assert.match(await run(page), /Halfway from 10 to 20/);
  });
  await check('it opens without the site, with its isolation, and edits and runs', async () => {
    await page.reload();
    await isReady(page);
    assert(await page.evaluate(() => crossOriginIsolated));
    await isKept(page);
    await page.click('#programs-button');
    await page.click('#new-program');
    await write(page, HELLO);
    assert.equal(await run(page), 'written offline\n');
    await write(page, HELLO.replace('println!', 'printn!'));
    await run(page);
    assert.match(await page.locator('#mistakes').innerText(), /Line 4/);
    await write(page, HELLO);
  });
  await check('Prove says plainly that it isn’t there yet', async () => {
    await open(page, 'Halfway');
    assert.equal(await prove(page), 'failed');
    assert.match(await page.locator('#pane-proof').innerText(), /Connection lost\s+0 of 141 MB\s+(?:You’re offline\. )?Press Retry once you’re connected\.\s+Retry/);
    await shot(page, 'offline-no-prover');
    await menu(page);
    await untilRows(page, /^Needs \d+ MB, takes 1\.[38] GB$/);
    assert(await page.locator('#get-prover').isVisible());
    await shot(page, 'menu-no-prover');
    await close(page);
  });
  await check('the licenses and the privacy page open too, by either address', async () => {
    for (const [name, heading] of [['licenses', 'Licenses'], ['privacy', 'Privacy']]) {
      for (const path of [`${name}.html`, name]) {
        await page.goto(it.home + path);
        assert.equal(await page.locator('h1').first().textContent(), heading);
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)', 'its style is there');
      }
    }
  });
  await check('the browser itself starts anew without the site, and has the program', async () => {
    await it.stop();
    page = await it.start().catch(async () => { throw new Error('it didn’t open'); });
    await open(page, 'My program');
    assert.equal(await run(page), 'written offline\n');
  });
  await it.stop();
  await nothingSent(it);
});

await part('prove', async (it) => {
  let page = await it.start();
  await isKept(page);
  await check('a proof that starts while Prove is made ready, and the other way round', async () => {
    await open(page, 'Split the bill');
    await menu(page);
    await page.click('#get-prover');
    await page.waitForFunction(() => /^\d+ of 141 MB$/.test(document.querySelector('#offline-progress .count').textContent), null, { timeout: 60000 });
    await close(page);
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.proof === 'work', null, { timeout: 90000 });
    await menu(page);
    // (as it opens, it looks at what is here by now, and the button goes if that is everything)
    await page.waitForTimeout(500);
    if (await page.locator('#get-prover').isVisible()) {
      await page.click('#get-prover');
      assert.match(await text(page, 'offline-note'), /A proof is using the prover/);
    }
    await proofEnds(page);
    assert.deepEqual([await page.evaluate(() => document.body.dataset.proof), await whole(page)], ['proved', 'none'], await page.locator('#pane-proof').innerText());
    if (!await page.locator('#more').isVisible()) await menu(page);
    await page.click('#remove-prover');
    await untilRows(page, /^Needs/);
    await close(page);
  });
  await check('Prove is made ready from the menu, with a break in between, and proves nothing', async () => {
    await open(page, 'Maze');
    await menu(page);
    await page.click('#get-prover');
    await page.waitForFunction(() => Number(/^(\d+) of 141 MB$/.exec(document.querySelector('#offline-progress .count').textContent)?.[1]) > 30, null, { timeout: 60000 });
    assert.equal(await text(page, 'offline-prove'), 'Downloading');
    assert(await page.locator('#offline-progress .bar').isVisible());
    await shot(page, 'menu-getting');
    await page.click('#stop-prover');
    await page.waitForFunction(() => /is here$/.test(document.getElementById('offline-prove').textContent));
    assert.equal(await page.locator('#offline-progress').isVisible(), false);
    const said = await rows(page);
    assert.match(said, /^\d+ of 141 MB is here \| Needs 149 MB, takes 1\.8 GB$/);
    await page.locator('#remove-prover').waitFor(); // (a part of it can be removed too)
    assert.equal(await text(page, 'removed'), '', 'that was about the last one');
    const before = it.requests.filter(({ path }) => path.endsWith('.zst')).length;
    await page.click('#get-prover');
    await untilRows(page, /^(Works offline|Needs 149 MB, takes 1\.8 GB)$/);
    assert(!await page.locator('#get-prover').isVisible());
    assert(await page.locator('#get-library').isVisible(), 'the library code is a choice of its own');
    assert.equal(await page.evaluate(() => document.body.dataset.proof), 'idle');
    const all = it.requests.filter(({ path }) => path.endsWith('.zst')).length;
    await shot(page, 'menu-prove-ready');
    await close(page);
    await open(page, 'Split the bill');
    const size = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
    return `“${said}”, then ${all - before} pieces. ${(size / 1e9).toFixed(2)} GB of storage`;
  });
  await it.off();
  await it.stop();
  page = await it.start();
  await check('a right program is proved without the site, and the library code needs its own files', async () => {
    assert.equal(await prove(page), 'proved', await page.locator('#pane-proof').innerText());
    assert.equal(await whole(page), 'none');
    assert.doesNotMatch(await page.locator('#pane-proof').innerText(), /couldn’t be downloaded|Check your connection/);
    await shot(page, 'proved-offline');
    await page.click('#check-library');
    await proofEnds(page);
    assert.deepEqual([await page.evaluate(() => document.body.dataset.proof), await whole(page)], ['proved', 'failed']);
    assert.match(await page.locator('#whole').innerText(), /Connection lost\s+0 of 149 MB\s+(?:You’re offline\. )?Press Retry once you’re connected\. Your code is still proved\.\s+Retry/);
    assert(await page.locator('#whole-retry').isVisible());
    await shot(page, 'library-offline');
  });
  await it.on();
  await check('the library code is made ready from the menu, on top of what is here', async () => {
    const had = it.requests.filter(({ path }) => path.endsWith('.zst')).length;
    await menu(page);
    await page.click('#get-library');
    await page.waitForFunction(() => Number(/^(\d+) of 149 MB$/.exec(document.querySelector('#offline-progress .count').textContent)?.[1]) > 20, null, { timeout: 60000 });
    assert.equal(await text(page, 'offline-prove'), 'Works offline');
    await untilRows(page, /^Works offline$/);
    assert(!await page.locator('#get-library').isVisible());
    assert(await page.locator('#remove-prover').isVisible());
    await shot(page, 'menu-ready');
    await close(page);
    const size = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
    return `${it.requests.filter(({ path }) => path.endsWith('.zst')).length - had} pieces. ${(size / 1e9).toFixed(2)} GB of storage`;
  });
  await it.off();
  await check('then that works without the site too', async () => {
    await page.reload();
    await isReady(page);
    assert.equal(await prove(page), 'proved', await page.locator('#pane-proof').innerText());
    await page.click('#check-library');
    await proofEnds(page);
    assert.equal(await whole(page), 'passed', await page.locator('#pane-proof').innerText());
    await shot(page, 'library-proved-offline');
  });
  await check('a wrong one is refused', async () => {
    await open(page, 'Halfway');
    assert.equal(await prove(page), 'open');
    assert.match(await page.locator('#pane-proof').innerText(), /This addition could crash/);
  });
  await check('removing the prover frees its space, and the menu says so', async () => {
    await menu(page);
    await untilRows(page, /^Works offline$/);
    await page.click('#remove-prover');
    await untilRows(page, /^Needs/);
    await close(page);
    const size = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
    assert(size < 50e6, `${size} bytes left`);
    assert.equal(await run(page).then((it) => /Halfway/.test(it)), true);
    return `${(size / 1e6).toFixed(1)} MB left`;
  });
  await it.stop();
  await nothingSent(it);
});

/** Another build of the same page: `change` edits a copy of it, and then its list is made anew. */
function build(name, change) {
  const folder = join(temporary, name);
  cpSync(PAGE, folder, { recursive: true, preserveTimestamps: true, filter: (path) => !path.endsWith('.zst') });
  const pieces = 'engine/prover-wasm/dist';
  for (const piece of readdirSync(join(PAGE, pieces)).filter((name) => name.endsWith('.zst'))) {
    try { linkSync(join(PAGE, pieces, piece), join(folder, pieces, piece)); } catch { cpSync(join(PAGE, pieces, piece), join(folder, pieces, piece)); }
  }
  change(folder);
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/offline.mjs', import.meta.url)), folder]);
  return folder;
}
const marked = (mark) => (folder) => {
  // The page and its engine both say which build they are, so that a mix would show.
  writeFileSync(join(folder, 'index.html'), readFileSync(join(folder, 'index.html'), 'utf8').replace(/<html [^>]*>/, `<html lang="en" data-build="${mark}">`));
  appendFileSync(join(folder, 'engine/browser-run/rattle.mjs'), `\nglobalThis.engineBuild = '${mark}';\n`);
};
const builds = (page) => page.evaluate(() => `${document.documentElement.dataset.build} ${globalThis.engineBuild}`);
const offered = (page) => page.waitForSelector('#update', { state: 'visible', timeout: 20000 });
const isBuild = (page, mark) => page.waitForFunction((wanted) => document.documentElement?.dataset.build === wanted && document.body?.dataset.state === 'ready', mark, { timeout: 20000 });

await part('update', async (it) => {
  const [one, two, three, four] = ['one', 'two', 'three', 'four'].map((name) => build(name, marked(name)));
  const five = build('five', (folder) => { marked('five')(folder); writeFileSync(join(folder, 'engine/prover-wasm/dist/prover-another.zst'), 'x'); });
  it.use(one);
  let page = await it.start();
  await isKept(page);
  await page.click('#programs-button');
  await page.click('#new-program');
  await write(page, HELLO);
  await page.waitForTimeout(500);

  await check('a newer version is offered, and until then all is of the older one', async () => {
    it.use(two);
    await page.reload();
    await isReady(page);
    assert.equal(await builds(page), 'one one');
    await offered(page);
    await shot(page, 'update');
    assert.equal(await run(page), 'written offline\n');
    assert.equal(await builds(page), 'one one');
  });
  await check('it waits while another tab uses the older one', async () => {
    const other = await it.context.newPage();
    await other.goto(it.home);
    await isReady(other);
    assert.equal(await builds(other), 'one one');
    await page.click('#update .go');
    await page.waitForFunction(() => /Close RattleForge’s other tabs/.test(document.getElementById('update').textContent));
    assert.equal(await builds(page), 'one one');
    await other.close();
  });
  await check('Update brings all of it, and keeps the program', async () => {
    await page.click('#update .go');
    await isBuild(page, 'two');
    assert.equal(await builds(page), 'two two');
    assert.equal(await text(page, 'title'), 'My program');
    assert.equal(await run(page), 'written offline\n');
    await isKept(page);
    assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1);
  });
  await check('one that came last time takes over by itself as the page opens', async () => {
    it.use(three);
    await page.reload();
    await offered(page);
    assert.equal(await builds(page), 'two two');
    await page.reload();
    await isBuild(page, 'three');
    assert.equal(await builds(page), 'three three');
  });
  await check('an update that arrives broken changes nothing', async () => {
    const broken = join(temporary, 'broken');
    cpSync(four, broken, { recursive: true });
    appendFileSync(join(broken, 'engine/browser-run/compile-worker.mjs'), '\n// not what the list says\n');
    it.use(broken);
    await page.reload();
    await isReady(page);
    await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration()).installing);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#update').isVisible(), false);
    await it.off();
    await page.reload();
    await isReady(page);
    assert.equal(await builds(page), 'three three');
    assert.equal(await run(page), 'written offline\n');
    await it.on();
  });
  await check('an update that needs another prover says so, and doesn’t take over by itself', async () => {
    await page.evaluate(() => localStorage.setItem('rattleforge.prover', document.querySelector('meta[name=version]').dataset.packs));
    it.use(five);
    await page.reload();
    await offered(page);
    await page.reload();
    await isReady(page);
    await offered(page);
    assert.equal(await builds(page), 'three three');
    assert.match(await text(page, 'update'), /Prove has to download its files again/);
    await page.click('#update .go');
    await isBuild(page, 'five');
  });
  await check('a reload that goes round the worker (Ctrl+Shift+R) lands on one version too', async () => {
    it.use(one);
    const session = await it.context.newCDPSession(page);
    await session.send('Page.reload', { ignoreCache: true });
    await isBuild(page, 'one');
    await isKept(page);
    assert.equal(await builds(page), 'one one');
    assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1);
    await it.off();
    await page.reload();
    await isReady(page);
    assert.equal(await run(page), 'written offline\n');
    await it.on();
  });
});

await part('button', async (it) => {
  const [one, two, three, four] = ['one', 'two', 'three', 'four'].map((name) => build(`button-${name}`, marked(name)));
  const five = build('button-five', (folder) => { marked('five')(folder); writeFileSync(join(folder, 'engine/prover-wasm/dist/prover-another.zst'), 'x'); });
  it.use(one);
  let page = await it.start();
  await isKept(page);
  const about = (page) => page.evaluate(() => document.getElementById('about-page').showPopover());
  const says = (page, wanted) => page.waitForFunction((words) => document.getElementById('update-said').textContent === words, wanted, { timeout: 20000 });
  const buttons = (page) => page.evaluate(() => ['check-update', 'update-now', 'update'].filter((id) => !document.getElementById(id).hidden).join(' '));
  const NEWEST = 'You have the newest version.', READY = 'A newer version is ready.';
  /** Looks for a newer version from the keyboard, and the focus is on what comes next. */
  async function look(page, wanted) {
    if (!await page.locator('#about-page').isVisible()) await about(page);
    await page.focus('#check-update');
    await page.keyboard.press('Enter');
    await says(page, wanted);
    const next = wanted.startsWith(READY) ? 'update-now' : 'check-update';
    await page.waitForFunction((id) => document.activeElement.id === id, next, { timeout: 5000 }).catch(() => assert.fail(`the focus isn’t on ${next}`));
  }

  await check('the newest version already: it says so, and asked the site only for its list', async () => {
    await about(page);
    assert.match(await page.locator('#version').innerText(), /^Version \d+\.\d+\.\d+ \(beta\)\s+Build [0-9a-f]{7,}\+?, \w+ \d+, \d{4}\s+Check for updates$/);
    it.requests.length = 0;
    await look(page, NEWEST);
    assert.equal(await buttons(page), 'check-update');
    assert.deepEqual(it.requests.map(({ path }) => path), ['/sw.js']);
    await shot(page, 'update-newest');
    // Opened again, it doesn't still claim so.
    await close(page);
    await about(page);
    assert.equal(await text(page, 'update-said'), '');
  });
  await check('offline, a site that is gone, and the sign-in page of a public network: calm words', async () => {
    await it.off();
    await look(page, 'You’re offline. Connect, then try again.');
    await shot(page, 'update-offline');
    await it.context.setOffline(false);
    await look(page, 'The site didn’t answer. Check your connection, then try again.');
    await it.on();
    const portal = join(temporary, 'button-portal');
    mkdirSync(portal);
    for (const path of ['index.html', 'sw.js']) writeFileSync(join(portal, path), '<!doctype html><p>Sign in to the network</p>');
    it.use(portal);
    await look(page, 'The site didn’t answer. Check your connection, then try again.');
    it.use(one);
    await look(page, NEWEST);
    await close(page);
  });
  await check('a newer one that arrives broken changes nothing', async () => {
    const broken = join(temporary, 'button-broken');
    cpSync(two, broken, { recursive: true });
    appendFileSync(join(broken, 'engine/browser-run/compile-worker.mjs'), '\n// not what the list says\n');
    it.use(broken);
    await look(page, 'The newer version didn’t arrive whole. Try again in a few minutes.');
    assert.equal(await buttons(page), 'check-update');
    await close(page);
    await page.reload();
    await isReady(page);
    assert.equal(await builds(page), 'one one');
  });
  await check('a newer one: Update now waits for another tab, then brings all of it, and keeps what was just typed', async () => {
    it.use(two);
    await page.click('#programs-button');
    await page.click('#new-program');
    const other = await it.context.newPage();
    await other.goto(it.home);
    await isReady(other);
    await look(page, READY);
    assert.equal(await buttons(page), 'update-now', 'said once, not at the foot of the page too');
    await shot(page, 'update-ready');
    await page.keyboard.press('Enter');
    await says(page, 'Close RattleForge’s other tabs, then press Update now.');
    assert.equal(await builds(page), 'one one');
    await shot(page, 'update-tabs');
    await other.close();
    await close(page);
    await write(page, HELLO);
    // (typed less than a moment ago, so it isn't saved yet)
    await page.evaluate(() => { document.getElementById('about-page').showPopover(); document.getElementById('update-now').click(); });
    await isBuild(page, 'two');
    assert.equal(await builds(page), 'two two');
    assert.equal(await run(page), 'written offline\n');
    await isKept(page);
    assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1);
    await look(page, NEWEST);
    await close(page);
  });
  await check('with the prover here, an update downloads none of it again, and Prove still works', async () => {
    await menu(page);
    await page.click('#get-prover');
    await page.waitForFunction(() => document.getElementById('offline-prove').textContent === 'Works offline', null, { timeout: 120000 });
    await close(page);
    await open(page, 'Halfway');
    it.requests.length = 0;
    it.use(three);
    await look(page, READY);
    // A program that runs isn't stopped without a word.
    await close(page);
    await write(page, '#![dialect(Rust)]\n\nfn main() {\n    let mut n: u32 = 0;\n    loop { n = n.wrapping_add(1); if n == 0 { println!("round"); } }\n}\n');
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'run', null, { timeout: 30000 });
    await about(page);
    await page.click('#update-now');
    await says(page, 'Your program is running, and updating stops it. Press Update now again to go on.');
    assert.equal(await builds(page), 'two two');
    await page.click('#update-now');
    await isBuild(page, 'three');
    assert.equal(await builds(page), 'three three');
    await open(page, 'Split the bill');
    assert.equal(await prove(page), 'proved');
    assert.deepEqual(it.requests.filter(({ path }) => path.endsWith('.zst')), []);
  });
  await check('while a proof runs it says so first, and one that needs another prover says that too', async () => {
    it.use(five);
    await look(page, `${READY} Prove has to download its files again after it.`);
    await close(page);
    await page.click('.cm-content');
    await page.keyboard.type(' ');
    await page.click('#prove');
    await page.waitForSelector('#prove', { state: 'hidden' });
    await about(page);
    await page.click('#update-now');
    await says(page, 'A proof is running, and updating stops it. Press Update now again to go on.');
    await shot(page, 'update-proof');
    await close(page);
    await proofEnds(page);
    await about(page);
    await page.click('#update-now');
    await isBuild(page, 'five');
    assert.equal(await builds(page), 'five five');
  });
  await check('closed while it looks: the newer version is offered at the foot of the page', async () => {
    it.use(four);
    await about(page);
    await page.evaluate(() => { document.getElementById('check-update').click(); document.getElementById('about-page').hidePopover(); });
    await offered(page);
    await about(page);
    await says(page, READY);
    assert.equal(await buttons(page), 'update-now');
    await page.click('#update-now');
    await isBuild(page, 'four');
  });
  await check('code that the browser can’t save isn’t given up without a word', async () => {
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
    await write(page, HELLO);
    await page.waitForTimeout(500);
    it.use(three);
    await about(page);
    await page.click('#check-update');
    await page.waitForSelector('#update-now', { state: 'visible', timeout: 20000 });
    await page.click('#update-now');
    await says(page, 'Your browser isn’t saving your code. Save it to a file first. Press Update now again to go on.');
    assert.equal(await builds(page), 'four four');
  });
});

await part('cleared', async (it) => {
  const [one, two] = ['one', 'two'].map((name) => build(`cleared-${name}`, marked(name)));
  it.use(one);
  const page = await it.start();
  await isKept(page);
  const lose = (end) => page.evaluate(async (wanted) => {
    const cache = await caches.open((await caches.keys())[0]);
    for (const request of await cache.keys()) if (new URL(request.url).pathname.endsWith(wanted)) await cache.delete(request);
  }, end);
  await check('a lost file is told of offline, and comes back by itself online', async () => {
    await lose('/licenses.html');
    await it.off();
    await page.reload();
    await isReady(page);
    await page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Some files are gone');
    assert.match(await text(page, 'offline-note'), /Open this page once with internet/);
    await it.on();
    await page.reload();
    await isKept(page);
  });
  await check('a lost compiler offline: plain words', async () => {
    await lose('/library.pack.gz');
    await it.off();
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'unavailable');
    assert.match(await page.locator('#pane-output').innerText(), /The compiler didn’t load\s+Check your connection, then press Retry\. Your code is still here/);
    await it.on();
    await page.reload();
    await isReady(page);
    await isKept(page);
  });
  await check('a lost file, where a public network’s sign-in page answers everything: nothing is given up', async () => {
    await lose('/licenses.html');
    const portal = join(temporary, 'portal');
    for (const path of ['', 'engine/browser-run/dist/', 'engine/prover-wasm/dist/']) mkdirSync(join(portal, path), { recursive: true });
    for (const path of ['index.html', 'licenses.html', 'sw.js']) writeFileSync(join(portal, path), '<!doctype html><p>Sign in to the network</p>');
    it.use(portal);
    await page.reload();
    await isReady(page);
    await page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Some files are gone');
    assert.equal(await builds(page), 'one one');
    assert.match(await run(page), /Halfway from 10 to 20/);
    it.use(one);
    await page.reload();
    await isKept(page);
  });
  await check('a lost file, where the site has a newer version by now: no mix', async () => {
    await lose('/rattle.mjs');
    it.use(two);
    await page.reload();
    await isBuild(page, 'two');
    assert.equal(await builds(page), 'two two');
    await isKept(page);
  });
  await check('everything cleared: it starts over, and the prover’s half-lost files do too', async () => {
    await menu(page);
    await page.click('#get-prover');
    await untilRows(page, /^(Works offline|Needs 149 MB, takes 1\.8 GB)$/);
    // Only the long file goes, and the count of its pieces stays.
    await page.reload();
    await isReady(page);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) if (!name.endsWith('.count')) await root.removeEntry(name);
    });
    await menu(page);
    await untilRows(page, /^Needs/);
    await close(page);
    await open(page, 'Split the bill');
    assert.equal(await prove(page), 'proved', await page.locator('#pane-proof').innerText());
    const session = await it.context.newCDPSession(page);
    await session.send('Storage.clearDataForOrigin', { origin: it.home.slice(0, -1), storageTypes: 'all' });
    await it.visit(page);
    await isKept(page);
  });
});

rmSync(temporary, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
