// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Does every lesson in the built page, in a real Chrome or Chromium, with the page's own Run and Prove. The programs
// that a lesson calls wrong have to be refused, and those that it calls right have to be proved.
//
//   CHROME=path/to/chrome node tests/lessons.mjs [SCREENSHOT_DIR]
//
// PART=do does the lessons as they are meant, PART=ways does them in other ways, and PART=around tests what is around
// them. They can run at once. The first two take about 2 GB each.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { lessons } from '../src/lessons.ts';
import { open, serve, write } from './browser.mjs';

const executablePath = process.env.CHROME;
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const requests = [];
const { server, home } = await serve((path) => requests.push(path));
const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
let passed = 0;
let failed = 0;
const problems = [];

async function part(name, job) {
  if (process.env.PART && process.env.PART !== name) return;
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  const context = await chromium.launchPersistentContext(profile, { executablePath, args, viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] });
  context.setDefaultTimeout(8000);
  await job(await visit(context), context);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
async function visit(context, { saved, init, size } = {}) {
  const page = await context.newPage();
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  if (size) await page.setViewportSize(size);
  if (init) await page.addInitScript(init);
  if (saved) {
    await page.goto(`${home}icon.svg`);
    await page.evaluate((items) => { localStorage.clear(); for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value); }, saved);
  }
  await page.goto(home);
  await ready(page);
  return page;
}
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
const ready = (page) => page.waitForFunction(() => document.body.dataset.state === 'ready');
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const title = (page) => page.locator('#title').textContent();
const said = (page) => page.locator('#lesson-text').innerText();
const noted = (page) => page.locator('#lesson-note').innerText();
const code = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n'));
const plain = (text) => text.replaceAll('`', '').replaceAll('{Prove}', 'Prove');
const own = (page) => page.evaluate(() => document.body.dataset.proof);
async function run(page) {
  await page.click('#run');
  await page.waitForFunction(() => document.body.dataset.state === 'finished');
}
/** Waits for the answer about the program's own code. The final check may go on after that. */
async function prove(page) {
  await page.waitForFunction(() => !document.getElementById('prove').hidden, null, { timeout: 60000 });
  const began = Date.now();
  await page.click('#prove');
  await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof), null, { timeout: 90000 });
  return (Date.now() - began) / 1000;
}
const go = async (page, number) => { await page.locator('#lesson-list button').nth(number - 1).click(); };

// One of the reader's own.
const PROGRAM = { name: 'Mine', text: '#![dialect(Rust)]\n\nfn main() {\n    println!("mine");\n}\n', stdin: '', files: {} };

