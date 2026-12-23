// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The picture of a proof, in the built page and a real Chrome or Chromium.
//
//   CHROME=path/to/chrome node tests/picture.mjs [PICTURE_DIR]
//
// PART=drawn uses a stand-in for the prover that accepts what it's told to, for the drawing and for when a picture may be
// had. PART=real proves programs, so its pictures are true ones.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { open, serve, write } from './browser.mjs';

const pictures = process.argv[2];
if (pictures) mkdirSync(pictures, { recursive: true });
const requests = [];
const { server, home } = await serve((path) => requests.push(path));
const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
const problems = [];
let passed = 0;
let failed = 0;

async function part(name, job) {
  if (process.env.PART && process.env.PART !== name) return;
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  // (sw.js would answer in place of the prover that this puts in)
  const context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block', executablePath: process.env.CHROME, args, viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
  await job(page);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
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
const start = async (page) => {
  await page.goto(home);
  await page.waitForFunction(() => document.body.dataset.state === 'ready');
};
async function prove(page, button = '#prove') {
  await page.click(button);
  await page.waitForFunction(() => !['load', 'work'].includes(document.body.dataset.proof) && !['load', 'work'].includes(document.body.dataset.whole), null, { timeout: 240000 });
  return page.evaluate(() => document.body.dataset.proof);
}
const visible = (page) => page.locator('#picture').isVisible();
const words = (page) => page.locator('#picture-canvas').getAttribute('aria-label');
const drawn = (page, text) => page.waitForFunction((wanted) => document.getElementById('picture-canvas').ariaLabel?.includes(wanted), text);
const fresh = async (page, text) => { await page.click('#programs-button'); await page.click('#new-program'); await write(page, text); };
/** Saves the picture as a reader would, and gives its size. */
async function save(page, name) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save-picture')]);
  const bytes = readFileSync(await download.path());
  assert.equal(bytes.toString('latin1', 1, 4), 'PNG');
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  // X shows these in full, and takes up to 5 MB.
  assert(width / height <= 2 && width / height >= 0.7499, `${width} by ${height}`);
  assert(bytes.length < 5e6, `${bytes.length} bytes`);
  if (pictures) writeFileSync(join(pictures, `${name}.png`), bytes);
  return { file: download.suggestedFilename(), width, height, size: `${width} by ${height}, ${Math.round(bytes.length / 1000)} kB` };
}
const program = (...functions) => `#![dialect(Rust)]\n\n${functions.join('\n\n')}\n\nfn main() {}\n`;
const HALF = '/// Never wrong, says the comment.\nfn half(n: u32) -> u32\n    ensures { result * 2 ≤ n }\n{\n    n / 2\n}';

