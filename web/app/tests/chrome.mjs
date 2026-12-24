// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Uses the built page in a real Chrome or Chromium, as a reader would, and times it.
//
//   CHROME=path/to/chrome node tests/chrome.mjs [SCREENSHOT_DIR]
//
// PART=use or PART=sizes runs only the first or the second half, so that both can run at once.
// ONLY runs those checks whose name holds it. PAGE names another folder than dist/, such as the page of an extracted zip.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { open, serve, write } from './browser.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const { server, home } = await serve();

const options = process.getuid?.() === 0 ? ['--no-sandbox'] : []; // Chrome refuses to start as root with it
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: options });
const outside = [];
const problems = [];
let passed = 0;
let failed = 0;

async function context(settings) {
  const made = await browser.newContext({ viewport: { width: 1440, height: 860 }, ...settings });
  const page = await made.newPage();
  page.setDefaultTimeout(8000);
  page.on('request', (request) => { if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(home)) outside.push(request.url()); });
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  return { made, page };
}
let part = 'use';
async function check(name, job) {
  if (process.env.PART && process.env.PART !== part) return;
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    const more = await job();
    passed++;
    console.log(`ok    ${name}${more ? `: ${more}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`WRONG ${name}: ${error.message}`);
  }
}
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const state = (page) => page.evaluate(() => document.body.dataset.state);
const ended = (page) => page.waitForFunction(() => !['compile', 'run', 'loading'].includes(document.body.dataset.state), null, { timeout: 30000 });
const output = (page) => page.locator('#output').textContent();
const status = (page) => page.locator('#status').textContent();
async function run(page) {
  await page.click('#run');
  await ended(page);
}

const { made, page } = await context({ permissions: ['clipboard-read', 'clipboard-write'] });

await check('first load', async () => {
  const began = Date.now();
  await page.goto(home);
  assert.equal(await state(page), 'loading');
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  const took = Date.now() - began;
  assert.equal(await page.locator('#prove').getAttribute('aria-label'), 'Prove. Your code isn’t proved yet');
  assert.equal(await page.locator('#prove svg').isVisible(), false, 'no check before a proof');
  await shot(page, 'desktop-dark');
  return `${took} ms from this computer, so with no download time`;
});

await check('every example', async () => {
  const names = await page.evaluate(() => {
    document.getElementById('programs-button').click();
    const list = [...document.querySelectorAll('#to-prove strong, #examples strong')].map((one) => one.textContent);
    document.getElementById('programs').hidePopover();
    return list;
  });
  const said = [];
  for (const name of names) {
    await open(page, name);
    await run(page);
    said.push(`${name} = ${await status(page)}`);
    assert.equal(await state(page), name === 'Matrix product' ? 'crashed' : 'finished', said.at(-1));
  }
  assert.equal(names.length, 13);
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
    return [note.closest('.cm-line').textContent.trim(), note.textContent];
  }));
  assert.match(found[0][0], /^a \+ c/);
  assert.deepEqual(await page.locator('#mistakes button').count(), 3);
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

await check('mistakes show while typing, without running anything', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn main() {\n    println!("{}", nme);\n}\n');
  const began = Date.now();
  await page.waitForFunction(() => document.getElementById('check').textContent === '1 mistake');
  const took = Date.now() - began;
  assert.equal(await page.locator('.mistake-note').count(), 1);
  assert.equal(await output(page), '');
  await shot(page, 'desktop-typing');
  await write(page, '#![dialect(Rust)]\n\nfn main() {\n    println!("ran");\n}\n');
  await page.waitForFunction(() => document.getElementById('check').textContent === 'Code compiles');
  assert.equal(await page.locator('.mistake-note').count(), 0);
  await page.waitForTimeout(400);
  assert.equal(await output(page), '', 'a check ran the program');
  assert.equal(await page.evaluate(() => /proved|verified|correct/i.test(document.getElementById('check').textContent)), false);
  // Run right after a key press: the check that is due or under way must not hold it up.
  await page.click('.cm-content');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// x');
  await page.waitForTimeout(650);
  const pressed = Date.now();
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.getElementById('output').textContent === 'ran\n');
  return `found ${took} ms after the last key, and Run during a check took ${Date.now() - pressed} ms`;
});

