// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What "Report a bug" writes into the new issue before the reader does.

import assert from 'node:assert/strict';
import test from 'node:test';
import { browserOf, reportAddress, systemOf } from '../src/report.ts';

const KIT = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0';
const AGENTS = [
  [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KIT} Safari/537.36`, 0, 'Chrome 160', 'Windows'],
  [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KIT} Safari/537.36 Edg/160.0.0.0`, 0, 'Edge 160', 'Windows'],
  [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${KIT} Safari/537.36`, 0, 'Chrome 160', 'macOS'],
  [`Mozilla/5.0 (Linux; Android 10; K) ${KIT} Mobile Safari/537.36`, 5, 'Chrome 160', 'Android'],
  [`Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/150.0.0.0 Mobile Safari/537.36`, 5, 'Samsung Internet 31', 'Android'],
  [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${KIT} Safari/537.36`, 0, 'Chrome 160', 'ChromeOS'],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', 0, 'Firefox 146', 'Linux'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15', 0, 'Safari 27.3', 'macOS'],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15', 5, 'Safari 27.3', 'iPadOS'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/160.0.0.0 Mobile/15E148 Safari/604.1', 5, 'Chrome 160', 'iOS'],
  ['something else', 0, '', ''],
];

test('the browser and the system', () => {
  for (const [agent, touches, browser, system] of AGENTS) assert.deepEqual([browserOf(agent), systemOf(agent, touches)], [browser, system], agent);
});

test('the issue, as GitHub reads it out of the address', () => {
  const address = new URL(reportAddress('https://github.com/raysaeed/RattleForge/issues/new', '0.1.0', AGENTS[0][0]));
  assert.equal(address.origin + address.pathname, 'https://github.com/raysaeed/RattleForge/issues/new');
  assert.deepEqual([...address.searchParams.keys()], ['body']);
  assert.equal(address.searchParams.get('body'), '**What happened?**\n\n\n\n**How can we see it again?**\n\n\n\n<!-- To show the code, you can add a share link. -->\n\nRattleForge 0.1.0 (beta)\nBrowser: Chrome 160\nSystem: Windows\n');
  assert(address.href.length < 1000);
  assert.match(reportAddress(address.origin, '0.1.0', AGENTS[0][0], 0, 'abc1234 2026-12-24'), /RattleForge\+0\.1\.0\+%28beta%29%2C\+build\+abc1234\+2026-12-24%0A/);
});
