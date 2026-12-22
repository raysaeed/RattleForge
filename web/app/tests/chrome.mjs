// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Uses the built page in a real Chrome or Chromium, as a reader would, and times it.
//
//   CHROME=path/to/chrome node tests/chrome.mjs [SCREENSHOT_DIR]
//
// PAGE names another folder than dist/, such as the page of an extracted zip.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const dist = process.env.PAGE ?? fileURLToPath(new URL('../dist/', import.meta.url));
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};
const server = createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
  const file = join(dist, path === '/' ? 'index.html' : path);
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache',
  };
  try {
    const body = readFileSync(file);
    response.writeHead(200, headers).end(body);
  } catch {
    response.writeHead(404, headers).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const home = `http://localhost:${server.address().port}/`;

const options = process.getuid?.() === 0 ? ['--no-sandbox'] : []; // Chrome refuses to start as root with it
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: options });
const outside = [];
const problems = [];
let passed = 0;
let failed = 0;

async function context(settings) {
  const made = await browser.newContext({ viewport: { width: 1440, height: 860 }, ...settings });
  const page = await made.newPage();
  page.on('request', (request) => { if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(home)) outside.push(request.url()); });
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  return { made, page };
}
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
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const state = (page) => page.evaluate(() => document.body.dataset.state);
const ended = (page) => page.waitForFunction(() => !['compile', 'run', 'loading'].includes(document.body.dataset.state), null, { timeout: 30000 });
const output = (page) => page.locator('#output').textContent();
const status = (page) => page.locator('#status').textContent();
async function open(page, name) {
  await page.click('#programs-button');
  await page.locator('#examples button, #own-programs button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click();
}
async function write(page, text) {
  await page.click('.cm-content');
  await page.keyboard.press('Control+A');
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('Control+V');
}
async function run(page) {
  await page.click('#run');
  await ended(page);
}

const { made, page } = await context({ colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] });

await check('first load', async () => {
  const began = Date.now();
  await page.goto(home);
  assert.equal(await state(page), 'loading');
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  const took = Date.now() - began;
  assert(await page.locator('#unproved').isVisible());
  await shot(page, 'desktop-light');
  return `${took} ms from this computer, so with no download time`;
});

await check('every example', async () => {
  const names = await page.locator('#examples strong').allTextContents().then((found) => found.length ? found : page.evaluate(() => {
    document.getElementById('programs-button').click();
    const list = [...document.querySelectorAll('#examples strong')].map((one) => one.textContent);
    document.getElementById('programs').hidePopover();
    return list;
  }));
  const said = [];
  for (const name of names) {
    await open(page, name);
    await run(page);
    said.push(`${name} = ${await status(page)}`);
    assert.equal(await state(page), name === 'Matrix product' ? 'crashed' : 'finished', said.at(-1));
  }
  assert.equal(names.length, 11);
  return said.join('; ');
});

await check('from Run to output', async () => {
  const rows = [];
  for (const name of ['Hello', 'Maze', 'Lunar lander']) {
    await open(page, name);
    const times = [];
    for (let n = 0; n < 7; n++) {
      times.push(await page.evaluate(() => new Promise((resolve) => {
        const target = document.getElementById('output');
        const began = performance.now();
        document.getElementById('run').click();
        const watch = new MutationObserver(() => {
          if (!target.textContent) return;
          watch.disconnect();
          // The frame after the text is in the page, so it is what a reader sees.
          requestAnimationFrame(() => resolve(performance.now() - began));
        });
        watch.observe(target, { childList: true, subtree: true });
      })));
      await ended(page);
    }
    times.sort((a, b) => a - b);
    rows.push(`${name} ${Math.round(times[3])} ms (${Math.round(times[0])} to ${Math.round(times[6])})`);
  }
  return `middle of seven: ${rows.join(', ')}`;
});

await check('output on a desktop screen', async () => {
  await open(page, 'Maze');
  await run(page);
  assert.match(await output(page), /Solved in 20 steps/);
  await shot(page, 'desktop-output');
});

