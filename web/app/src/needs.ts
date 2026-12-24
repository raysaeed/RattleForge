// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a reader can do when their browser can't prove. The browser itself says whether it can (`missing` in prover.ts), and
// its name only picks the words.

import { browserOf, systemOf } from './report.ts';

// The first versions with all that each needs, by MDN's data (https://github.com/mdn/browser-compat-data): memory with 64-bit
// addresses, more than one memory, and exceptions. The library check also needs call stacks of its own. Every browser on
// an iPhone or iPad normally uses the engine that comes with the system, so there it's the system that has to be new.
const FIRST = {
  own: { Chrome: 137, Edge: 137, Firefox: 134, Safari: 27.3, iOS: 27.3, iPadOS: 27.3 },
  library: { Chrome: 137, Edge: 137, Firefox: 153, Safari: 27.3, iOS: 27.3, iPadOS: 27.3 },
};

export interface Need {
  /** Such as "Prove needs Firefox 134 or newer". */
  title: string;
  /** What to do about it. */
  how: string;
  /** For a line in Settings. */
  short: string;
}

export function needs(part: 'own' | 'library', agent = navigator.userAgent, touches = navigator.maxTouchPoints): Need {
  const name = part === 'own' ? 'Prove' : 'The library check';
  const first = FIRST[part];
  const [, browser, version] = /^(.*) ([\d.]+)$/.exec(browserOf(agent)) ?? ['', '', ''];
  const system = systemOf(agent, touches);
  const apple = system === 'iOS' || system === 'iPadOS';
  // (on Linux, browsers that only call themselves Safari have versions of their own)
  const known = apple ? system : browser === 'Safari' && system !== 'macOS' ? '' : browser;
  // Only Safari says there which version of the system's engine it is.
  const said = !apple || browser === 'Safari' ? parseFloat(version) : NaN;
  if (!(known in first)) {
    return { title: `${name} needs a newer browser`, how: `Update this one, or use Chrome or Edge ${first.Chrome}, Firefox ${first.Firefox}, or newer.`, short: 'Needs a newer browser' };
  }
  const least = first[known as keyof typeof first];
  // New enough, so something was switched off, and an update wouldn't help.
  if (said >= least) return { title: `${name} doesn’t work in this browser`, how: `Something it needs is missing or switched off.${apple ? '' : ' Try another browser.'}`, short: 'Not in this browser' };
  const how = apple ? 'To update, open Settings, General, Software Update.'
    : known === 'Safari' ? 'Update it in Software Update, or use Chrome, Edge or Firefox.'
      : 'Update your browser, then open this page again.';
  return { title: `${name} needs ${known} ${least} or newer`, how, short: `Needs ${known} ${least}` };
}
