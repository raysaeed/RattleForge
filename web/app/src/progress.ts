// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The bar of a download, with its megabytes counting up beside it. Both only ever show what has arrived. They move there
// smoothly, or at once for those who asked for less motion. A download that goes on from kept files starts from those.

/** How long it takes to catch up with what has arrived, roughly, in milliseconds. */
const EASE = 160;
const MB = 1e6;

export interface Progress {
  show: (done: number, total: number) => void;
  hide: () => void;
}

export function createProgress(place: HTMLElement): Progress {
  const bar = document.createElement('div');
  const fill = document.createElement('i');
  const count = document.createElement('span');
  /** For screen readers, which would otherwise hear every step of the bar or none. It speaks at each quarter. */
  const spoken = document.createElement('span');
  bar.className = 'bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Download');
  bar.append(fill);
  count.className = 'count';
  count.setAttribute('aria-hidden', 'true');
  spoken.className = 'spoken';
  spoken.setAttribute('role', 'status');
  place.classList.add('progress');
  place.append(bar, count, spoken);
  place.hidden = true;

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let shown = 0, arrived = 0, all = 0, quarter = 0, frame = 0, last = 0;

  function paint() {
    fill.style.width = `${(shown / all) * 100}%`;
    // (rounded down, so that it never says that all is here before it is)
    const text = `${Math.floor(shown / MB)} of ${Math.round(all / MB)} MB`;
    if (count.textContent !== text) count.textContent = text;
  }
  function step(now: number) {
    shown += (arrived - shown) * (1 - Math.exp(-(now - last) / EASE));
    last = now;
    if (arrived - shown < MB / 4) shown = arrived;
    paint();
    frame = shown < arrived ? requestAnimationFrame(step) : 0;
  }

  return {
    show(done, total) {
      const first = place.hidden;
      arrived = Math.min(Math.max(0, done), total);
      all = total;
      if (first || calm.matches || arrived < shown) shown = arrived;
      place.hidden = false;
      const percent = Math.floor((arrived / all) * 100);
      bar.setAttribute('aria-valuenow', String(percent));
      const reached = Math.floor(percent / 25);
      if (first) quarter = reached;
      else if (reached > quarter) {
        quarter = reached;
        spoken.textContent = `${reached * 25} percent downloaded`;
      }
      if (shown === arrived) paint();
      else if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    },
    hide() {
      if (place.hidden) return;
      cancelAnimationFrame(frame);
      frame = 0;
      place.hidden = true;
      spoken.textContent = '';
    },
  };
}
