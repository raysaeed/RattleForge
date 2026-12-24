// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Shares programs from the built page and opens them in it, in a real Chrome or Chromium.
//
//   CHROME=path/to/chrome node tests/share.mjs [SCREENSHOT_DIR]
//
// PART=page or PART=proof runs one half. The second proves a shared program, which takes about 2 GB.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { toLink } from '../src/link.ts';
import { open, serve, write } from './browser.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const { server, home } = await serve();
/** All that the website gets to know. */
const heard = [];
server.on('request', ({ url, headers }) => heard.push(`${url} ${JSON.stringify(headers)}`));
const settings = { executablePath: process.env.CHROME, args: process.getuid?.() === 0 ? ['--no-sandbox'] : [] };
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
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
const ready = (page) => page.waitForFunction(() => document.body.dataset.state === 'ready');
const saved = (page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
const title = (page) => page.locator('#title').textContent();
const about = (page) => page.locator('#about').textContent();
const code = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n'));
const titled = (page, name) => page.waitForFunction((wanted) => document.getElementById('title').textContent === wanted, name);
const program = (text, more = {}) => ({ name: 'From a friend', text, stdin: '', files: {}, ...more });
const link = async (...one) => home + await toLink(program(...one));
async function linkOf(page) {
  await page.click('#share-button');
  await page.waitForFunction(() => document.getElementById('share-link').value !== '');
  return page.inputValue('#share-link');
}
function listen(page) {
  page.setDefaultTimeout(8000);
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) problems.push(message.text()); });
  page.on('pageerror', (error) => problems.push(String(error)));
}
const HELLO = '#![dialect(Rust)]\n\nfn main() {\n    println!("shared");\n}\n';