await check('mistakes on the right lines', async () => {
  await open(page, 'Maze');
  await page.click('.cm-content');
  const good = await page.evaluate(() => fetch('.').then(() => null));
  assert.equal(good, null);
  await write(page, '#![dialect(Rust)]\n\nfn add(a: u32, b: u32) -> u32 {\n    a + c\n}\n\nfn main() {\n    let name = "🐍 snake"; let total: String = add(2, 3);\n    println!("{name}: {}", totl);\n}\n');
  await run(page);
  assert.equal(await status(page), 'Found 3 mistakes');
  const found = await page.evaluate(() => [...document.querySelectorAll('.mistake-note')].map((note) => {
    let line = note.closest('.mistake-box').previousElementSibling;
    while (line && !line.classList.contains('cm-line')) line = line.previousElementSibling;
    return [line.textContent.trim(), note.textContent];
  }));
  assert.equal(found[0][0], 'a + c');
  assert.match(found[1][0], /^let name/);
  assert.match(found[2][0], /^println/);
  assert.deepEqual(await page.locator('.mistake-text').allTextContents().then((all) => [all[0], all[1], all.at(-1)]), ['c', 'add(2, 3)', 'totl']);
  const drift = await page.evaluate(() => {
    const lines = [...document.querySelectorAll('.cm-line')].map((line) => line.getBoundingClientRect().top);
    const numbers = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter((one) => one.checkVisibility({ visibilityProperty: true })).map((one) => one.getBoundingClientRect().top);
    return Math.max(...lines.map((top, index) => Math.abs(top - numbers[index])));
  });
  assert(drift < 1.5, `line numbers are ${drift} pixels from their lines`);
  await shot(page, 'desktop-errors');
  await page.locator('#mistakes button').nth(2).click();
  assert.match(await page.locator('#cursor').textContent(), /^Line 9, column 28$/);
  await page.keyboard.type('x');
  assert.equal(await page.locator('.mistake-note').count(), 2, 'editing a line clears its mark');
});

await check('a program that may print wrong answers says so', async () => {
  const body = 'fn main() {\n    let list = [1u8, 2, 3];\n    let at: usize = "7".parse().unwrap_or(0);\n    println!("{}", list[at]);\n}\n';
  await write(page, `#[unconfined]\n${body}`);
  await run(page);
  // Plain Rattle reads past the end of the list and goes on. The page has to say that this can happen.
  assert.equal(await state(page), 'finished');
  assert(await page.locator('#unguarded').isVisible());
  await shot(page, 'desktop-unguarded');
  await write(page, `#![dialect(Rust)]\n${body}`);
  await run(page);
  assert.equal(await state(page), 'crashed');
  assert(!await page.locator('#unguarded').isVisible());
});

await check('mistakes inside contracts are not found, and the page says so', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn one() -> u8\n    ensures { nonsense ≡≡ (( }\n{\n    1\n}\n\nfn main() {\n    println!("{}", one());\n}\n');
  await run(page);
  const said = await state(page);
  await page.click('#unproved');
  assert.match(await page.locator('#unproved-note').innerText(), /requires and ensures either, so a mistake there goes unnoticed/);
  await shot(page, 'desktop-not-proved');
  await page.keyboard.press('Escape');
  return `a contract full of mistakes: ${said}`;
});

await check('Stop ends an endless loop', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn main() {\n    println!("going");\n    loop {}\n}\n');
  await page.click('#run');
  await page.waitForFunction(() => document.getElementById('output').textContent === 'going\n');
  await shot(page, 'desktop-running');
  await page.waitForTimeout(1200);
  const began = Date.now();
  await page.click('#stop');
  await page.waitForFunction(() => document.body.dataset.state === 'stopped');
  const took = Date.now() - began;
  // Chrome gives a busy worker a moment to end by itself, and then ends it.
  while (page.workers().length && Date.now() - began < 8000) await page.waitForTimeout(50);
  assert.equal(page.workers().length, 0, 'a worker is still there');
  return `${took} ms, and the last worker was gone after ${Date.now() - began} ms`;
});

await check('a flood of output', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn main() {\n    let mut n = 0u64;\n    loop {\n        println!("line {n}");\n        n += 1;\n    }\n}\n');
  await run(page);
  assert.equal(await page.locator('#detail').textContent(), 'It printed more than 1 MB.');
});

await check('deep recursion ends with a message', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn down(n: u64) -> u64 {\n    if n == 0 { 0 } else { 1 + down(n - 1) }\n}\n\nfn main() {\n    println!("{}", down(1000));\n    println!("{}", down(100000000));\n}\n');
  await run(page);
  assert.equal(await state(page), 'crashed');
  assert.match(await output(page), /^1000\n/);
  return page.locator('#detail').textContent();
});

await check('code survives a reload', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn main() {\n    println!("still here");\n}\n');
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await run(page);
  assert.equal(await output(page), 'still here\n');
  await page.click('#programs-button');
  await page.click('#reset-example');
  assert.match(await page.locator('.cm-content').textContent(), /VecDeque/);
});

