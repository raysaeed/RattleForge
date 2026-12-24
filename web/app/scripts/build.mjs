// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';

/** The commit that this is built from, and its day. It tells two builds of one version apart, and the same code gives
 *  the same page again. A `+` marks changes that no commit has. Without git, as in a download of the code, it's empty. */
export function build() {
  const git = (...words) => execFileSync('git', words, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const [commit, day] = git('log', '-1', '--abbrev=7', '--format=%h %cs').split(' ');
    const changed = git('status', '--porcelain', '--untracked-files=no', '--', '.') ? '+' : '';
    return { id: `${commit}${changed} ${day}`, words: `Build ${commit}${changed}, ${new Date(day).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })}` };
  } catch {
    return { id: '', words: '' };
  }
}
