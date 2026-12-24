// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// Puts src/guard.js inside index.html, as any other file could be the one that is missing. The page's security policy
// allows that one script inside the page, by its hash. vite.config.ts uses this.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** @param {string} html */
export function withGuard(html) {
  // (a browser hashes the text with its line ends as \n, whatever git made of them)
  const script = readFileSync(new URL('../src/guard.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  if (script.includes('</script')) throw new Error('src/guard.js would end early inside the page');
  const hash = `sha256-${createHash('sha256').update(script).digest('base64')}`;
  const filled = html.replace('%GUARD-HASH%', () => hash).replace('%GUARD%', () => script);
  if (!filled.includes(`'${hash}'`) || !filled.includes(`<script>${script}</script>`)) throw new Error('index.html has no place for src/guard.js');
  return filled;
}