await part('drawn', async (page) => {
  /** What the stand-in answers, for the program's own code and for the library code. */
  const answer = (own, whole) => page.evaluate((it) => { globalThis.answers = it; }, { own, whole });
  await page.route(/prover-wasm\/page\.mjs$/, (route) => route.fulfill({ contentType: 'text/javascript', headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' }, body: `
    const give = (outcome) => ({ outcome, text: '', message: '', kind: '', theorem: outcome === 'accepted' ? new Uint8Array(1) : null, times: { theorem: 1000, verdict: 1000 }, memory: {} });
    export const missing = () => [];
    export const removeProver = async () => {};
    export const loadProver = async () => ({ held: async () => ({ own: { done: 1, total: 1 }, whole: { done: 1, total: 1 } }), prove: async () => give(answers.own), verify: async (theorem, { onStage }) => { onStage('verdict'); await answers.hold; return give(answers.whole); } });` }));
  await start(page);

  await check('no picture before a proof, nor of a refused one', async () => {
    assert(!await visible(page));
    await answer('refused', 'refused');
    await fresh(page, program(HALF));
    assert.equal(await prove(page), 'open');
    assert(!await visible(page));
  });
  await check('the code is proved, and the library code is trusted', async () => {
    await answer('accepted', 'refused');
    assert.equal(await prove(page), 'proved');
    await drawn(page, 'half');
    const said = await words(page);
    assert.match(said, /For every input, what ensures says holds when it returns\./);
    assert.match(said, /^The picture: this code is proved[^]*This trusts that Rattle’s library code does what it says\./);
    assert.match(said, /may still panic or run forever/);
    assert.doesNotMatch(said, /library code that the program uses/);
    assert(!await page.locator('#picture-choice').isVisible());
    const { file, size } = await save(page, 'short');
    assert.equal(file, 'rattleforge-half.png');
    assert.equal(await page.locator('#picture-said').textContent(), 'Saved as rattleforge-half.png.');
    return size;
  });
  await check('an edit takes it away, and an undo gives it back', async () => {
    await page.click('#show-code', { force: true }).catch(() => {});
    await page.locator('.cm-line', { hasText: 'n / 2' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' + 1');
    assert(!await visible(page));
    // Not even a press that comes from elsewhere gets one.
    const waited = page.waitForEvent('download', { timeout: 1000 }).then(() => true, () => false);
    await page.evaluate(() => document.getElementById('save-picture').click());
    assert.equal(await waited, false);
    for (let n = 0; n < 8 && !await visible(page); n++) await page.keyboard.press('Control+z');
    assert(await visible(page));
    await drawn(page, 'half');
  });
  await check('another program takes it away', async () => {
    await open(page, 'Maze');
    assert(!await visible(page));
  });
  await check('the library code, only once it has passed', async () => {
    await page.evaluate(() => { globalThis.answers = { own: 'accepted', whole: 'accepted', hold: new Promise((done) => { globalThis.release = done; }) }; });
    await fresh(page, program(HALF));
    assert.equal(await prove(page), 'proved');
    await page.click('#check-library');
    await page.waitForFunction(() => document.body.dataset.whole === 'work');
    await drawn(page, 'half');
    assert.match(await words(page), /This trusts that/);
    await page.evaluate(() => release());
    await drawn(page, 'The library code that the program uses is proved too.');
    assert.doesNotMatch(await words(page), /This trusts that/);
    await save(page, 'whole');
  });
  await check('a choice between functions, by keyboard, and what isn’t shown', async () => {
    await answer('accepted', 'refused');
    await fresh(page, program(HALF, '#[never_panics]\nfn low(n: u32) -> u32 {\n    n & 7\n}', '#[total]\nfn one(n: u32) -> u32\n    requires { n ≤ 1 }\n    ensures { result ≡ specs.top }\n{\n    1\n}'));
    await prove(page);
    await drawn(page, 'half');
    assert.match(await words(page), /Also proved, but not shown: 2 more promises in this program/);
    await page.focus('#picture-function');
    await page.keyboard.press('ArrowDown');
    await drawn(page, 'function low');
    assert.match(await words(page), /For every input, it never panics\..*may still run forever/);
    await page.keyboard.press('ArrowDown');
    await drawn(page, 'function one');
    const said = await words(page);
    assert.match(said, /For every input that requires allows, it ends, never panics, and does what ensures says\./);
    assert.doesNotMatch(said, /may still/);
    await page.keyboard.press('Tab');
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    assert.equal(download.suggestedFilename(), 'rattleforge-one.png');
  });
  await check('copying', async () => {
    await page.click('#copy-picture');
    await page.waitForFunction(() => document.getElementById('picture-said').textContent.startsWith('Copied'));
    const copied = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const image = await createImageBitmap(await item.getType('image/png'));
      return [image.width, image.height];
    });
    const { width, height } = await save(page, 'copied');
    assert.deepEqual(copied, [width, height]);
  });
  const LONG = `#[never_panics]\npub fn long(n: u32) -> u32\n    requires { n ≤ 100 }\n    ensures { result ≤ n }\n{\n${Array.from({ length: 60 }, (_, n) => `    let step_${n} = n / ${n + 1}; // step ${n}`).join('\n')}\n    n\n}`;
  await check('a long function is cut, and says so', async () => {
    await fresh(page, program(LONG));
    await prove(page);
    await drawn(page, 'long');
    const { width, height, size } = await save(page, 'long');
    assert(Math.abs(width / height - 0.75) < 0.02, size);
    return size;
  });
  await check('long lines, a method, and letters that hide or turn text', async () => {
    await fresh(page, program(`struct Stack;\n\nimpl Stack {\n    #[never_panics]\n    fn describe_the_largest_of_them(first_number: u32, second_number: u32, third_number: u32, separator: &'static str) -> u32\n        ensures { (first_number ≤ result) × (second_number ≤ result) × (third_number ≤ result) }\n    {\n\t\tlet words = "sixty_letters_with_no_space_sixty_letters_with_no_space_sixty_letters";\n        let turned = "a\u202eb\u2066c 😀 é 漢字";\n        first_number.max(second_number).max(third_number)\n    }\n}`));
    await prove(page);
    await drawn(page, 'describe_the_largest_of_them');
    await save(page, 'wide');
  });
  await check('a contract that is too long for a picture', async () => {
    await fresh(page, program(`fn much(n: u32) -> u32\n${Array.from({ length: 50 }, (_, k) => `    ensures { result ≤ n + ${k} }`).join('\n')}\n{\n    n\n}`, HALF));
    await prove(page);
    await page.waitForFunction(() => document.getElementById('picture-said').textContent.includes('too long for a picture'));
    assert(await page.locator('#save-picture').isDisabled() && await page.locator('#copy-picture').isDisabled());
    assert(!await page.locator('#picture-canvas').isVisible());
    await page.selectOption('#picture-function', { index: 1 });
    await drawn(page, 'function half');
    await save(page, 'after-much');
  });
  await check('it has the look of the page', async () => {
    const look = () => page.evaluate(() => document.getElementById('picture-canvas').toDataURL());
    const before = await look();
    await page.click('#more-button');
    await page.locator('#theme label', { hasText: 'Light' }).click();
    await page.keyboard.press('Escape');
    for (let n = 0; n < 50 && await look() === before; n++) await page.waitForTimeout(100);
    const red = await page.evaluate(() => document.getElementById('picture-canvas').getContext('2d').getImageData(5, 300, 1, 1).data[0]);
    assert(red > 200, `${red}`);
    await save(page, 'light');
  });
  await check('on a phone', async () => {
    for (const width of [430, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      if (!await visible(page)) await page.click('#show-results');
      const past = await page.evaluate(() => [...document.querySelectorAll('#picture *')].filter((one) => one.checkVisibility() && one.getBoundingClientRect().right > innerWidth - 8).map((one) => one.id || one.tagName));
      assert.deepEqual(past, [], `${width} wide`);
      const small = await page.evaluate(() => [...document.querySelectorAll('#picture button, #picture select')].filter((one) => one.getBoundingClientRect().height < 40).map((one) => one.id));
      assert.deepEqual(small, []);
      if (width === 390 && pictures) {
        await page.locator('#picture').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(pictures, 'page-phone.png') });
      }
    }
    await save(page, 'phone');
  });
});

const DAYS = `#![dialect(Rust)]

/// How many days a month has.
#[never_panics]
fn days_in_month(year: u32, month: u32) -> u32
    requires { (1 ≤ month) × (month ≤ 12) }
    ensures { (28 ≤ result) × (result ≤ 31) }
{
    // A leap year comes every four years, but
    // not in most years that end a century.
    let leap = if year % 400 == 0 {
        true
    } else if year % 100 == 0 {
        false
    } else {
        year % 4 == 0
    };

    if month == 2 {
        if leap {
            29
        } else {
            28
        }
    } else if month == 4 {
        30
    } else if month == 6 {
        30
    } else if month == 9 {
        30
    } else if month == 11 {
        30
    } else {
        31
    }
}

fn main() {
    println!("February 2028 has {} days", days_in_month(2028, 2));
}
`;
await part('real', async (page) => {
  await start(page);
  const real = async (name, wanted) => {
    assert.equal(await prove(page), 'proved', await page.locator('#pane-proof').innerText());
    await drawn(page, wanted);
    const before = requests.length;
    const { size } = await save(page, name);
    assert.deepEqual(requests.slice(before), [], 'a picture asks the network for nothing');
    return `${size}, library ${await page.evaluate(() => document.body.dataset.whole)}`;
  };
  await check('an example', async () => {
    await open(page, 'Split the bill');
    return real('split-the-bill', 'split_bill');
  });
  if (pictures) await page.screenshot({ path: join(pictures, 'page.png') });
  await check('its other function', async () => {
    await page.selectOption('#picture-function', { index: 1 });
    await drawn(page, 'function larger');
    return (await save(page, 'larger')).size;
  });
  await check('with the library code', async () => {
    await prove(page, '#check-library');
    assert.equal(await page.evaluate(() => document.body.dataset.whole), 'passed');
    await drawn(page, 'is proved too');
    return (await save(page, 'with-library')).size;
  });
  await check('a share link beside it', async () => {
    await page.click('#picture-share');
    await page.waitForFunction(() => document.getElementById('share-link').value.includes('#'));
    await page.keyboard.press('Escape');
  });
  await check('a long function', async () => {
    await fresh(page, DAYS);
    return real('days-in-month', 'days_in_month');
  });
});

server.close();
const own = problems.filter((text) => !/favicon/.test(text));
if (own.length) console.log(`The console said:\n${[...new Set(own)].join('\n')}`);
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
