// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a reader is told to do when their browser can't prove.

import assert from 'node:assert/strict';
import test from 'node:test';
import { needs } from '../src/needs.ts';

const CHROME = (version, system = 'Windows NT 10.0; Win64; x64') => `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`;
const FIREFOX = (version) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
const MAC = (version) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`;
const IPHONE = (browser) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${browser} Mobile/15E148 Safari/604.1`;
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36';
const SETTINGS = 'To update, open Settings, General, Software Update.', PAGE = 'Update your browser, then open this page again.';

test('Prove', () => {
  for (const [agent, touches, title, how, short] of [
    [IPHONE('Version/27.2'), 5, 'Prove needs iOS 27.3 or newer', SETTINGS, 'Needs iOS 27.3'],
    // Another browser there, whatever its own version is, and the page as an app on the home screen, which names no browser.
    [IPHONE('CriOS/160.0.0.0'), 5, 'Prove needs iOS 27.3 or newer', SETTINGS, 'Needs iOS 27.3'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 5, 'Prove needs iOS 27.3 or newer', SETTINGS, 'Needs iOS 27.3'],
    [MAC('26.6'), 5, 'Prove needs iPadOS 27.3 or newer', SETTINGS, 'Needs iPadOS 27.3'],
    [MAC('26.6'), 0, 'Prove needs Safari 27.3 or newer', 'Update it in Software Update, or use Chrome, Edge or Firefox.', 'Needs Safari 27.3'],
    [CHROME(132), 0, 'Prove needs Chrome 137 or newer', PAGE, 'Needs Chrome 137'],
    [`${CHROME(136)} Edg/136.0.0.0`, 0, 'Prove needs Edge 137 or newer', PAGE, 'Needs Edge 137'],
    [FIREFOX(133), 0, 'Prove needs Firefox 134 or newer', PAGE, 'Needs Firefox 134'],
    [SAMSUNG, 5, 'Prove needs a newer browser', 'Update this one, or use Chrome or Edge 137, Firefox 134, or newer.', 'Needs a newer browser'],
    ['something else', 0, 'Prove needs a newer browser', 'Update this one, or use Chrome or Edge 137, Firefox 134, or newer.', 'Needs a newer browser'],
  ]) assert.deepEqual(needs('own', agent, touches), { title, how, short }, agent);
});

test('the library check needs a newer Firefox than Prove does', () => {
  assert.equal(needs('library', FIREFOX(140), 0).title, 'The library check needs Firefox 153 or newer');
  assert.equal(needs('library', IPHONE('Version/27.2'), 5).title, 'The library check needs iOS 27.3 or newer');
  assert.match(needs('library', SAMSUNG, 5).how, /Firefox 153/);
});

test('a browser that is new enough is not told to update', () => {
  for (const agent of [CHROME(137), FIREFOX(134), MAC('27.3'), MAC('28.0')]) {
    assert.deepEqual(needs('own', agent, 0), { title: 'Prove doesn’t work in this browser', how: 'Something it needs is missing or switched off. Try another browser.', short: 'Not in this browser' }, agent);
  }
  assert.equal(needs('own', IPHONE('Version/27.3'), 5).how, 'Something it needs is missing or switched off.');
});
