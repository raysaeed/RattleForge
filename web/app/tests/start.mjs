// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Opens the built page when some of the files that it starts with don't come (src/guard.js), in a real Chrome or Chromium.
//
//   CHROME=path/to/chrome node tests/start.mjs [SCREENSHOT_DIR]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PAGE, serve, write } from './browser.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), 'rattleforge-'));
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
let passed = 0;
let failed = 0;
async function check(name, job) {
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.stack}`);
  }
}

/** A site like dist/, without the prover's packed files, which nothing here needs. `list` writes sw.js anew. */
function site(name, change = () => {}, list = true) {
  const folder = join(temporary, name);
  cpSync(PAGE, folder, { recursive: true, filter: (path) => !path.endsWith('.zst') });
  change(folder);
  if (list) execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/offline.mjs', import.meta.url)), folder]);
  return folder;
}
const script = readdirSync(join(PAGE, 'assets')).find((name) => /^index-.*\.js$/.test(name));
const style = readdirSync(join(PAGE, 'assets')).find((name) => /^index-.*\.css$/.test(name));
/** A build of other code: its script has another name, as Vite gives it, and all of it says which build it is. */
const version = (mark) => (folder) => {
  const name = `index-${mark}.js`;
  renameSync(join(folder, 'assets', script), join(folder, 'assets', name));
  const page = join(folder, 'index.html');
  writeFileSync(page, readFileSync(page, 'utf8').replace(script, name).replace(/<html [^>]*>/, `<html lang="en" data-build="${mark}">`));
  appendFileSync(join(folder, 'engine/browser-run/rattle.mjs'), `\nglobalThis.engineBuild = '${mark}';\n`);
};
const one = site('one', version('one'));
const two = site('two', version('two'));
/** What a visitor gets while version two reaches the servers: its page, and the rest from a server that still has one. */
const half = site('half', (folder) => { rmSync(folder, { recursive: true }); cpSync(one, folder, { recursive: true }); cpSync(join(two, 'index.html'), join(folder, 'index.html')); }, false);

let folder = two;
/** Called with each request's path, before the next one is answered. */
let asked = () => {};
const requests = [];
const { server, home } = await serve((path, status) => { requests.push([path, status]); asked(path, status); }, () => folder);
const opened = () => requests.filter(([path]) => path === '/').length;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] });

const ready = (page) => page.waitForFunction(() => document.body?.dataset.state === 'ready' && !document.getElementById('no-start'), null, { timeout: 20000 });
const message = async (page, wanted) => {
  await page.waitForFunction((it) => document.querySelector('#no-start p')?.textContent === it, wanted, { timeout: 15000 });
  return page.locator('#no-start').innerText();
};
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const settled = (page) => page.waitForTimeout(4000); // more than the page waits before it reloads
/** Opens the page in a context of its own. `init` runs in it first, and `before` gets the page before it goes anywhere. */
async function visit(options, job) {
  const { init, before, files = two, workers = 'block', hash = '', ...settings } = options;
  folder = files;
  asked = options.asked ?? (() => {});
  delete settings.asked;
  requests.length = 0;
  const context = await browser.newContext({ serviceWorkers: workers, permissions: ['clipboard-read', 'clipboard-write'], ...settings });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (init) await page.addInitScript(init);
  await before?.(page, context);
  await page.goto(home + hash, { waitUntil: 'commit' });
  try { return await job(page, context); } finally { asked = () => {}; await context.close(); }
}

await check('nothing is missing: no message, no reload, and the page’s policy lets the guard run', () => visit({}, async (page) => {
  const refused = [];
  page.on('console', (it) => { if (/Content.Security/i.test(it.text())) refused.push(it.text()); });
  await ready(page);
  await settled(page);
  assert.equal(opened(), 1);
  assert.deepEqual(refused, []);
  assert.equal(await page.evaluate(() => document.body.hasAttribute('inert')), false);
}));

await check('a new page with an older version’s files: styled, but without its code, and one reload by itself is enough', () => visit({
  files: half, hash: '#not-a-program',
  asked: (path, status) => { if (path === '/assets/index-two.js' && status === 404) folder = two; },
}, async (page) => {
  await page.waitForFunction(() => document.querySelector('#no-start p')?.textContent === 'One moment');
  // As it was seen online: the style is there, as its name hadn't changed, and Run is off, and no program is open.
  assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.getElementById('prove')).backgroundImage !== 'none', document.getElementById('run').disabled, document.getElementById('title').textContent]), [true, true, '']);
  await shot(page, 'start-again');
  await ready(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.build), 'two');
  await settled(page);
  assert.equal(opened(), 2);
  // What it leaves: nothing on the device, and no cookie.
  const left = await page.evaluate(() => ({ cookie: document.cookie, session: Object.keys(sessionStorage), local: Object.keys(localStorage).filter((key) => !key.startsWith('rattleforge.')) }));
  assert.deepEqual(left, { cookie: '', session: [], local: [] });
}));

for (const [name, init] of [
  ['', undefined],
  [', where the browser blocks all storage', () => { for (const one of ['localStorage', 'sessionStorage']) Object.defineProperty(window, one, { get() { throw new DOMException('blocked', 'SecurityError'); } }); }],
  [', where the browser doesn’t say that it was a reload', () => { performance.getEntriesByType = () => [{ type: 'navigate' }]; }],
  [', where it says nothing of the visit', () => { performance.getEntriesByType = undefined; }],
]) {
  await check(`the files stay away: never more than one reload by itself${name}`, () => visit({ files: half, init }, async (page) => {
    const words = await message(page, 'The app didn’t load');
    assert.match(words, /Some of its files didn’t arrive\. If reloading doesn’t help, wait a minute or update your browser\. Programs you saved are still here\.\s+Reload$/);
    const most = name.endsWith('of the visit') ? 1 : 2;
    await settled(page);
    assert.equal(opened(), most);
    // The button tries again, and then only the message comes back.
    await page.click('#no-start button');
    await page.waitForFunction((it) => performance.timeOrigin > it, await page.evaluate(() => performance.timeOrigin)).catch(() => {});
    await message(page, 'The app didn’t load');
    await settled(page);
    assert.equal(opened(), most + 1);
    if (name.includes('blocks')) return;
    folder = two;
    await page.keyboard.press('Enter'); // (the button has the focus)
    await ready(page);
    assert.equal(opened(), most + 2);
  }));
}

for (const [name, answer] of [
  ['a page of the host in place of the code', { status: 200, contentType: 'text/html', body: '<!doctype html><p>Not found' }],
  ['code that was cut short', { status: 200, contentType: 'text/javascript', body: 'const a = {' }],
  ['code that breaks as it starts', { status: 200, contentType: 'text/javascript', body: 'throw new Error("another version")' }],
]) {
  await check(`${name} counts as missing too`, () => visit({ before: (page) => page.route('**/assets/*.js', (route) => route.fulfill(answer)) }, async (page) => {
    await message(page, 'The app didn’t load');
    await settled(page);
    assert.equal(opened(), 2);
  }));
}
for (const [name, file] of [['style', `/assets/${style}`], ['look', '/theme.js']]) {
  await check(`without the page’s ${name}, it reloads once, and the message can be read`, () => visit({ ...PHONE, before: (page) => page.route(`**${file}`, (route) => route.fulfill({ status: 404, body: '' })) }, async (page) => {
    await message(page, 'The app didn’t load');
    await settled(page);
    assert.equal(opened(), 2);
    await shot(page, `start-no-${name}`);
  }));
}

await check('offline: it says so, and doesn’t reload', () => visit({
  ...PHONE,
  before: (page, context) => page.route('**/assets/*.js', async (route) => { await context.setOffline(true); await route.abort(); }),
}, async (page, context) => {
  const words = await message(page, 'You’re offline');
  assert.match(words, /The app needs the internet to load\. Connect, then press Reload\. Programs you saved are still here\.\s+Reload$/);
  await shot(page, 'start-offline');
  await page.click('#no-start button');
  await settled(page);
  assert.equal(opened(), 1);
  assert.equal(await page.locator('#no-start button').isEnabled(), true);
  await page.unroute('**/assets/*.js');
  await context.setOffline(false);
  await page.click('#no-start button');
  await ready(page);
  assert.equal(opened(), 2);
}));
await check('a connection that is gone, though the browser thinks it’s there: no reload into an error page', () => visit({
  before: (page) => page.route(/\/(assets\/.*\.js|sw\.js)$/, (route) => route.abort()),
}, async (page) => {
  await message(page, 'The app didn’t load');
  await settled(page);
  assert.equal(opened(), 1);
}));
await check('nor for the sign-in page of a public network', () => visit({
  before: (page) => page.route(/\/(assets\/.*\.js|sw\.js)$/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Sign in' })),
}, async (page) => {
  await message(page, 'The app didn’t load');
  await settled(page);
  assert.equal(opened(), 1);
}));

await check('once the app runs, a missing file never reloads the page: what was typed stays, and Retry works', () => {
  let lost = true;
  return visit({ before: (page) => page.route(/browser-run\/rattle\.mjs/, (route) => (lost ? route.fulfill({ status: 404, body: '' }) : route.continue())) }, async (page) => {
    await page.waitForFunction(() => document.body.dataset.state === 'unavailable', null, { timeout: 60_000 }); // (it tries again by itself first)
    assert.equal(await page.locator('#status').textContent(), 'The compiler didn’t load');
    await page.evaluate(() => document.getElementById('welcome')?.hidePopover?.());
    await write(page, 'fn main() {} // typed meanwhile');
    // (a file that is asked for later, and never comes)
    await page.evaluate(() => { document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: './gone.css' })); });
    await message(page, 'The app didn’t load');
    await settled(page);
    assert.equal(opened(), 1);
    assert.match(await page.locator('.cm-content').textContent(), /typed meanwhile/);
    lost = false;
    await page.click('#no-start button');
    await ready(page);
    assert.match(await page.locator('.cm-content').textContent(), /typed meanwhile/);
    lost = true;
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'unavailable', null, { timeout: 60_000 }); // (it tries again by itself first)
    const before = opened();
    lost = false;
    await page.click('#retry');
    await ready(page);
    assert.equal(opened(), before);
  });
});

await check('what is kept for offline use is never half of a new version', () => visit({ files: one, workers: 'allow' }, async (page, context) => {
  await ready(page);
  const kept = () => page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Works offline', null, { timeout: 20000 });
  await kept();
  const builds = () => page.evaluate(() => `${document.documentElement.dataset.build} ${globalThis.engineBuild}`);
  // The page and the worker are of version two, and the rest isn't.
  folder = half;
  cpSync(join(two, 'sw.js'), join(half, 'sw.js'));
  await page.reload();
  await ready(page);
  await settled(page);
  assert.equal(await builds(), 'one one');
  assert.equal(await page.locator('#update').isVisible(), false);
  assert.equal(await page.evaluate(async () => { const it = await navigator.serviceWorker.getRegistration('./'); return !!(it.waiting || it.installing); }), false);
  // Then all of it is there.
  folder = two;
  await page.reload();
  await ready(page);
  await page.waitForSelector('#update', { state: 'visible', timeout: 20000 });
  assert.equal(await builds(), 'one one');
  await page.click('#update .go');
  await page.waitForFunction(() => document.documentElement.dataset.build === 'two');
  await ready(page);
  assert.equal(await builds(), 'two two');
}));
await check('a first visit in the middle of an update keeps nothing, and the reload has all of it', () => visit({
  files: half, workers: 'allow', asked: (path, status) => { if (path === '/assets/index-two.js' && status === 404) folder = two; },
}, async (page) => {
  await message(page, 'One moment');
  assert.deepEqual(await page.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length]), [[], 0]);
  await ready(page);
  await page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Works offline', null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => `${document.documentElement.dataset.build} ${globalThis.engineBuild}`), 'two two');
}));
await check('a kept copy that lost its code, where the site has a newer version: it starts over from the site, with the reader’s program', () => visit({ files: one, workers: 'allow' }, async (page) => {
  await ready(page);
  await page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Works offline', null, { timeout: 20000 });
  await page.evaluate(() => document.getElementById('welcome')?.hidePopover?.());
  await write(page, 'fn main() {} // mine');
  await page.waitForTimeout(500);
  await page.evaluate(async () => { for (const name of await caches.keys()) { const it = await caches.open(name); for (const { url } of await it.keys()) if (url.endsWith('index-one.js')) await it.delete(url); } });
  folder = two;
  const before = opened();
  await page.reload();
  await message(page, 'The app didn’t load'); // (it was the reader's own reload, so the next is theirs too)
  await page.click('#no-start button');
  await page.waitForFunction(() => document.documentElement.dataset.build === 'two');
  await ready(page);
  assert.match(await page.locator('.cm-content').textContent(), /mine/);
  assert(opened() > before);
}));

await check('the button in About, where nothing is kept for offline use: the site is asked, and a reload brings the newer version', () => visit({ files: one }, async (page) => {
  await ready(page);
  const look = async (wanted) => {
    await page.click('#check-update');
    await page.waitForFunction((words) => document.getElementById('update-said').textContent === words, wanted);
  };
  await page.evaluate(() => document.getElementById('about-page').showPopover());
  await look('You have the newest version.');
  folder = two;
  await look('A newer version is ready.');
  await page.click('#update-now');
  await page.waitForFunction(() => document.documentElement?.dataset.build === 'two');
  await ready(page);
}));

await check('the message fits every screen, and can be read', async () => {
  const sizes = [[320, 568], [390, 844], [844, 390], [820, 1180], [1440, 860]];
  for (const [width, height] of sizes) {
    await visit({ ...PHONE, files: half, viewport: { width, height } }, async (page) => {
      await message(page, 'The app didn’t load');
      const box = await page.locator('#no-start > div').boundingBox();
      assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${width} by ${height}: ${JSON.stringify(box)}`);
      const button = await page.locator('#no-start button').boundingBox();
      assert(button.height >= 44 && button.width >= 100);
      // Only the message can be used, by keyboard too.
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('#no-start')), true);
      await shot(page, `start-${width}`);
    });
  }
  return `${sizes.length} sizes`;
});

await browser.close();
server.close();
server.closeAllConnections();
rmSync(temporary, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