await part('do', async (page) => {
  const times = [];
  await check('a new reader sees Halfway, and a way to the lessons', async () => {
    assert.equal(await title(page), 'Halfway');
    assert.equal(await page.locator('#lessons-start').innerText(), 'New here? Five lessons');
    await shot(page, '1-first-view');
    await page.click('#lessons-start');
    assert.equal(await title(page), lessons[0].name);
    assert.equal(await page.locator('#about').innerText(), 'Lesson 1 of 5');
    await shot(page, '2-lesson-1');
  });
  await check('lesson 1, typed by hand', async () => {
    const [first, second] = lessons[0].steps;
    assert.equal(await said(page), plain(first.say));
    await run(page);
    assert.match(await page.locator('#output').textContent(), /30 dollars off: 70\n/);
    assert.equal(await said(page), plain(second.say));
    await shot(page, '3-lesson-1-promise');
    await page.locator('.cm-line', { hasText: 'fn to_pay' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('    ensures { result <= ');
    assert.match(await noted(page), /Contracts write ≤, not <=/);
    for (let n = 0; n < 3; n++) await page.keyboard.press('Backspace');
    await page.keyboard.type('\\le');
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    await page.keyboard.type(' price');
    assert.equal(await said(page), plain(lessons[0].end), await code(page));
    assert.equal(await page.locator('#lesson-list [data-done]').count(), 1);
  });
  await check('lesson 2 tells of the download first, and Run works during it', async () => {
    await page.click('#lesson-next');
    await page.waitForFunction(() => /downloads up to \d+ MB/.test(document.getElementById('lesson-note').textContent));
    const note = await noted(page);
    assert.deepEqual(requests.filter((path) => path.endsWith('.zst')), []);
    await shot(page, '4-lesson-2-before');
    await page.click('#prove');
    await page.waitForFunction(() => document.body.dataset.proof === 'load');
    assert.match(await noted(page), /on its way/);
    await run(page);
    await shot(page, '5-lesson-2-loading');
    await page.waitForFunction(() => document.body.dataset.proof === 'proved', null, { timeout: 90000 });
    assert.equal(await said(page), plain(lessons[1].end));
    await page.click('#tab-proof');
    await shot(page, '6-lesson-2-proved');
    return note;
  });
  for (const [index, lesson] of lessons.entries()) {
    if (index < 1) continue;
    await check(`lesson ${index + 1}, with its buttons`, async () => {
      if (index === 1) { await page.click('#lesson-again'); } else await page.click('#lesson-next');
      assert.equal(await title(page), lesson.name);
      const took = [];
      for (const [number, step] of lesson.steps.entries()) {
        assert.equal(await said(page), plain(step.say));
        if (step.code) {
          assert.equal(await page.locator('#lesson-code').innerText(), step.code);
          await page.click('#lesson-write');
          assert((await code(page)).includes(step.code));
        }
        if (step.wants === 'write') continue;
        if (step.code) assert.equal(await said(page), plain(step.say), 'writing it is not proving it');
        await page.evaluate(() => { document.getElementById('proof-status').textContent = ''; });
        took.push(await prove(page));
        assert.equal(await own(page), step.wants);
        // What a reader without Prove is told has to be what Prove says here.
        const pane = (await page.locator('#pane-proof').innerText()).replace(/\s+/g, ' ');
        for (const sentence of step.answer.replaceAll('`', '').split(/(?<=\.) /)) {
          const words = sentence.replace(/\.$/, '').replace('For example,', 'For example').replace(/^Line (\d+): /, 'Line $1 ');
          if (index === 3 && number === 2 && words !== 'Contracts proved') {
            assert.match(pane, /to_pay When it returns result ≤ price Always free of panics As long as coupon ≤ price/);
          } else assert(pane.includes(words), `${words} / ${pane}`);
        }
        if (step.wants === 'open') await shot(page, `lesson-${index + 1}-refused`);
      }
      assert.equal(await said(page), plain(lesson.end));
      await shot(page, `lesson-${index + 1}-end`);
      const read = [...lesson.steps.flatMap(({ say, code: it = '', note = '' }) => [say, it, note]), lesson.end].join(' ').split(/\s+/).length;
      times.push(`lesson ${index + 1}: ${read} words, Prove ${took.map((it) => it.toFixed(0)).join(' + ')} s`);
      return times.at(-1);
    });
  }
  await check('all are done, and the last one leads to Halfway', async () => {
    assert.equal(await page.locator('#lesson-list [data-done]').count(), 5);
    assert.equal(await page.locator('#lesson-next').innerText(), 'Open Halfway');
    await page.click('#lesson-next');
    assert.equal(await title(page), 'Halfway');
    assert(!await page.locator('#lesson').isVisible());
    assert(!await page.locator('#lessons-start').isVisible());
  });
});

await part('ways', async (first, context) => {
  await first.close();
  const [, , , forgotten] = lessons;
  const page = await visit(context, { saved: {
    'rattleforge.open': 'lesson-prove',
    'rattleforge.program.lesson-forgotten': JSON.stringify({ ...PROGRAM, name: forgotten.name, text: forgotten.steps[1].write.edit(forgotten.start) }),
    'rattleforge.lessons': JSON.stringify({ at: { 'lesson-forgotten': 3 }, done: ['lesson-forgotten'], from: '' }),
  } });
  await check('what lesson 4 says to try at its end', async () => {
    await go(page, 4);
    assert.equal(await said(page), plain(lessons[3].end), 'a lesson that was done shows its end');
    await page.locator('.cm-line', { hasText: 'println!' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('println!("{}", to_pay(20, 50));');
    await prove(page);
    assert.match((await page.locator('#pane-proof').innerText()).replace(/\s+/g, ' '), /Line 14 This call of to_pay isn’t shown to give what to_pay needs coupon ≤ price Here price = 20, coupon = 50/);
  });
  await check('what lesson 5 says of a promise that says too little', async () => {
    await go(page, 5);
    await page.click('#lesson-again');
    await prove(page);
    assert.equal(await own(page), 'proved');
    assert.equal(await said(page), plain(lessons[4].steps[0].say), 'that isn’t what the lesson asks for');
  });
  await check('nobody passes lesson 2 without its promise', async () => {
    await go(page, 2);
    await page.click('#lesson-again');
    await write(page, lessons[1].start.replace('result ≤ price', '0 ≤ result'));
    await prove(page);
    assert.equal(await own(page), 'proved');
    assert.equal(await said(page), plain(lessons[1].steps[0].say));
    assert.match(await noted(page), /doesn’t have it now/);
  });
  await check('another way to do lesson 4', async () => {
    await go(page, 4);
    await page.click('#lesson-again');
    await prove(page);
    await write(page, lessons[3].start.replace('price - coupon', 'if coupon < price { price - coupon } else { 0 }'));
    assert.equal(await said(page), plain(lessons[3].steps[1].say));
    await prove(page);
    assert.equal(await said(page), plain(lessons[3].end));
  });
});

await part('around', async (first, context) => {
  await first.close();
  await check('whoever used the page before gets the program that was open', async () => {
    const before = await visit(context, { saved: { 'rattleforge.open': 'example-contracts' } });
    assert.equal(await title(before), 'Split the bill');
    await before.close();
    const own = await visit(context, { saved: { 'rattleforge.open': 'one', 'rattleforge.program.one': JSON.stringify(PROGRAM) } });
    assert.equal(await title(own), 'Mine');
    assert(!await own.locator('#lessons-start').isVisible(), 'no invitation beside the reader’s own program');
    await own.close();
  });
  await check('a lesson leaves the reader’s programs alone, and keeps its place', async () => {
    const page = await visit(context, { saved: { 'rattleforge.open': 'one', 'rattleforge.program.one': JSON.stringify(PROGRAM) } });
    await page.click('#programs-button');
    assert.match(await page.locator('#lessons-row').innerText(), /^Lessons\s+Make a promise, prove it, break it, fix it$/);
    await shot(page, 'programs');
    await page.keyboard.press('Escape');
    await open(page, 'Lessons');
    await run(page);
    await page.click('#lesson-write');
    await page.click('#lesson-next');
    await go(page, 3);
    await page.click('#lesson-write');
    assert.match(await code(page), /price \+ coupon/);
    await page.click('#programs-button');
    assert.deepEqual(await page.locator('#own-programs strong').allTextContents(), ['Mine']);
    assert.match(await page.locator('#lessons-row').innerText(), /1 of 5 done/);
    assert(!await page.locator('#rename').isVisible());
    await page.keyboard.press('Escape');
    await page.reload();
    await ready(page);
    assert.equal(await title(page), 'Break it');
    assert.match(await code(page), /price \+ coupon/);
    assert.equal(await said(page), plain(lessons[2].steps[1].say));
    await page.click('#lesson-leave');
    assert.equal(await title(page), 'Mine');
    assert.equal(await code(page), PROGRAM.text);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('rattleforge.program.one'))).text, PROGRAM.text);
    await open(page, 'Lessons');
    assert.equal(await title(page), 'Prove it', 'the first one that isn’t done');
    await go(page, 3);
    assert.equal(await said(page), plain(lessons[2].steps[1].say));
    await page.click('#programs-button');
    await page.click('#reset-example');
    assert.equal(await said(page), plain(lessons[2].steps[0].say), 'put back as it was, it starts over');
    await page.close();
  });
  await check('a program that is deleted meanwhile', async () => {
    const page = await visit(context, { saved: { 'rattleforge.open': 'lesson-prove', 'rattleforge.lessons': JSON.stringify({ at: {}, done: ['no-such'], from: 'gone' }) } });
    await page.click('#lesson-leave');
    assert.equal(await title(page), 'Halfway');
    await page.evaluate(() => localStorage.setItem('rattleforge.lessons', '{broken'));
    await page.reload();
    await ready(page);
    await page.click('#lessons-start');
    assert.equal(await title(page), lessons[0].name);
    await page.close();
  });
  await check('two buttons: the words follow the button’s name', async () => {
    const page = await visit(context, { saved: { 'rattleforge.open': 'lesson-prove', 'rattleforge.buttons': 'two' } });
    assert.match(await said(page), /Press Prove code\.$/);
    await page.close();
  });
  for (const [name, init, words] of [
    ['a browser that can’t prove', () => { WebAssembly.validate = () => false; }, /Prove doesn’t work in this browser/],
    ['a device with little memory', () => { Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 }); }, /about 4 GB of memory/],
  ]) {
    await check(`${name} says so, and can read every lesson to its end`, async () => {
      const page = await visit(context, { init, saved: { 'rattleforge.open': 'example-halfway' }, size: { width: 390, height: 844 } });
      const before = requests.length;
      await page.click('#lessons-start');
      await page.waitForFunction(() => !document.getElementById('lesson-note').hidden);
      assert.match(await noted(page), words);
      if (name.startsWith('a browser')) await shot(page, 'phone-cannot-prove');
      for (const lesson of lessons) {
        assert.equal(await title(page), lesson.name);
        for (const step of lesson.steps) {
          assert.equal(await said(page), plain(step.say));
          if (step.code) await page.click('#lesson-write');
          if (step.wants === 'run') await run(page);
          if (!step.answer) continue;
          await page.waitForFunction(() => !document.getElementById('lesson-read').hidden);
          await page.click('#lesson-read');
          assert.equal(await noted(page), plain(`Prove would say: ${step.answer}`));
          assert.equal(await page.locator('#seal-text').textContent(), 'Not proved');
        }
        assert.equal(await said(page), plain(lesson.end));
        if (lesson !== lessons.at(-1)) await page.click('#lesson-next');
      }
      assert.deepEqual(requests.slice(before).filter((path) => path.endsWith('.zst')), []);
      await page.close();
    });
  }
  await check('every size', async () => {
    const page = await visit(context, { saved: { 'rattleforge.look': 'light' } });
    const sizes = [[320, 568], [360, 740], [390, 844], [600, 900], [820, 1100], [821, 700], [1024, 700], [1440, 900], [2560, 1400]];
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      for (const lesson of [null, ...lessons]) {
        await page.evaluate((id) => localStorage.setItem('rattleforge.open', id), lesson?.id ?? 'example-halfway');
        await page.evaluate(() => localStorage.removeItem('rattleforge.lessons'));
        await page.reload();
        await ready(page);
        if (lesson?.steps[0].wants === 'run') { await run(page); if (width <= 820) await page.click('#show-code'); }
        const wrong = await page.evaluate(() => {
          const found = [];
          if (document.documentElement.scrollWidth > innerWidth) found.push('scrolls sideways');
          if (document.body.scrollHeight > innerHeight + 1) found.push(`the page is ${document.body.scrollHeight} high`);
          for (const one of document.querySelectorAll('#lessons-start, #lesson *')) {
            if (!one.checkVisibility()) continue;
            const box = one.getBoundingClientRect();
            if (box.left < 0 || box.right > innerWidth + .5) found.push(`${one.id || one.tagName} sticks out`);
            if (one.tagName === 'BUTTON' && innerWidth <= 820 && box.height < 32) found.push(`${one.id} is ${box.height} high`);
          }
          const name = document.getElementById('title');
          if (innerWidth >= 360 && name.scrollWidth > name.clientWidth) found.push('the title is cut');
          const room = document.getElementById('code').clientHeight;
          if (room < 110) found.push(`code is ${room} high`);
          return found;
        });
        assert.deepEqual(wrong, [], `${width} by ${height}, ${lesson?.name ?? 'Halfway'}`);
        if (width === 390 && !lesson) await shot(page, 'phone-first-view');
        if (width === 390 && lesson === lessons[0]) await shot(page, 'phone-lesson-1');
        if (width === 390 && lesson === lessons[4]) await shot(page, 'phone-lesson-5');
        if (width === 1440 && lesson === lessons[4]) await shot(page, 'light-lesson-5');
      }
    }
    await page.close();
    return `${sizes.length} sizes, each lesson`;
  });
  await check('the keyboard alone', async () => {
    const page = await visit(context, { saved: { 'rattleforge.open': 'example-halfway' } });
    const at = () => page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label') || document.activeElement.className);
    await page.focus('#lessons-start');
    await page.keyboard.press('Enter');
    assert.equal(await at(), 'lesson');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await at(), 'run');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    await page.keyboard.press('Tab');
    assert.equal(await at(), 'lesson-write');
    await page.keyboard.press('Enter');
    assert.equal(await at(), 'lesson-next');
    await page.keyboard.press('Enter');
    assert.equal(await title(page), 'Prove it');
    assert.equal(await at(), 'lesson');
    await page.keyboard.press('Tab');
    assert.equal(await at(), 'Lesson 1, Write a promise, done');
    for (let n = 0; n < 5; n++) await page.keyboard.press('Tab');
    assert.equal(await at(), 'lesson-leave');
    await page.keyboard.press('Enter');
    assert.equal(await title(page), 'Halfway');
    assert.equal(await at(), 'lessons-start');
    await page.close();
  });
});

await check('no errors in the console', () => assert.deepEqual([...new Set(problems)].filter((text) => !/no library proofs/.test(text)), []));
console.log(`${passed} passed, ${failed} failed`);
server.close();
process.exit(failed ? 1 : 0);