if (process.env.PART !== 'proof') {
  const browser = await chromium.launch(settings);
  const visit = async (address = home, more = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'], ...more });
    const page = await context.newPage();
    listen(page);
    await page.goto(address);
    await ready(page);
    return page;
  };
  let mine = await visit();

  await check('the message, with the keyboard alone', async () => {
    await open(mine, 'Split the bill');
    const before = await saved(mine);
    await mine.focus('#share-button');
    await mine.keyboard.press('Enter');
    await mine.keyboard.press('Enter');
    await mine.waitForFunction(() => document.getElementById('copy-link').textContent === 'Copied');
    const copied = await mine.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied, await mine.inputValue('#share-link'));
    assert(copied.startsWith(`${home}#share1=`));
    const said = await mine.locator('#share').innerText();
    assert.match(said, /\n\nAnyone with this link can see your code\.\n/);
    assert.match(said, /on a PC that has RattleForge running/);
    assert.match(said, /It also holds your proof files\./);
    assert.doesNotMatch(said, /long link|Input/);
    await shot(mine, 'message');
    await mine.keyboard.press('Escape');
    assert.equal(await mine.evaluate(() => document.activeElement.id), 'share-button');
    assert.equal(await saved(mine), before);
    return `${copied.length} characters for ${await title(mine)}`;
  });

  await check('every example comes back as it was', async () => {
    const names = await mine.evaluate(() => {
      document.getElementById('programs-button').click();
      const list = [...document.querySelectorAll('#to-prove strong, #examples strong')].map((one) => one.textContent);
      document.getElementById('programs').hidePopover();
      return list;
    });
    const other = await visit();
    const lengths = [];
    for (const name of names) {
      await open(mine, name);
      const address = await linkOf(mine);
      await mine.keyboard.press('Escape');
      await other.goto(address);
      await titled(other, name);
      assert.equal(await about(other), 'Shared with you');
      assert.equal(await linkOf(other), address, name);
      await other.keyboard.press('Escape');
      lengths.push(address.length);
    }
    await other.context().close();
    return `${names.length} examples, links of ${Math.min(...lengths)} to ${Math.max(...lengths)} characters`;
  });

  await check('a shared program doesn’t start, and then runs with its input', async () => {
    const echo = '#![dialect(Rust)]\nuse std::io;\n\nfn main() {\n    let mut line = String::new();\n    io::stdin().read_line(&mut line).unwrap();\n    println!("got {}", line.trim());\n    println!("done");\n}\n';
    const page = await visit(await link(echo, { stdin: '42\n' }));
    await titled(page, 'From a friend');
    await page.waitForFunction(() => document.getElementById('check').textContent === 'Code compiles');
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('#output').textContent(), '');
    assert.deepEqual(await page.evaluate(() => [document.body.dataset.state, document.body.dataset.proof]), ['ready', 'idle']);
    assert.equal(page.workers().length, 0);
    await shot(page, 'opened');
    await page.click('#share-button');
    await page.waitForFunction(() => document.getElementById('share-link').value !== '');
    assert.match(await page.locator('#share-notes').innerText(), /It also holds what you typed under Input\./);
    await page.keyboard.press('Escape');
    await page.click('#run');
    await page.waitForFunction(() => document.body.dataset.state === 'finished');
    assert.equal(await page.locator('#output').textContent(), 'got 42\ndone\n');
    await page.context().close();
  });

  await check('the reader’s own programs stay as they are', async () => {
    await mine.click('#programs-button');
    await mine.click('#new-program');
    await write(mine, '// my own work\n');
    await mine.click('#name');
    await mine.fill('#new-name', 'From a friend');
    await mine.keyboard.press('Enter');
    await write(mine, '// typed just now\n');
    // In the same tab, so the last letters have to be saved before the other program takes their place.
    await mine.goto(await link(HELLO));
    await titled(mine, 'From a friend');
    await mine.waitForFunction(() => document.getElementById('about').textContent === 'Shared with you');
    const kept = await saved(mine);
    assert(kept.includes('typed just now') && !kept.includes('shared'));
    await mine.reload();
    await ready(mine);
    assert.equal(await about(mine), 'Shared with you');
    assert.equal(await saved(mine), kept);
    await mine.goBack();
    await mine.waitForFunction(() => document.getElementById('about').textContent === '');
    assert.equal(await code(mine), '// typed just now\n');
    await mine.goForward();
    await mine.waitForFunction(() => document.getElementById('about').textContent === 'Shared with you');
    await open(mine, 'From a friend');
    assert.equal(await code(mine), '// typed just now\n');
    assert.equal(mine.url(), home);
  });

  await check('a change makes it the reader’s own, under a free name', async () => {
    await mine.goto(await link(HELLO));
    await mine.waitForFunction(() => document.getElementById('about').textContent === 'Shared with you');
    await mine.click('.cm-content');
    await mine.keyboard.press('Control+End');
    await mine.keyboard.type('// x');
    assert.deepEqual([await title(mine), await about(mine), mine.url()], ['From a friend 2', '', home]);
    await mine.reload();
    await ready(mine);
    assert.equal(await code(mine), `${HELLO}// x`);
    await open(mine, 'From a friend');
    assert.equal(await code(mine), '// typed just now\n');
  });

  await check('Save keeps it without a change', async () => {
    await mine.goto(await link(HELLO, { name: 'Kept' }));
    await titled(mine, 'Kept');
    await mine.click('#keep');
    assert.equal(await mine.locator('#keep').isVisible(), false);
    assert.equal(await mine.locator('#saved').textContent(), 'Saved on this device');
    await mine.reload();
    await ready(mine);
    assert.deepEqual([await title(mine), await about(mine), await code(mine)], ['Kept', '', HELLO]);
  });

  await check('New program over a shared one that wasn’t kept can be taken back', async () => {
    const page = await visit(await link(HELLO, { name: 'Lent' }));
    await titled(page, 'Lent');
    assert.equal(await page.locator('#name').count(), 0);
    await page.click('#welcome-close');
    await page.click('#new-button');
    await titled(page, 'My program');
    assert.match(await page.locator('#toast').innerText(), /Lent wasn’t saved here/);
    await page.click('#toast button');
    await titled(page, 'Lent');
    assert.deepEqual([await about(page), await code(page)], ['Shared with you', HELLO]);
    await page.context().close();
  });

  await check('links that don’t open', async () => {
    const good = await link(HELLO);
    const before = await saved(mine);
    const said = [];
    for (const [address, words] of [
      [good.slice(0, -30), 'This link isn’t complete'],
      [`${home}#share1=`, 'This link isn’t complete'],
      [`${home}#share9=abcz`, 'This link needs a newer RattleForge'],
      [`${home}#share1=${'A'.repeat(100_000)}z`, 'This link is too large'],
    ]) {
      await mine.goto(address);
      await mine.waitForFunction(() => document.getElementById('link-trouble').matches(':popover-open'));
      assert.equal(await mine.locator('#link-title').textContent(), words);
      assert.equal(mine.url(), home);
      if (!said.length) await shot(mine, 'not-complete');
      said.push(words);
      await mine.keyboard.press('Enter');
      assert.equal(await mine.locator('#link-trouble').isVisible(), false);
      assert.deepEqual([await title(mine), await saved(mine)], ['Kept', before]);
    }
    // A good link in the same tab takes the message away.
    await mine.goto(good.slice(0, -30));
    await mine.waitForFunction(() => document.getElementById('link-trouble').matches(':popover-open'));
    await mine.goto(good);
    await mine.waitForFunction(() => document.getElementById('about').textContent === 'Shared with you');
    assert.equal(await mine.locator('#link-trouble').isVisible(), false);
    await mine.goto(home);
    await ready(mine);
    // The same when the page is opened with one.
    const page = await visit(good.slice(0, -30));
    await page.waitForFunction(() => document.getElementById('link-trouble').matches(':popover-open'));
    await page.context().close();
  });

  await check('names and code are only text', async () => {
    const nasty = '<img src=x onerror="document.title=1"><script>document.title=2</script>';
    const page = await visit(await link(`// ${nasty} \u202e\u202a\n`, { name: nasty.slice(0, 60), stdin: nasty, files: { 'proofs/Lib.antt': `-- ${nasty}` } }));
    await page.waitForFunction(() => document.getElementById('about').textContent === 'Shared with you');
    assert.equal(await title(page), nasty.slice(0, 60));
    assert.equal(await page.locator('main img:not(.cm-widgetBuffer), main script, #top img').count(), 0);
    assert.equal(await page.locator('.cm-specialChar').count(), 2, 'signs that turn the text around show as dots');
    await page.locator('#files .tab').filter({ hasText: 'Proofs' }).click();
    assert.match(await code(page), /^-- <img/);
    await page.click('#keep');
    await page.click('#programs-button');
    assert.equal(await page.locator('#own-programs strong').textContent(), nasty.slice(0, 60));
    assert.equal(await page.locator('#programs img').count(), 0);
    await page.context().close();
  });

  await check('long programs', async () => {
    const page = await visit();
    await page.click('#programs-button');
    await page.click('#new-program');
    const lengths = [];
    // Letters by chance hardly get shorter. Real code does, to about a third.
    for (const [bytes, words] of [[1500, /^It’s a long link, 2,\d{3} characters\. If an app doesn’t open it, paste it into a browser\.$/m], [4500, /^It’s a long link, 6,\d{3} characters\. If an app/m], [23_000, /^It’s a long link, 30,\d{3} characters/m]]) {
      const text = `// ${randomBytes(bytes).toString('base64')}\n`;
      await write(page, text);
      const address = await linkOf(page);
      assert.match(await page.locator('#share-notes').innerText(), words);
      if (bytes === 4500) await shot(page, 'message-long');
      await page.keyboard.press('Escape');
      // As from another website: pressed there, and opened in a page that was closed.
      const other = await browser.newContext();
      const from = await other.newPage();
      await from.setContent('<a>link</a>');
      await from.evaluate((href) => { document.querySelector('a').href = href; }, address);
      await from.click('a');
      await from.waitForFunction(() => document.getElementById('about')?.textContent === 'Shared with you');
      assert.equal(await linkOf(from), address);
      await other.close();
      lengths.push(address.length);
    }
    await write(page, `// ${randomBytes(26_000).toString('base64')}\n`);
    await page.click('#share-button');
    await page.waitForSelector('#share-too-long:visible');
    assert.equal(await page.locator('#share-ready').isVisible(), false);
    await shot(page, 'too-long');
    await page.context().close();
    return `links of ${lengths.join(', ')} characters open`;
  });

  await check('how links work is there for who asks', async () => {
    const page = await visit();
    await page.click('#share-button');
    const how = page.locator('#how-links');
    assert.equal(await how.locator('ul').isVisible(), false);
    assert.match(await page.locator('#share').innerText(), /Anyone with this link can see your code\./);
    await how.locator('summary').click();
    assert.deepEqual(await how.locator('li').allInnerTexts(), [
      'Your code is inside the link. Nothing is uploaded.',
      'The link is a snapshot. If you change your code, share a new link.',
      'Links hold up to about 2,200 lines. For bigger code, use Save to a file instead.',
    ]);
    await shot(page, 'how-links-work');
    const [file] = await Promise.all([page.waitForEvent('download'), how.locator('button').click()]);
    assert.equal(file.suggestedFilename(), 'Halfway.rattleforge.json');
    await page.context().close();
  });

  const FILES = { 'specs/Lib.antt': '-- specs ⦃x⦄\n', 'proofs/Invariants.antt': '-- invariants\n', 'proofs/Lib.antt': '-- proofs\n' };
  const big = `// ${randomBytes(26_000).toString('base64')}\n`;
  const save = async (page) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('#save-button')]);
    return { name: file.suggestedFilename(), path: await file.path() };
  };
  const pick = async (page, files) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open-file')]);
    await chooser.setFiles(files);
  };
  const all = async (page) => {
    const found = { name: await title(page), stdin: await page.inputValue('#stdin') };
    const tabs = page.locator('#files .tab');
    for (let at = 0; at < await tabs.count(); at++) {
      await tabs.nth(at).click();
      found[await tabs.nth(at).textContent()] = await code(page);
    }
    await tabs.first().click();
    return found;
  };

  await check('a program goes to a file with all of its parts, and comes back on another device', async () => {
    const page = await visit(await link(HELLO, { name: 'All: of/it', stdin: '4\n2', files: FILES }));
    await titled(page, 'All: of/it');
    const was = await all(page);
    assert.deepEqual(was, { name: 'All: of/it', stdin: '4\n2', Program: HELLO, Specs: FILES['specs/Lib.antt'], Invariants: FILES['proofs/Invariants.antt'], Proofs: FILES['proofs/Lib.antt'] });
    const file = await save(page);
    assert.equal(file.name, 'All of it.rattleforge.json');
    const other = await visit();
    await other.evaluate(() => navigator.serviceWorker.ready);
    await other.context().setOffline(true);
    await pick(other, { name: file.name, mimeType: 'application/json', buffer: readFileSync(file.path) });
    await titled(other, 'All: of/it');
    assert.deepEqual(await all(other), was);
    await other.waitForTimeout(800);
    assert.deepEqual(await other.evaluate(() => [document.body.dataset.state, document.body.dataset.proof, document.getElementById('output').textContent]), ['ready', 'idle', '']);
    assert.equal(await other.evaluate(() => document.getElementById('prove').ariaLabel), 'Prove. Your code isn’t proved yet');
    assert.equal(await other.locator('#saved').textContent(), 'Saved on this device');
    // Picked again, it is the same program. With the reader's own changes, those stay, and the file gets a free name.
    await pick(other, file.path);
    await other.waitForTimeout(300);
    assert.equal(await title(other), 'All: of/it');
    await write(other, '// mine\n');
    await pick(other, file.path);
    await titled(other, 'All: of/it 2');
    await open(other, 'All: of/it');
    assert.equal(await code(other), '// mine\n');
    await other.context().setOffline(false);
    await other.reload();
    await ready(other);
    await open(other, 'All: of/it 2');
    assert.deepEqual({ ...await all(other), name: 'All: of/it' }, was);
    await other.context().close();
    await page.context().close();
  });

  await check('a program that is too long for a link goes to a file', async () => {
    const page = await visit();
    await page.click('#programs-button');
    await page.click('#new-program');
    await write(page, big);
    await page.click('#share-button');
    await page.waitForSelector('#share-too-long:visible');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('#share-too-long .save-file')]);
    const other = await visit();
    await pick(other, await file.path());
    await titled(other, 'My program');
    // (the editor draws only a part of so long a line)
    const again = await save(other);
    assert.equal(JSON.parse(readFileSync(again.path)).program, big);
    assert.equal(readFileSync(again.path, 'utf8'), readFileSync(await file.path(), 'utf8'));
    await other.context().close();
    await page.context().close();
  });

  await check('a plain Rattle file, and files that don’t open', async () => {
    const page = await visit();
    const buffer = (text) => Buffer.from(text);
    await pick(page, { name: 'hello world.rt', mimeType: '', buffer: buffer(HELLO.replaceAll('\n', '\r\n')) });
    await titled(page, 'hello world');
    assert.equal(await code(page), HELLO);
    const before = await saved(page);
    const good = JSON.stringify({ rattleforge: 1, name: 'a', program: 'b', input: '', files: {} });
    for (const [file, words] of [
      [{ name: 'a.rattleforge.json', buffer: buffer(good.slice(0, -9)) }, 'This file isn’t complete'],
      [{ name: 'a.rattleforge.json', buffer: buffer(good.replace('1', '2')) }, 'This file needs a newer RattleForge'],
      [{ name: 'photo.jpg', buffer: randomBytes(5000) }, 'This isn’t a RattleForge file'],
      [{ name: 'notes.txt', buffer: buffer('milk') }, 'This isn’t a RattleForge file'],
      [{ name: 'film.mp4', buffer: Buffer.alloc(30_000_000) }, 'This file is too large'],
    ]) {
      await pick(page, { mimeType: '', ...file });
      await page.waitForFunction(() => document.getElementById('link-trouble').matches(':popover-open'));
      assert.equal(await page.locator('#link-title').textContent(), words);
      if (file.name === 'photo.jpg') await shot(page, 'not-a-file');
      await page.keyboard.press('Enter');
      assert.deepEqual([await title(page), await saved(page)], ['hello world', before]);
    }
    await page.context().close();
  });

  await check('a file that somebody made up is only text', async () => {
    const page = await visit();
    const nasty = '<img src=x onerror=alert(1)>';
    await pick(page, { name: 'x.json', mimeType: '', buffer: Buffer.from(JSON.stringify({ rattleforge: 1, id: 'example-halfway', name: `${nasty}\u202e`, program: `// ${nasty}\n`, input: nasty, files: {} })) });
    await titled(page, nasty);
    assert.equal(await page.locator('main img:not(.cm-widgetBuffer), #top img').count(), 0);
    assert.equal(await about(page), '');
    await open(page, 'Halfway');
    assert.notEqual(await code(page), `// ${nasty}\n`);
    await page.context().close();
  });

  for (const width of [320, 390]) {
    await check(`${width} pixels wide`, async () => {
      const page = await visit(await link(HELLO, { stdin: '1' }), { viewport: { width, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      await titled(page, 'From a friend');
      await page.click('#welcome-close');
      const fits = (id) => page.evaluate((one) => {
        const box = document.getElementById(one).getBoundingClientRect();
        return document.documentElement.scrollWidth <= innerWidth && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      }, id);
      for (const id of ['share-button', 'new-button', 'open-file', 'save-button', 'keep', 'saved']) assert(await fits(id), id);
      await shot(page, `phone-${width}-opened`);
      await linkOf(page);
      for (const id of ['share', 'copy-link', 'share-notes']) assert(await fits(id), id);
      await shot(page, `phone-${width}-message`);
      await page.locator('#how-links summary').tap();
      for (const id of ['share', 'how-links']) assert(await fits(id), id);
      await shot(page, `phone-${width}-how`);
      await page.keyboard.press('Escape');
      await page.click('#more-button');
      for (const id of ['more']) assert(await fits(id), id);
      await shot(page, `phone-${width}-menu`);
      await page.context().close();
    });
  }

  await check('a browser that won’t let the page copy', async () => {
    await mine.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('no')); });
    await linkOf(mine);
    await mine.click('#copy-link');
    assert.equal(await mine.evaluate(() => getSelection().toString() || document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)), await mine.inputValue('#share-link'));
    await mine.keyboard.press('Escape');
  });

  await check('light', async () => {
    const page = await visit();
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await linkOf(page);
    await shot(page, 'message-light');
    await page.context().close();
  });
  await browser.close();
}