await check('finding a program by its name', async () => {
  await page.keyboard.press('Control+k');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
  await page.keyboard.type('lander');
  assert.deepEqual(await page.locator('#examples strong:visible').allTextContents(), ['Lunar lander']);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#title').textContent(), 'Lunar lander');
  assert.equal(await page.locator('#programs').isVisible(), false);
  await open(page, 'Maze');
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

await check('mistakes inside contracts are left to Prove, and the page says so', async () => {
  await write(page, '#![dialect(Rust)]\n\nfn one() -> u8\n    ensures { nonsense ≡≡ (( }\n{\n    1\n}\n\nfn main() {\n    println!("{}", one());\n}\n');
  await run(page);
  const said = await state(page);
  await page.click('#tab-mistakes');
  assert.match(await page.locator('#no-mistakes').innerText(), /Only Prove checks its promises/);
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
  for (let n = 0; n < 11; n++) { await page.keyboard.press('Tab'); path.push(await at()); }
  assert.equal(path[10], 'prove');
  for (let n = 0; n < 6 && !/cm-|check/.test(path.at(-1)); n++) { await page.keyboard.press('Tab'); path.push(await at()); }
  assert.deepEqual(path.slice(0, 10), ['programs-button', 'pill help-link', 'pill help-link', 'share-button', 'more-button', 'lessons-start', 'new-button', 'open-file', 'save-button', 'run']);
  if (path.at(-1) === 'check') { await page.keyboard.press('Tab'); path.push(await at()); }
  assert.match(path.at(-1), /cm-/);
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
  await page.waitForFunction(() => document.activeElement.id === 'search');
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
  await page.check('[name=theme][value=light]');
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await shot(page, 'desktop-light');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'light');
});

await check('licenses', async () => {
  await page.goto(`${home}licenses.html`);
  const text = await page.locator('main').textContent();
  for (const part of ['not made or endorsed by Anthropic', 'rattle/NOTICE', 'tools/rattle-wasm/NOTICE', 'antt/NOTICE.md', '@codemirror/view', '@fontsource-variable/bricolage-grotesque', '@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', 'zstddec', 'num-bigint', 'rust-standard-library', 'Apache License', 'SIL OPEN FONT LICENSE']) {
    assert(text.includes(part), part);
  }
  await shot(page, 'licenses');
});
await made.close();
part = 'sizes';

await check('first load at 50 Mbit/s, and the first run', async () => {
  const slow = await context({ colorScheme: 'light' });
  const session = await slow.made.newCDPSession(slow.page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 50e6 / 8, uploadThroughput: 10e6 / 8 });
  const began = Date.now();
  await slow.page.goto(home);
  await slow.page.waitForFunction(() => /^[2-5]\.\d of 7\.5 MB$/.test(document.querySelector('#compiler-progress .count').textContent));
  const { wide, count, arrived, glow } = await slow.page.evaluate(() => {
    const place = document.getElementById('compiler-progress'), fill = place.querySelector('i');
    return { wide: parseFloat(fill.style.width), count: parseFloat(place.querySelector('.count').textContent), arrived: +place.querySelector('.bar').getAttribute('aria-valuenow'), glow: getComputedStyle(fill).boxShadow };
  });
  assert(Math.abs(wide - count / 7.5 * 100) < 2 && wide <= arrived + 1.01, `the bar, its count and what has arrived agree: ${[wide, count, arrived]}`);
  assert.notEqual(glow, 'none');
  assert.equal(await slow.page.locator('#compiler-wait').isVisible(), false, 'that one is for phones');
  await shot(slow.page, 'desktop-loading');
  await slow.page.waitForFunction(() => document.body.dataset.state === 'ready');
  assert.equal(await slow.page.locator('.progress:visible').count(), 0, 'gone once it is here');
  const took = Date.now() - began;
  const ran = Date.now();
  await run(slow.page);
  const first = Date.now() - ran;
  await slow.made.close();
  return `ready in ${took} ms, and the first run took ${first} ms`;
});
await check('a phone says what it waits for under the code too', async () => {
  for (const [width, height] of [[390, 844], [320, 568]]) {
    const slow = await context({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const session = await slow.made.newCDPSession(slow.page);
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 2e6, uploadThroughput: 1e6 });
    await slow.page.goto(home);
    await slow.page.waitForFunction(() => /^[2-5]\.\d of 7\.5 MB$/.test(document.querySelector('#compiler-progress-too .count').textContent));
    assert.match(await slow.page.locator('.card-foot').innerText(), /^Compiler\s+[2-6]\.\d of 7\.5 MB/);
    const place = await slow.page.locator('#compiler-wait').boundingBox(), bar = await slow.page.locator('#compiler-progress-too .bar').boundingBox();
    assert(place.x >= 0 && place.x + place.width <= width && bar.width >= 60, JSON.stringify([place, bar]));
    await shot(slow.page, `phone-loading-${width}`);
    await slow.page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.match(await slow.page.locator('.card-foot').innerText(), /^Line 1, column 1\s+Saved on this device$/);
    await slow.made.close();
  }
});

await check('contracts and macros, on a light page', async () => {
  const light = await context();
  await light.page.addInitScript(() => localStorage.setItem('rattleforge.look', 'light'));
  await light.page.goto(home);
  await light.page.waitForFunction(() => document.body.dataset.state === 'ready');
  await open(light.page, 'Contracts and macros');
  await run(light.page);
  assert.equal(await status(light.page), 'Finished with exit code 20');
  await light.page.evaluate(() => { document.querySelector('.cm-scroller').scrollTop = 620; });
  await light.page.waitForTimeout(200);
  await shot(light.page, 'desktop-light-contracts');
  await light.made.close();
});

await check('every button is in sight at every size', async () => {
  const sizes = [[320, 568], [360, 740], [390, 844], [600, 900], [820, 1100], [821, 600], [1024, 640], [1440, 900], [2560, 1400]];
  const any = await context();
  // The welcome of a first visit has its own test (welcome.mjs).
  await any.page.addInitScript(() => localStorage.setItem('rattleforge.open', 'example-halfway'));
  await any.page.goto(home);
  await any.page.waitForFunction(() => document.body.dataset.state === 'ready');
  for (const [width, height] of sizes) {
    await any.page.setViewportSize({ width, height });
    const wrong = await any.page.evaluate(() => {
      const found = [];
      if (document.documentElement.scrollWidth > innerWidth) found.push('scrolls sideways');
      for (const id of ['share-button', 'new-button', 'open-file', 'save-button', 'prove', 'run', 'programs-button', 'more-button', 'code']) {
        const box = document.getElementById(id).getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        if (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight || !document.getElementById(id).contains(document.elementFromPoint(x, y))) found.push(id);
      }
      for (const text of document.querySelectorAll('header button, .go')) if (text.checkVisibility() && text.scrollWidth > text.clientWidth + 1) found.push(`${text.id} is cut`);
      if (document.getElementById('code').clientHeight < 180) found.push(`code is ${document.getElementById('code').clientHeight} high`);
      return found;
    });
    assert.deepEqual(wrong, [], `${width} by ${height}`);
  }
  await any.made.close();
  return `${sizes.length} sizes`;
});

