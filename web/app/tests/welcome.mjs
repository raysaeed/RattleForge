// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a newcomer sees first in the built page, in a real Chrome or Chromium, and that nobody else sees it.
//
//   CHROME=path/to/chrome node tests/welcome.mjs [SCREENSHOT_DIR]
//
// PART=page or PART=proof runs one half. The second finds the example's bug, which takes about 2 GB.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { lessons } from '../src/lessons.ts';
import { toLink } from '../src/link.ts';
import { PAGE, open, serve } from './browser.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const requests = [];
const { server, home } = await serve((path) => requests.push(path));
const executable = { executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] };
const browser = await chromium.launch(executable);
const problems = [];
let passed = 0;
let failed = 0;

async function check(name, job) {
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  }
}
/** A browser that was never here, unless `saved` says so. `seen` is whether the welcome showed in any frame so far. */
async function visit({ size = [1440, 860], look = 'dark', saved = {}, init, address = home, state = 'ready', slow, profile, ...settings } = {}, job) {
  const viewport = { width: size[0], height: size[1] };
  // The prover needs more room than a private window gets, so its test names a profile on the disk.
  const context = profile ? await chromium.launchPersistentContext(profile, { ...executable, viewport }) : await browser.newContext({ viewport, ...settings });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.addInitScript((items) => {
    if (!sessionStorage.length) for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    sessionStorage.setItem('begun', 'yes');
    window.seen = false;
    const look = () => { if (document.getElementById('welcome')?.checkVisibility()) window.seen = true; requestAnimationFrame(look); };
    look();
  }, { 'rattleforge.look': look, ...saved });
  if (init) await page.addInitScript(init);
  if (slow) await context.route(/engine\/.*\.wasm/, async (route) => { await new Promise((resolve) => setTimeout(resolve, 1500)); await route.continue(); });
  await page.goto(address);
  await page.waitForFunction((wanted) => document.body.dataset.state === wanted, state);
  try { return await job(page, context); } finally { await context.close(); }
}
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const shows = (page, id = 'welcome') => page.locator(`#${id}`).isVisible();
const title = (page) => page.locator('#title').textContent();
const note = (page) => page.locator('#welcome-note').innerText();
const sized = (page) => page.waitForFunction(() => /\d MB the first time and takes 1\.3 GB of space\.$/.test(document.getElementById('welcome-note').textContent));
const at = (page) => page.evaluate(() => document.activeElement.id);
const packs = () => requests.filter((path) => path.endsWith('.zst'));
const WORDS = [
  'Welcome to RattleForge',
  'RattleForge lets you use Rattle, Anthropic’s new programming language, right in your browser. It works on Windows, Mac and your phone. Proofs work best on a computer.',
  'Run tries your code once. Prove checks that it keeps its promises for every input.', 'It’s free, your code stays private on your device, and it works offline once it’s set up.',
  'Try the example', 'Start the lessons', 'Prove downloads 141 MB the first time and takes 1.3 GB of space.',
];
const TABLET = { size: [768, 1024], hasTouch: true };
const PHONE = { size: [390, 844], hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const link = home + await toLink({ name: 'From a friend', text: '#![dialect(Rust)]\n\nfn main() {\n    println!("shared");\n}\n', stdin: '', files: {} });

if (process.env.PART !== 'proof') {
  await check('a newcomer is told where they are, and what the first proof downloads', () => visit({}, async (page) => {
    await sized(page);
    // (the owner's words, on a phone too)
    const words = await page.locator('#welcome').innerText();
    assert.deepEqual(words.split(/\n+/), WORDS);
    assert.match(await page.locator('footer').innerText(), /not made or endorsed by Anthropic/);
    assert.equal(await title(page), 'Halfway');
    assert.equal(await page.locator('#status').innerText(), 'Press Run to see it go', 'the page behind it is as always');
    assert.deepEqual(packs(), [], 'nothing of the prover comes before it is asked for');
    await shot(page, 'desktop-dark');
    return note(page);
  }));
  await check('the x and Escape end it for good, and a press beside it only for now', async () => {
    for (const settings of [{}, TABLET, PHONE]) for (const way of ['x', 'Escape', 'beside']) {
      await visit(settings, async (page) => {
        assert(await shows(page));
        assert.equal(await at(page), 'welcome', 'a screen reader begins there');
        if (way === 'x') await page.click('#welcome-close');
        else if (way === 'Escape') await page.keyboard.press('Escape');
        else await page.mouse.click(settings.size ? settings.size[0] / 2 : 300, (settings.size?.[1] ?? 860) - 60);
        await page.waitForFunction(() => !document.getElementById('welcome').matches(':popover-open'));
        if (way !== 'beside') await page.waitForFunction(() => document.activeElement.id === 'run');
        assert.equal(await title(page), 'Halfway');
        assert(await shows(page, 'lessons-start'));
        await page.reload();
        await page.waitForFunction(() => document.body.dataset.state === 'ready');
        assert.equal(await page.evaluate(() => window.seen), way === 'beside');
        if (way !== 'beside') return;
        await page.click('#welcome-close');
        await page.reload();
        await page.waitForFunction(() => document.body.dataset.state === 'ready');
        assert.equal(await page.evaluate(() => window.seen), false, 'the x ends it then');
      });
    }
    assert.deepEqual(packs(), []);
  });
  await check('a reload or a second tab before that keeps it, until a button ends it everywhere', async () => {
    for (const settings of [{}, PHONE]) for (const button of ['welcome-run', 'welcome-lessons']) await visit(settings, async (page, context) => {
      for (let n = 0; n < 2; n++) {
        await page.reload();
        await page.waitForFunction(() => document.body.dataset.state === 'ready');
        assert(await shows(page), `reload ${n + 1}`);
      }
      const other = await context.newPage();
      await other.goto(home);
      await other.waitForFunction(() => document.body.dataset.state === 'ready');
      assert(await shows(other), 'a second tab');
      await other.click(`#${button}`);
      await other.waitForFunction(() => !document.getElementById('welcome').matches(':popover-open'));
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.state === 'ready');
      assert.equal(await page.evaluate(() => window.seen), false);
    });
  });
  await check('closed by a press beside it, using the page ends it too', async () => {
    for (const use of [(page) => page.click('#run'), (page) => open(page, 'Split the bill')]) await visit({}, async (page) => {
      await page.mouse.click(300, 800);
      await page.waitForFunction(() => !document.getElementById('welcome').matches(':popover-open'));
      await use(page);
      await page.waitForTimeout(300);
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.state === 'ready');
      assert.equal(await page.evaluate(() => window.seen), false);
    });
  });
  await check('Try the example runs it, downloads nothing, and leads to Prove', async () => {
    for (const settings of [{}, PHONE]) await visit(settings, async (page) => {
      await page.click('#welcome-run');
      assert(!await shows(page));
      await page.waitForFunction(() => document.body.dataset.next === 'prove');
      assert.equal(await page.locator('#output').textContent(), 'Halfway from 10 to 20 is 15\nHalfway from 0 to 999 is 499\n');
      assert(await shows(page, 'output') && await shows(page, 'prove'));
      assert.equal(await page.evaluate(() => document.body.dataset.proof), 'idle');
      await page.waitForTimeout(500);
      assert.deepEqual(packs(), [], 'nothing of the prover');
      await shot(page, settings.size ? 'phone-tried' : 'desktop-tried');
    });
  });
  await check('Try the example, pressed by keyboard before the compiler is there', () => visit({ state: 'loading', slow: true }, async (page) => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await at(page), 'welcome-run');
    await page.keyboard.press('Enter');
    assert(!await shows(page));
    await page.waitForFunction(() => document.body.dataset.state === 'finished', null, { timeout: 20000 });
    assert.equal(await at(page), 'run');
  }));
  await check('a link that doesn’t open is told of first', () => visit({ address: link.slice(0, -30) }, async (page) => {
    await page.waitForFunction(() => document.getElementById('link-trouble').matches(':popover-open'));
    assert(!await shows(page));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('welcome').matches(':popover-open'));
    await page.click('#welcome-close');
    assert(!await shows(page));
  }));
  await check('light', () => visit({ look: 'light' }, async (page) => { await sized(page); await shot(page, 'desktop-light'); }));
  await check('Run ends it, and so does a reload', () => visit({}, async (page) => {
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert(!await shows(page));
    assert(await shows(page, 'output'));
    assert(await shows(page, 'lessons-start'));
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await page.evaluate(() => window.seen), false);
  }));
  await check('whoever was here before never sees it, not for one frame', async () => {
    for (const size of [[1440, 860], [390, 844]]) {
      await visit({ size, saved: { 'rattleforge.open': 'example-halfway' } }, async (page) => {
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.seen), false);
        assert.equal(await page.locator('#status').textContent(), 'Press Run to see it go');
        assert(await page.locator('#state .big').isVisible() || size[0] < 821);
      });
    }
  });
  await check('the lessons start from it, by keyboard', () => visit({}, async (page) => {
    await sized(page);
    const path = [];
    for (let n = 0; n < 3; n++) { await page.keyboard.press('Tab'); path.push(await at(page)); }
    assert.deepEqual(path, ['welcome-close', 'welcome-run', 'welcome-lessons']);
    await page.keyboard.press('Enter');
    assert.equal(await title(page), lessons[0].name);
    assert.equal(await at(page), 'lesson');
    assert(!await shows(page));
    await page.click('#lesson-leave');
    assert.equal(await title(page), 'Halfway');
    assert(!await shows(page), 'it is gone for good');
  }));
  await check('another program ends it', () => visit({}, async (page) => {
    await open(page, 'Split the bill');
    assert(!await shows(page));
  }));
  await check('a shared program stays as it is', async () => {
    for (const settings of [{}, PHONE]) {
      await visit({ ...settings, address: link }, async (page) => {
        await page.waitForFunction(() => document.getElementById('title').textContent === 'From a friend');
        await sized(page);
        assert.equal(await note(page), 'Prove downloads 141 MB the first time and takes 1.3 GB of space.');
        assert.equal(await page.locator('#welcome-run').innerText(), 'Run this program');
        assert(!await shows(page, 'welcome-lessons'), 'the lessons would take its place');
        await shot(page, settings.size ? 'phone-shared' : 'desktop-shared');
        assert.equal(await page.locator('#output').textContent(), '', 'it doesn’t start by itself');
        await page.click('#welcome-run');
        await page.waitForFunction(() => document.body.dataset.state === 'finished');
        assert.equal(await page.locator('#output').textContent(), 'shared\n');
        assert.deepEqual(packs(), []);
        assert.equal(await title(page), 'From a friend');
        assert(!await shows(page));
      });
    }
    await visit({ address: link, saved: { 'rattleforge.open': 'example-halfway' } }, async (page) => {
      await page.waitForFunction(() => document.getElementById('title').textContent === 'From a friend');
      assert.equal(await page.evaluate(() => window.seen), false, 'who was here before');
    });
  });
  await check('on a phone', async () => {
    for (const look of ['dark', 'light']) await visit({ ...PHONE, look }, async (page) => {
      await sized(page);
      assert.deepEqual((await page.locator('#welcome').innerText()).split(/\n+/), WORDS);
      await shot(page, `phone-${look}`);
    });
  });
  await check('every size', async () => {
    const sizes = [[320, 568], [360, 640], [390, 664], [390, 844], [600, 900], [820, 1100], [821, 700], [844, 390], [1024, 640], [1440, 900], [2560, 1400]];
    for (const address of [home, link]) {
      await visit({ address }, async (page) => {
        await sized(page);
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.waitForTimeout(60);
          const wrong = await page.evaluate(() => {
            const found = [];
            if (document.documentElement.scrollWidth > innerWidth) found.push('scrolls sideways');
            if (document.querySelector('footer').checkVisibility() !== innerWidth > 820) found.push('the foot of the page');
            for (const one of document.querySelectorAll('#welcome :is(h2, p)')) if (!one.checkVisibility()) found.push(`no ${one.textContent}`);
            const welcome = document.getElementById('welcome');
            if (!welcome.checkVisibility()) found.push('no welcome');
            const place = welcome.getBoundingClientRect();
            if (place.left < 0 || place.top < 0 || place.right > innerWidth || place.bottom > innerHeight) found.push('the welcome goes over the edge');
            if (welcome.scrollWidth > welcome.clientWidth) found.push('the welcome scrolls sideways');
            // (only a phone on its side has to scroll it)
            if (innerHeight > 500 && welcome.scrollHeight > welcome.clientHeight + 1) found.push(`the welcome is cut by ${welcome.scrollHeight - welcome.clientHeight}`);
            for (const id of ['welcome-close', 'welcome-run', 'welcome-lessons', 'welcome-note']) {
              const it = document.getElementById(id);
              if (!it.checkVisibility()) continue;
              it.scrollIntoView({ block: 'nearest' });
              const box = it.getBoundingClientRect();
              if (!it.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) found.push(`${id} is covered`);
              if (it.scrollWidth > it.clientWidth + 1) found.push(`${id} is cut`);
            }
            return found;
          });
          assert.deepEqual(wrong, [], `${width} by ${height}`);
        }
      });
    }
    return `${sizes.length} sizes, with the example and with a shared program`;
  });
  await check('where Prove doesn’t work, it says so, and the rest works', async () => {
    for (const [init, words] of [
      [() => { WebAssembly.validate = () => false; }, /^Prove needs a newer browser\..* Run works without it\.$/],
      [() => { Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 }); }, /about 4 GB of memory/],
    ]) {
      await visit({ ...PHONE, init }, async (page) => {
        await page.waitForFunction(() => /^Prove (needs a newer|may)/.test(document.getElementById('welcome-note').textContent));
        assert.match(await note(page), words);
        await shot(page, `phone-${String(words).includes('GB') ? 'small-memory' : 'cannot-prove'}`);
        await page.click('#welcome-lessons');
        assert.equal(await title(page), lessons[0].name);
      });
    }
  });
  await check('where no program can run, that comes first', async () => {
    for (const settings of [{}, PHONE]) {
      await visit({ ...settings, state: 'unavailable', init: () => { Object.defineProperty(window, 'crossOriginIsolated', { get: () => false }); } }, async (page) => {
        assert(!await shows(page));
        assert.equal(await page.locator('#status').textContent(), 'Programs can’t run here');
        assert(await page.locator('#status').isVisible() || settings.size);
      });
    }
  });
  // (a private window would lack the room, which Prove says first)
  const disk = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  await check('the connection is lost before the first proof', () => visit({ profile: disk }, async (page, context) => {
    await sized(page);
    await page.waitForFunction(() => document.getElementById('offline-run').textContent === 'Works offline', null, { timeout: 20000 });
    await context.setOffline(true);
    const before = problems.length;
    await page.click('#welcome-run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.proof === 'failed');
    assert.match(await page.locator('#proof-status').textContent(), /isn’t all on this device yet/);
    assert(!await shows(page));
    // The browser's own words about a file that it couldn't get.
    problems.splice(before);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await page.evaluate(() => window.seen), false);
    assert.equal(await title(page), 'Halfway');
  }));
  rmSync(disk, { recursive: true, force: true });
}