if (process.env.PART !== 'page') {
  const profile = mkdtempSync(join(tmpdir(), 'rattleforge-'));
  const sender = await chromium.launch(settings);
  const context = await chromium.launchPersistentContext(profile, { ...settings, viewport: { width: 1440, height: 860 } });

  await check('a program that needs its proof file is proved for the one who opens it', async () => {
    const from = await sender.newPage();
    listen(from);
    await from.goto(home);
    await ready(from);
    const name = await from.evaluate(() => {
      document.getElementById('programs-button').click();
      return [...document.querySelectorAll('#to-prove strong, #examples strong')].map((one) => one.textContent);
    });
    await from.keyboard.press('Escape');
    let address = '';
    for (const one of name) {
      await open(from, one);
      const files = await from.locator('#files .tab').allTextContents();
      if (!files.includes('Invariants')) continue;
      address = await linkOf(from);
      assert.match(await from.locator('#share-notes').innerText(), /It also holds your proof files\./);
      break;
    }
    assert(address, 'an example with invariants');
    const page = await context.newPage();
    listen(page);
    await page.goto(address);
    await ready(page);
    assert.equal(await about(page), 'Shared with you');
    assert.deepEqual(await page.locator('#files .tab').allTextContents(), ['Program', 'Invariants']);
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => document.body.dataset.proof), 'idle');
    await page.click('#prove');
    await page.waitForFunction(() => !['load', 'work', 'idle'].includes(document.body.dataset.proof), null, { timeout: 150_000 });
    assert.equal(await page.evaluate(() => document.body.dataset.proof), 'proved', await page.locator('#pane-proof').innerText());
    assert.equal(await about(page), 'Shared with you', 'a proof is no change');
    await shot(page, 'opened-and-proved');
    return title(page);
  });
  await context.close();
  await sender.close();
  rmSync(profile, { recursive: true, force: true });
}

await check('no website hears of a program, and no errors in the console', () => {
  assert(heard.length > 20);
  assert.equal(heard.find((one) => one.includes('share1') || one.includes('%23')), undefined);
  assert.deepEqual([...new Set(problems)], []);
});
console.log(`${passed} passed, ${failed} failed`);
server.close();
process.exit(failed ? 1 : 0);