for (const width of [390, 360, 800]) {
  await check(`${width} pixels wide`, async () => {
    const narrow = await context({ viewport: { width, height: 844 }, hasTouch: width < 700, isMobile: width < 700, deviceScaleFactor: 2 });
    await narrow.page.goto(home);
    await narrow.page.waitForFunction(() => document.body.dataset.state === 'ready');
    await shot(narrow.page, `narrow-${width}`);
    const wide = await narrow.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(wide <= 0, `the page is ${wide} pixels too wide`);
    const small = await narrow.page.evaluate(() => [...document.querySelectorAll('header button, #dock button, #run, #prove, #file-buttons button')].filter((one) => one.checkVisibility() && one.getBoundingClientRect().height < 40).map((one) => one.id));
    assert.deepEqual(small, []);
    await run(narrow.page);
    await narrow.page.waitForTimeout(300);
    assert(await narrow.page.locator('#status').isVisible());
    await shot(narrow.page, `narrow-${width}-output`);
    await narrow.made.close();
  });
}

await check('About, from the foot of the page and from the menu, also on a phone', async () => {
  for (const viewport of [{ width: 1440, height: 860 }, { width: 1024, height: 560 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    const { page } = await context({ viewport });
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const about = page.locator('#about-page');
    assert.equal(await about.isVisible(), false);
    const phone = viewport.width <= 820;
    assert.equal(await page.locator('footer').isVisible(), !phone);
    if (phone) {
      // What stands at the foot of a larger page is the first thing in the menu here.
      await page.click('#more-button');
      const site = await page.locator('#site').innerText();
      assert.match(site, /About\s+How to use\s+(?:GitHub\s+)?Privacy and disclaimer\s+Licenses\s+An independent project, not made or endorsed by Anthropic\. © 2026 Ray Saeed\. Open source under Apache 2\.0\./);
      const low = await page.evaluate(() => { const { top, bottom } = document.getElementById('site').getBoundingClientRect(); return { top, bottom, high: innerHeight, wide: document.getElementById('more').scrollWidth - document.getElementById('more').clientWidth }; });
      assert(low.top >= 0 && low.bottom < low.high * 0.6 && low.wide <= 0, `all of it without scrolling: ${JSON.stringify(low)}`);
      assert.equal(await page.locator('#site-again').isVisible(), false, 'said once');
      await shot(page, `menu-${viewport.width}`);
      await page.locator('#site button', { hasText: 'About' }).click();
    } else await page.locator('footer button').click();
    const text = await about.innerText();
    for (const heading of ['What is this?', 'What does Prove do?', 'Is my code private?', 'Is it finished?', 'Who made it?']) assert(text.includes(heading), heading);
    assert.match(text, /Ray Saeed, with Claude and Neon, and tested with Hermes\. It isn’t made or endorsed by Anthropic\./);
    assert.equal(await about.locator('a', { hasText: 'Ray Saeed' }).getAttribute('href'), 'https://raysaeed.com');
    assert.equal(await about.locator('a', { hasText: 'See Rattle on GitHub' }).getAttribute('href'), 'https://github.com/anthropics/rattle');
    const follow = about.locator('a', { hasText: 'Follow me on X' });
    assert.deepEqual(await follow.evaluate((it) => [it.href, it.target, it.rel]), ['https://x.com/RaySaeedTech', '_blank', 'noopener noreferrer']);
    assert(text.includes(`Version ${JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version} (beta)`), 'the version of package.json');
    assert.match(text, /© 2026 Ray Saeed\. Open source under Apache 2\.0\./);
    if (!phone) assert.match(await page.locator('footer').innerText(), /© 2026 Ray Saeed[^]*not made or endorsed by Anthropic\.\s+About\s+Privacy and disclaimer\s+Licenses/);
    const box = await about.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, JSON.stringify(box));
    await shot(page, `about-${viewport.width}`);
    await about.getByRole('button', { name: 'Close' }).click();
    assert.equal(await about.isVisible(), false);
    await page.click('#more-button');
    await page.locator('#more [data-opens=about-page]:visible').click();
    assert.deepEqual([await about.isVisible(), await page.locator('#more').isVisible()], [true, false]);
    await page.keyboard.press('Escape');
    assert.equal(await about.isVisible(), false);
    if (!phone) {
      const foot = await page.evaluate(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('footer')); return { bottom: range.getBoundingClientRect().bottom, high: innerHeight }; });
      assert(foot.bottom <= foot.high, JSON.stringify(foot));
    }
    await page.context().close();
  }
});
await check('How to use, from the bar and from the menu, leads to the lessons', async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 821, height: 600 }, { width: 720, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) for (const look of ['dark', 'light']) {
    const { page } = await context({ viewport });
    await page.addInitScript((it) => localStorage.setItem('rattleforge.look', it), look);
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const how = page.locator('#how-page');
    const inBar = viewport.width >= 720;
    assert.deepEqual(await page.locator('header .help-link:visible').allTextContents(), inBar ? ['About', 'How to use'] : []);
    if (inBar) await page.locator('header .help-link', { hasText: 'How to use' }).click();
    else {
      await page.click('#more-button');
      await page.locator('#site button', { hasText: 'How to use' }).click();
      assert.equal(await page.locator('#more').isVisible(), false);
    }
    assert.deepEqual(await how.locator('ol h3').allTextContents(), ['Pick a program', 'Press Run', 'Press Prove', 'Fix what it finds', 'Share it']);
    assert.deepEqual(await how.locator('ul b').allTextContents(), ['Program:', 'Specs:', 'Invariants:', 'Proofs:', 'Input:']);
    const text = await how.innerText();
    // What it says of the download has to be so, and the same as the rest of the page says.
    const { own } = await page.evaluate(async () => (await (await import(new URL('engine/prover-wasm/page.mjs', location.href).href)).loadProver({ base: new URL('engine/prover-wasm/dist/', location.href).href })).held());
    assert(text.includes(`Prove downloads ${Math.round(own.total / 1e6)} MB and takes 1.3 GB of space.`), text);
    const box = await how.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, JSON.stringify(box));
    assert(await how.evaluate((it) => it.scrollWidth <= it.clientWidth), 'it scrolls sideways');
    await page.waitForTimeout(200);
    await shot(page, `how-${viewport.width}-${look}`);
    await how.getByRole('button', { name: 'Close' }).click();
    assert.equal(await how.isVisible(), false);
    if (inBar) {
      await page.locator('header .help-link', { hasText: 'About' }).click();
      assert(await page.locator('#about-page').isVisible());
      await page.keyboard.press('Escape');
      await page.locator('header .help-link', { hasText: 'How to use' }).click();
    } else {
      await page.click('#more-button');
      await page.locator('#site button', { hasText: 'How to use' }).click();
    }
    await page.click('#how-lessons');
    assert.equal(await how.isVisible(), false);
    assert(await page.locator('#lesson').isVisible());
    await page.context().close();
  }
});
await check('the bar and the row under it are whole at every width', async () => {
  const { page } = await context();
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  let count = 0;
  for (const name of ['', 'Receipt checker for the corner shop']) {
    if (name) {
      await page.click('#new-button');
      await page.click('#name');
      await page.fill('#new-name', name);
      await page.keyboard.press('Enter');
    }
    for (let width = 320; width <= 1200; width += width < 960 ? 1 : 20) {
      await page.setViewportSize({ width, height: 800 });
      const wrong = await page.evaluate(() => {
        const header = document.querySelector('header'), found = [];
        if (header.scrollWidth > header.clientWidth) found.push(`too wide by ${header.scrollWidth - header.clientWidth}`);
        const boxes = (within) => [...document.querySelectorAll(within)].filter((one) => one.checkVisibility()).map((one) => ({ name: one.textContent.trim() || one.id, cut: one.matches('.pill, .go') && one.scrollWidth > one.clientWidth + 1, ...one.getBoundingClientRect().toJSON() }));
        for (const [index, one] of boxes('header :is(h1, button)').entries()) if (one.cut || one.left < 0 || one.right > innerWidth || (index && one.left < boxes('header :is(h1, button)')[index - 1].right + 4)) found.push(one.name);
        const row = boxes('#title, #lessons-start, #top .go');
        for (const [index, one] of row.entries()) {
          if (one.cut || one.left < 0 || one.right > innerWidth) found.push(one.name);
          for (const other of row.slice(index + 1)) if (one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom) found.push(`${one.name} over ${other.name}`);
        }
        const [title, first] = [document.getElementById('title'), document.getElementById('new-button')].map((one) => one.getBoundingClientRect());
        if (first.top < title.bottom || Math.abs(first.left - title.left) > 2) found.push('the file buttons aren’t under the name');
        return found;
      });
      assert.deepEqual(wrong, [], `${width} wide, ${name || 'an example'}`);
      count++;
    }
  }
  await page.context().close();
  return `${count} combinations`;
});
await check('added files can be put away, and brought back', async () => {
  for (const options of [{}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true }]) {
    const { page } = await context(options);
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const tabs = () => page.locator('#files .tab').allTextContents();
    const saved = () => page.evaluate(() => Object.keys(JSON.parse(localStorage['rattleforge.program.example-halfway'] ?? '{}').files ?? {}).sort());
    const add = async (name) => { await page.click('#add-file'); await page.locator('#file-kinds button').filter({ has: page.locator(`strong:text-is("${name}")`) }).click(); };
    const remove = (name) => page.getByRole('button', { name: `Remove ${name}`, exact: true });
    const asks = () => page.locator('#remove-file').isVisible();
    assert.deepEqual(await tabs(), ['Program'], 'all that a newcomer sees');
    assert.equal(await page.locator('.remove').count(), 0);
    if (await page.locator('#welcome-close').isVisible()) await page.click('#welcome-close');
    for (const name of ['Proofs', 'Invariants', 'Specs']) await add(name);
    assert.deepEqual(await tabs(), ['Program', 'Invariants', 'Proofs', 'Specs']);
    assert.equal(await page.locator('#add-file').isVisible(), false);
    assert.equal(await page.locator('.remove').count(), 3, 'none on Program');
    if (options.viewport) {
      const small = await page.evaluate(() => [...document.querySelectorAll('.remove')].map((one) => one.getBoundingClientRect()).filter(({ width, height }) => width < 40 || height < 40).length);
      assert.equal(small, 0, 'big enough for a finger');
    }
    await shot(page, `tabs-${options.viewport?.width ?? 1440}`);
    // Nothing of the reader's is in it, so it just goes. What's on screen then is the program.
    await remove('Specs').click();
    assert.deepEqual([await asks(), await tabs()], [false, ['Program', 'Invariants', 'Proofs']]);
    assert.match(await page.locator('.cm-content').textContent(), /fn halfway/);
    await page.waitForTimeout(400);
    assert.deepEqual(await saved(), ['proofs/Invariants.antt', 'proofs/Lib.antt']);
    // An undo brings it back.
    await page.locator('#toast button').click();
    assert.deepEqual(await tabs(), ['Program', 'Invariants', 'Proofs', 'Specs']);
    assert.match(await page.locator('.cm-content').textContent(), /double n = 2/);
    await remove('Specs').click();
    // Something that the reader wrote.
    await page.locator('#files .tab', { hasText: 'Proofs' }).click();
    await page.click('.cm-content');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('-- mine');
    await remove('Proofs').click();
    assert.equal(await asks(), true);
    assert.match(await page.locator('#remove-file').innerText(), /Remove Proofs\?\s+What’s written in it goes too\./);
    await page.waitForTimeout(200);
    await shot(page, `tabs-ask-${options.viewport?.width ?? 1440}`);
    await page.locator('#remove-file button', { hasText: 'Keep it' }).click();
    assert.deepEqual([await asks(), (await tabs()).length], [false, 3]);
    // By keyboard: the first button is the safe one.
    await remove('Proofs').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep it');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.deepEqual(await tabs(), ['Program', 'Invariants']);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'add-file');
    // Back from the button, with its starting text, and gone after a reload only if it was removed.
    await add('Proofs');
    assert.doesNotMatch(await page.locator('.cm-content').textContent(), /mine/);
    await remove('Invariants').click();
    assert.match(await page.locator('.cm-content').textContent(), /default_tactic/, 'the file on screen stays');
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.deepEqual(await tabs(), ['Program', 'Proofs']);
    // Programs with files of their own open with them.
    await open(page, 'Split the bill');
    assert.deepEqual(await tabs(), ['Program', 'Invariants']);
    await remove('Invariants').click();
    assert.equal(await asks(), true, 'it isn’t the starting text');
    await page.click('#remove-go');
    assert.deepEqual(await tabs(), ['Program']);
    await page.click('#programs-button');
    await page.click('#reset-example');
    assert.deepEqual(await tabs(), ['Program', 'Invariants']);
    // The undo of a file goes with its program.
    await remove('Invariants').click();
    await page.click('#remove-go');
    await open(page, 'Maze');
    await page.evaluate(() => document.querySelector('#toast button').click());
    assert.deepEqual(await tabs(), ['Program']);
    await page.context().close();
  }
});
await check('the privacy page, and no cookies', async () => {
  for (const viewport of [{ width: 1440, height: 860 }, { width: 320, height: 568 }]) {
    const { page } = await context({ viewport });
    const answers = [];
    page.on('response', (response) => answers.push(response));
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#welcome-close');
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    if (viewport.width <= 820) await page.click('#more-button');
    await page.locator('footer a:visible, #site a:visible', { hasText: 'Privacy and disclaimer' }).click();
    await page.waitForURL(/privacy/);
    const text = await page.locator('main').innerText();
    for (const words of ['RattleForge never sends them to us or anyone else.', 'RattleForge uses no cookies.', 'Cloudflare hosts this site.', 'Contact Ray at raysaeed.com.', 'No warranty', 'As far as the law allows, we are not liable for any loss or damage from using it.']) assert(text.includes(words), words);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)', 'its style is there');
    await shot(page, `privacy-${viewport.width}`);
    await page.locator('a', { hasText: 'Back to the editor' }).click();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.deepEqual(await page.context().cookies(), []);
    for (const answer of answers) assert.equal((await answer.allHeaders())['set-cookie'], undefined);
    await page.context().close();
  }
});
await check('Prove is as much of a button as Run, and stands out after a run where it has something to check', async () => {
  const color = (page, id) => page.evaluate((it) => getComputedStyle(document.getElementById(it)).backgroundImage !== 'none', id);
  const next = (page) => page.evaluate(() => document.body.dataset.next === 'prove');
  for (const [name, options] of Object.entries({ dark: {}, light: {}, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } })) {
    const { page } = await context(options);
    await page.addInitScript(() => localStorage.getItem('rattleforge.open') ?? localStorage.setItem('rattleforge.open', 'example-halfway'));
    if (name === 'light') await page.addInitScript(() => localStorage.setItem('rattleforge.look', 'light'));
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.deepEqual([await color(page, 'run'), await color(page, 'prove'), await color(page, 'share-button')], [true, true, false]);
    const looks = await page.evaluate(() => ['run', 'prove'].map((id) => { const it = document.getElementById(id); const { fontSize, fontWeight } = getComputedStyle(it); const { width, height } = it.getBoundingClientRect(); return { fontSize, fontWeight, width: Math.round(width), height }; }));
    if (name !== 'phone') assert.deepEqual(looks[1], looks[0], 'the same size and weight');
    else assert.deepEqual([looks[1].fontSize, looks[1].fontWeight, looks[1].height >= 44], [looks[0].fontSize, looks[0].fontWeight, true]);
    // Its letters against both ends of its colors, gold first and green once something is proved (WCAG asks for 4.5).
    const contrast = await page.evaluate(() => {
      const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      const light = (color) => {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((one) => (one / 255 <= 0.04045 ? one / 255 / 12.92 : ((one / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const before = document.body.dataset.proof;
      const looks = [before, 'proved'].map((state) => { document.body.dataset.proof = state; const { color, backgroundImage } = getComputedStyle(document.getElementById('prove')); return { color, backgroundImage }; });
      document.body.dataset.proof = before;
      return looks.flatMap(({ color, backgroundImage }) => backgroundImage.match(/(?:rgb|color)\([^)]+\)/g).map((end) => { const [low, high] = [light(color), light(end)].sort((a, b) => a - b); return (high + 0.05) / (low + 0.05); }));
    });
    assert(contrast.length === 4 && Math.min(...contrast) > 4.5, String(contrast));
    const before = await page.locator('#prove').boundingBox();
    await run(page);
    await page.waitForFunction(() => document.body.dataset.next === 'prove');
    await page.waitForTimeout(250);
    assert.deepEqual([await color(page, 'run'), await color(page, 'prove')], [false, true], 'the only filled one');
    assert.deepEqual(await page.locator('#prove').boundingBox(), before, 'nothing moves');
    await shot(page, `next-prove-${name}`);
    if (name !== 'dark') { await page.context().close(); continue; }
    await run(page);
    await page.waitForFunction(() => document.body.dataset.next === 'prove', null, { timeout: 5000 });
    await page.click('.cm-content');
    await page.keyboard.type(' ');
    assert.equal(await next(page), false, 'an edit ends it');
    await run(page);
    await page.waitForFunction(() => document.body.dataset.next === 'prove');
    await open(page, 'Maze');
    assert.equal(await next(page), false, 'so does another program');
    await run(page);
    await page.waitForTimeout(500);
    assert.equal(await next(page), false, 'and Maze promises nothing');
    await page.context().close();
  }
  const small = await context();
  await small.page.addInitScript(() => { localStorage.setItem('rattleforge.open', 'example-halfway'); Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 }); });
  await small.page.goto(home);
  await small.page.waitForFunction(() => document.body.dataset.state === 'ready');
  await run(small.page);
  await small.page.waitForTimeout(500);
  assert.equal(await next(small.page), false, 'nor on a device that is too small for a proof');
  await small.page.context().close();
});
await check('the list of programs starts with those to prove', async () => {
  for (const viewport of [{ width: 1440, height: 860 }, { width: 390, height: 844 }]) {
    const { page } = await context({ viewport });
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#programs-button');
    assert.deepEqual(await page.locator('#to-prove strong').allTextContents(), ['Halfway', 'Split the bill', 'First line', 'Contracts and macros']);
    assert.equal(await page.locator('#examples strong').count(), 9);
    const text = await page.locator('#programs').innerText();
    assert(text.indexOf('Try Prove on these') > 0 && text.indexOf('Try Prove on these') < text.indexOf('More to run'));
    assert.doesNotMatch(text, /^Contracts$/m);
    await shot(page, `programs-${viewport.width}`);
    await page.fill('#search', 'maze');
    assert.deepEqual([await page.locator('#to-prove-section').isVisible(), await page.locator('#examples-section').isVisible()], [false, true]);
    await page.context().close();
  }
});
await check('the word about a change that can be undone fits a phone', async () => {
  const { page } = await context({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => localStorage.setItem('rattleforge.open', 'example-halfway'));
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  for (const width of [430, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const box = await page.evaluate(() => {
      document.getElementById('toast').hidden = false;
      document.getElementById('toast').firstElementChild.textContent = 'Fixed. Press Prove to check it.';
      const { left, right, bottom, height } = document.getElementById('toast').getBoundingClientRect();
      return { left, right, height, above: document.getElementById('run').getBoundingClientRect().top - bottom };
    });
    assert(box.left >= 0 && box.right <= width && box.height < (width < 340 ? 70 : 54) && box.above >= 0, `${width}: ${JSON.stringify(box)}`);
  }
  await page.context().close();
});
await check('no keyboard shortcuts where there is only a finger', async () => {
  const keys = (page) => page.evaluate(() => [document.getElementById('keys').checkVisibility(), document.getElementById('run-key').checkVisibility(), /press (Ctrl|⌘)/.test(document.getElementById('detail').textContent)]);
  // (1180 wide is a tablet. The last one is a phone that says it can hover, as some do.)
  for (const [options, hovers] of [[{ viewport: { width: 390, height: 844 } }], [{ viewport: { width: 1180, height: 820 } }], [{ viewport: { width: 390, height: 844 } }, true]]) {
    const { page } = await context({ ...options, hasTouch: true, isMobile: true });
    if (hovers) await (await page.context().newCDPSession(page)).send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'coarse' }] });
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#more-button');
    assert.deepEqual(await keys(page), [false, false, false]);
    assert.doesNotMatch(await page.locator('#more').innerText(), /Keys|Ctrl/);
    await page.context().close();
  }
  const { page: desk } = await context();
  await desk.goto(home);
  await desk.waitForFunction(() => document.body.dataset.state === 'ready');
  await desk.click('#more-button');
  assert.deepEqual(await keys(desk), [true, true, true]);
  await desk.context().close();
});
await check('New program, and a name that is changed where it stands', async () => {
  for (const options of [{}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]) {
    const { page } = await context({ permissions: ['clipboard-read', 'clipboard-write'], ...options });
    await page.addInitScript(() => localStorage.getItem('rattleforge.open') ?? localStorage.setItem('rattleforge.open', 'example-halfway'));
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    const title = () => page.locator('#title').innerText();
    const names = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('rattleforge.program.')).map((key) => JSON.parse(localStorage[key]).name).sort());
    const press = (id) => options.hasTouch ? page.tap(id) : page.click(id);
    const rename = async (name, key = 'Enter') => { await press('#name'); await page.fill('#new-name', name); if (key) await page.keyboard.press(key); };
    assert.equal(await page.locator('#name').count(), 0, 'an example keeps its name');
    // What was typed a moment before New is kept.
    await write(page, 'fn main() {} // edited');
    await press('#new-button');
    assert.equal(await title(), 'My program');
    assert.equal(await page.locator('#about').isVisible(), false);
    assert.match(await page.evaluate(() => localStorage['rattleforge.program.example-halfway']), /edited/);
    await rename('  Tax   table ');
    assert.equal(await title(), 'Tax table');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'name');
    await rename('No', 'Escape');
    assert.equal(await title(), 'Tax table');
    await rename('   ');
    assert.equal(await page.locator('#new-name').getAttribute('aria-invalid'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await title(), 'Tax table');
    await rename('Tax table');
    assert.equal(await title(), 'Tax table', 'its own name isn’t in use');
    // A name in use gets a free one. Leaving the field keeps the name too, on the program that it was typed for.
    await press('#new-button');
    await rename('Tax table');
    assert.equal(await title(), 'Tax table 2');
    await rename('Third', null);
    await press('#new-button');
    assert.equal(await title(), 'My program');
    assert.deepEqual(await names(), ['Halfway', 'My program', 'Tax table', 'Third']);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await title(), 'My program');
    await page.context().close();
  }
});
await check('Alt+Enter does just what the Prove button does, in the editor and outside it', async () => {
  const { page } = await context();
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  assert.deepEqual(await page.evaluate(() => [document.getElementById('prove-key').innerText, document.getElementById('prove').getAttribute('aria-keyshortcuts'), [...document.querySelectorAll('#keys dt')].find((one) => one.textContent === 'Prove')?.nextSibling.textContent, document.querySelector('[data-keys=prove]').textContent]), ['Alt ↵', 'Alt+Enter', 'Alt+Enter', 'Alt+Enter']);
  // Only the presses are counted here. What a press does is in proof.mjs.
  await page.evaluate(() => {
    window.presses = 0;
    document.getElementById('prove').addEventListener('click', (event) => { presses++; event.stopImmediatePropagation(); }, true);
  });
  const presses = () => page.evaluate(() => window.presses);
  const text = () => page.locator('.cm-content').innerText();
  await page.click('.cm-content');
  const before = await text();
  await page.keyboard.press('Alt+Enter');
  assert.equal(await presses(), 1);
  assert.equal(await text(), before, 'no new line');
  await page.keyboard.type('\\l');
  await page.waitForSelector('.cm-tooltip-autocomplete');
  await page.keyboard.press('Alt+Enter');
  assert.equal(await presses(), 2, 'with a list of signs open');
  // On another button it proves, and doesn't press that one.
  for (const id of ['share-button', 'new-button', 'prove']) {
    await page.focus(`#${id}`);
    await page.keyboard.press('Alt+Enter');
  }
  assert.equal(await presses(), 5);
  assert.equal(await page.locator('#share').evaluate((one) => one.matches(':popover-open')), false);
  assert.notEqual(await page.locator('#title').innerText(), 'My program');
  await page.click('#tab-input');
  await page.focus('#stdin');
  await page.keyboard.press('Alt+Enter');
  assert.equal(await presses(), 6);
  assert.equal(await page.inputValue('#stdin'), '');
  // AltGr is Ctrl and Alt on Windows. A key that is held down is one press.
  await page.keyboard.press('Alt+Shift+Enter');
  await page.evaluate(() => document.getElementById('prove').hidden = true);
  await page.keyboard.press('Alt+Enter');
  await page.evaluate(() => document.getElementById('prove').hidden = false);
  assert.equal(await presses(), 6, 'other keys, and while a proof runs');
  await page.keyboard.down('Alt');
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.up('Alt');
  assert.equal(await presses(), 7);
  await page.context().close();
});
await check('the files above the code are never cut: with one and with several, whatever the badge says, and with larger letters', async () => {
  const wide = [320, 360, 390, 412, 430, 600, 821, 1024, 1440];
  const HELLO = '#![dialect(Rust)]\n\nfn main() {\n    println!("Hello");\n}\n';
  const texts = { good: HELLO, one: HELLO.replace('println!', 'printn!'), many: HELLO.replace('println!("Hello")', Array.from({ length: 12 }, (_, n) => `nothing${n}();`).join('\n    ')) };
  const said = new Set();
  for (const larger of [1, 1.3, 1.6]) for (const [state, text] of Object.entries(texts)) for (const files of [{}, { 'proofs/Lib.antt': '-- a' }, { 'proofs/Lib.antt': '-- a', 'proofs/Invariants.antt': '-- b', 'specs/Lib.antt': '-- c' }]) {
    const { page } = await context({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(([it]) => { localStorage.setItem('rattleforge.program.it', it); localStorage.setItem('rattleforge.open', 'it'); }, [JSON.stringify({ name: 'It', text, stdin: '', files })]);
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready' && document.getElementById('check').dataset.check !== 'none');
    if (larger > 1) await page.addStyleTag({ content: `.card-head { zoom: ${larger}; }` });
    for (const width of wide) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(50);
      const now = await page.evaluate(() => {
        const files = document.getElementById('files'), box = files.getBoundingClientRect(), first = files.firstElementChild.getBoundingClientRect();
        const { scrollWidth, clientWidth, childElementCount } = files, check = document.getElementById('check'), head = files.parentElement;
        return { cut: scrollWidth - clientWidth, one: childElementCount === 1, firstWhole: first.width <= box.width + 1, fades: files.style.getPropertyValue('--after') !== '0px', says: check.textContent, label: check.getAttribute('aria-label'), past: head.scrollWidth - head.clientWidth };
      });
      const where = `${state}, ${Object.keys(files).length} more files, letters ${larger}, ${width} wide: ${JSON.stringify(now)}`;
      assert(now.firstWhole && (!now.one || now.cut <= 0), where);
      assert.equal(now.fades, now.cut > 0, where);
      assert(now.past <= 0, where);
      assert.match(now.label, state === 'good' ? /^Code compiles$/ : /^\d+ mistakes?$/, where);
      if (state !== 'good' && larger === 1 && now.cut > 0) assert.match(now.says, /^\d+/, where);
      if (width === 1440 && larger === 1) assert.equal(now.says, now.label, where);
      if (larger === 1) said.add(`${now.says || 'a dot'}`);
      if (larger === 1 && width === 390) await shot(page, `files-${state}-${Object.keys(files).length}`);
    }
    await page.context().close();
  }
  return [...said].join(', ');
});
await check('a promise with the signs of Rust gets a hint while typing, and one press puts it right', async () => {
  for (const options of [{}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]) {
    const { page } = await context({ permissions: ['clipboard-read', 'clipboard-write'], ...options });
    await page.addInitScript(() => localStorage.getItem('rattleforge.open') ?? localStorage.setItem('rattleforge.open', 'example-halfway'));
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await write(page, 'fn larger(a: i32, b: i32) -> i32\n    ensures { a <= result && b <= result }\n{\n    if a > b { a } else { b }\n}\nfn main() {}\n');
    const note = page.locator('.hint-note'), code = () => page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('rattleforge.program.'))[1]).text);
    await note.waitFor();
    assert.match(await note.innerText(), /^Write it as a ≤ℤ result × b ≤ℤ result\s*Fix$/);
    await page.waitForFunction(() => document.getElementById('check').textContent === '1 hint for Prove');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click('#check');
    await page.waitForFunction(() => document.getElementById('no-mistakes').textContent.startsWith('The code compiles.'));
    assert.match(await page.locator('#pane-mistakes').innerText(), /The code compiles\. Before you press Prove, write this promise another way:\s+Line 2\s+Write it as[^]*which end in ℤ\.\s+Fix it for me/);
    await page.click('#mistakes .ghost');
    await page.waitForFunction(() => document.getElementById('check').textContent === 'Code compiles');
    assert.equal(await note.count(), 0);
    await page.waitForTimeout(900);
    assert.match(await code(), /ensures \{ a ≤ℤ result × b ≤ℤ result \}/);
    // One undo takes it back. Without the setting, nothing is said while typing.
    await page.click('.cm-content');
    await page.keyboard.press('Control+z');
    await note.waitFor();
    await page.click('#more-button');
    await page.click('label:has(#live)');
    assert.equal(await note.count(), 0);
    await page.context().close();
  }
});
await check('a click on a note puts the cursor in its line, and long lines go under the line numbers', async () => {
  const { page } = await context({ permissions: ['clipboard-read', 'clipboard-write'] });
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  await page.click('#welcome-close');
  await write(page, `fn main() {\n    let a = 1;\n    nothing();\n    println!("${'long '.repeat(60)}");\n}\n`);
  await page.locator('.mistake-note').first().click();
  assert.match(await page.locator('#cursor').innerText(), /^Line 3,/);
  await page.evaluate(() => { document.querySelector('.cm-scroller').scrollLeft = 300; });
  // What is on top over the numbers is their own column, and nothing shows through it.
  const [on, alpha] = await page.evaluate(() => {
    const gutters = document.querySelector('.cm-gutters'), { left, width, top } = gutters.getBoundingClientRect();
    const canvas = new OffscreenCanvas(1, 1).getContext('2d');
    canvas.fillStyle = getComputedStyle(gutters).backgroundColor;
    canvas.fillRect(0, 0, 1, 1);
    return [!!document.elementFromPoint(left + width / 2, top + 95)?.closest('.cm-gutters'), canvas.getImageData(0, 0, 1, 1).data[3]];
  });
  assert.deepEqual([on, alpha], [true, 255]);
  await page.context().close();
});
await check('a bin on each program of the reader’s own asks first, and the menu stays open', async () => {
  for (const options of [{}, { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true }]) {
    const { page } = await context(options);
    await page.addInitScript(() => {
      if (localStorage.getItem('rattleforge.open')) return;
      for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) localStorage.setItem(`rattleforge.program.${name}`, JSON.stringify({ name, text: `// ${name}\nfn main() {}\n`, stdin: '', files: {} }));
      localStorage.setItem('rattleforge.open', 'Gamma');
    });
    await page.goto(home);
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    await page.click('#programs-button');
    const names = () => page.locator('#own-programs strong').allInnerTexts(), bin = (name) => page.getByRole('button', { name: `Delete ${name}`, exact: true });
    const focus = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent);
    const stored = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('rattleforge.program.')).length);
    assert.deepEqual(await names(), ['Alpha', 'Beta', 'Delta', 'Gamma']);
    assert.equal(await page.locator('.bin').count(), 4, 'none on the examples');
    const { width, height } = await bin('Beta').boundingBox();
    assert(width >= 44 && height >= 44, `${width} x ${height}`);
    await bin('Beta').click();
    const ask = page.getByRole('alertdialog', { name: 'Delete Beta?' });
    assert.match(await ask.innerText(), /This deletes it from this device for good\.\s+Delete\s+Cancel/);
    assert.equal(await focus(), 'Cancel');
    await page.keyboard.press('Escape');
    assert.deepEqual([await stored(), await focus(), await page.locator('#programs').isVisible()], [4, 'Delete Beta', true]);
    // Two in a row, the second by keys, and then the one that is open.
    await bin('Beta').click();
    await ask.getByRole('button', { name: 'Delete' }).click();
    assert.deepEqual([await stored(), await focus(), await names()], [3, 'Delete Delta', ['Alpha', 'Delta', 'Gamma']]);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    assert.deepEqual([await stored(), await focus(), await page.locator('#deleted').innerText()], [2, 'Delete Gamma', 'Delta is deleted.']);
    await bin('Gamma').click();
    await page.locator('.ask .danger').click();
    assert.deepEqual([await stored(), await names(), await page.locator('#title').innerText(), await page.locator('#programs').isVisible()], [1, ['Alpha'], 'Alpha', true]);
    await bin('Alpha').click();
    await page.locator('.ask .danger').click();
    assert.deepEqual([await stored(), await names(), await page.locator('#title').innerText(), await page.locator('#programs').isVisible()], [0, [], 'Halfway', true]);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.state === 'ready');
    assert.equal(await stored(), 0, 'nothing brings them back');
    await page.context().close();
  }
});
await check('Run stands before Prove on a computer, for the eye and for the Tab key', async () => {
  const { page } = await context();
  await page.addInitScript(() => localStorage.setItem('rattleforge.open', 'example-halfway'));
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
  for (const width of [821, 900, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const [run, prove] = [await page.locator('#run').boundingBox(), await page.locator('#prove').boundingBox()];
    assert(run.x + run.width <= prove.x && Math.abs(run.y - prove.y) < 1, `${width}`);
  }
  await page.focus('#run');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'prove');
  await page.context().close();
});

part = process.env.PART; // (both halves)
await check('nothing asked of another site, and no errors in the console', () => {
  assert.deepEqual(outside, []);
  assert.deepEqual([...new Set(problems)], []);
});
console.log(`${browser.version()}: ${passed} passed, ${failed} failed`);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
