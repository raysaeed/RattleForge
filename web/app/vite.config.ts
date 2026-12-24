// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from 'vite';
import { version } from './package.json';
import { build } from './scripts/build.mjs';
import { withGuard } from './scripts/guard.mjs';

// Programs run on shared memory, which browsers allow only on pages served with these two. The copies
// for real hosting are in public/_headers and windows/serve.ps1.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const { id, words } = build();

export default defineConfig({
  plugins: [
    // About shows the version of package.json, which is the only place to raise it.
    { name: 'version', transformIndexHtml: { order: 'pre', handler: (html) => html.replace('%VERSION%', version).replace('%BUILD_ID%', id).replace('%BUILD%', words) } },
    { name: 'guard', transformIndexHtml: { order: 'post', handler: withGuard } },
  ],
  // Relative, so the page works at any address and inside a desktop app.
  base: './',
  server: { headers, fs: { allow: ['../..'] } },
  preview: { headers },
  build: {
    assetsInlineLimit: 0,
    license: { fileName: 'npm-licenses.json' },
  },
});