await check('the keyboard alone', async () => {
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  const at = () => page.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.tagName);
  const path = [];
  for (let n = 0; n < 5; n++) { await page.keyboard.press('Tab'); path.push(await at()); }
  assert.deepEqual(path.slice(0, 4), ['programs-button', 'unproved', 'run', 'more-button']);
  assert.match(path[4], /cm-/);
  await page.keyboard.press('Control+Enter');
  await ended(page);
  assert.equal(await state(page), 'finished');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  assert.equal(await at(), 'divider');
  const before = await page.locator('#divider').getAttribute('aria-valuenow');
  await page.keyboard.press('ArrowLeft');
  assert.notEqual(await page.locator('#divider').getAttribute('aria-valuenow'), before);
  await page.focus('#programs-button');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await at(), 'new-program');
  await shot(page, 'desktop-programs');
  await page.keyboard.press('Escape');
  assert.equal(await at(), 'programs-button');
});

await check('typing indents and closes brackets', async () => {
  await page.click('#programs-button');
  await page.click('#new-program');
  await write(page, ' ');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('#![dialect(Rust)]\nfn main() {\nlet x = 1;\nprintln!("{x}");');
  await run(page);
  assert.equal(await output(page), '1\n', await page.evaluate(() => document.querySelector('.cm-content').innerText));
  assert.match(await page.evaluate(() => document.querySelector('.cm-content').innerText), /\n {4}let x = 1;\n {4}println/);
});

await check('the look can be chosen, and lasts', async () => {
  await page.click('#more-button');
  await shot(page, 'desktop-menu');
  await page.check('[name=theme][value=dark]');
  await page.reload();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'dark');
});

await check('licenses', async () => {
  await page.goto(`${home}licenses.html`);
  const text = await page.locator('main').textContent();
  for (const part of ['not made or endorsed by Anthropic', 'rattle/NOTICE', 'tools/rattle-wasm/NOTICE', 'antt/NOTICE.md', '@codemirror/view', '@fontsource-variable/recursive', 'Apache License', 'SIL OPEN FONT LICENSE']) {
    assert(text.includes(part), part);
  }
  await shot(page, 'licenses');
});
await made.close();

await check('first load at 50 Mbit/s, and the first run', async () => {
  const slow = await context({ colorScheme: 'light' });
  const session = await slow.made.newCDPSession(slow.page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 50e6 / 8, uploadThroughput: 10e6 / 8 });
  const began = Date.now();
  await slow.page.goto(home);
  await slow.page.waitForFunction(() => /^[2-5]\.\d of 7\.5 MB$/.test(document.getElementById('detail').textContent));
  await shot(slow.page, 'desktop-loading');
  await slow.page.waitForFunction(() => document.body.dataset.state === 'ready');
  const took = Date.now() - began;
  const ran = Date.now();
  await run(slow.page);
  const first = Date.now() - ran;
  await slow.made.close();
  return `ready in ${took} ms, and the first run took ${first} ms`;
});

await check('dark', async () => {
  const dark = await context({ colorScheme: 'dark' });
  await dark.page.goto(home);
  await dark.page.waitForFunction(() => document.body.dataset.state === 'ready');
  await open(dark.page, 'Contracts and macros');
  await run(dark.page);
  assert.equal(await status(dark.page), 'Finished with exit code 20');
  await dark.page.evaluate(() => { document.querySelector('.cm-scroller').scrollTop = 620; });
  await dark.page.waitForTimeout(200);
  await shot(dark.page, 'desktop-dark');
  await dark.made.close();
});

for (const width of [390, 360, 800]) {
  await check(`${width} pixels wide`, async () => {
    const narrow = await context({ viewport: { width, height: 844 }, hasTouch: width < 700, isMobile: width < 700, colorScheme: 'light', deviceScaleFactor: 2 });
    await narrow.page.goto(home);
    await narrow.page.waitForFunction(() => document.body.dataset.state === 'ready');
    await shot(narrow.page, `narrow-${width}`);
    const wide = await narrow.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(wide <= 0, `the page is ${wide} pixels too wide`);
    const small = await narrow.page.evaluate(() => [...document.querySelectorAll('header button')].filter((one) => one.checkVisibility() && one.getBoundingClientRect().height < 40).map((one) => one.id));
    assert.deepEqual(small, []);
    await run(narrow.page);
    await narrow.page.waitForTimeout(300);
    assert(await narrow.page.locator('#status').isVisible());
    await shot(narrow.page, `narrow-${width}-output`);
    await narrow.made.close();
  });
}

await check('nothing asked of another site, and no errors in the console', () => {
  assert.deepEqual(outside, []);
  assert.deepEqual([...new Set(problems)], []);
});
console.log(`${browser.version()}: ${passed} passed, ${failed} failed`);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