if (process.env.PART !== 'page') {
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  await check('Prove after it finds the bug, by keyboard, and downloads what the welcome said', () => visit({ profile }, async (page) => {
    await sized(page);
    const said = Number((await note(page)).match(/(\d+) MB/)[1]);
    await page.click('#welcome-run');
    await page.waitForFunction(() => document.body.dataset.next === 'prove');
    await page.focus('#prove');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /of \d+ MB/.test(document.querySelector('#proof-progress .count').textContent));
    assert.equal(await at(page), 'cancel-proof');
    const total = Number((await page.locator('#proof-progress .count').textContent()).match(/of (\d+) MB/)[1]);
    assert.equal(total, said);
    await page.waitForFunction(() => !document.getElementById('prove').hidden, null, { timeout: 110000 });
    assert.equal(await page.evaluate(() => document.body.dataset.proof), 'open');
    assert.equal(await page.evaluate(() => document.body.dataset.whole), 'none', 'no second download');
    assert.match(await page.locator('#pane-proof').innerText(), /low \+ high/);
    await shot(page, 'bug-found');
    return `${total} MB`;
  }));
  rmSync(profile, { recursive: true, force: true });
}

await check('no errors in the console', () => assert.deepEqual([...new Set(problems)], []));
console.log(`${browser.version()}: ${passed} passed, ${failed} failed`);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
