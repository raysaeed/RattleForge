// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a newcomer reads first: where they are, and two ways to begin. It's a popup over the editor, and it goes for good
// once it's closed, in whatever way. Neither way to begin downloads the prover. Only Prove does that.

import { ENOUGH_MEMORY } from './proof.ts';
import { SPACE, missing, toDownload } from './prover.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const megabytes = (bytes: number) => Math.round(bytes / 1e6);

export interface WelcomeOptions {
  first: boolean;
  /** Runs the program that is open, as soon as that's possible. */
  run: () => void;
  startLessons: () => void;
}

export function createWelcome({ first, run, startLessons }: WelcomeOptions) {
  const box = $('welcome');
  const trouble = $('link-trouble');
  const [firstExample] = store.exampleIds();
  let open = first;
  let shared = false;
  /** Why Prove can't work here, or an empty text. */
  let cannot = '';
  /** What Prove would still download, in bytes. */
  let download: number | null = null;

  function render() {
    $('welcome-run').textContent = shared ? 'Run this program' : 'Try the example';
    // The lessons would take the place of a shared program, which isn't saved here.
    $('welcome-lessons').hidden = shared;
    const first = download === null ? 'Prove needs a download the first time.' : download ? `Prove downloads ${megabytes(download)} MB the first time and takes ${SPACE.own} of space.` : '';
    $('welcome-note').textContent = cannot || first;
  }

  /** Asks what this device can do. Of the prover, this gets no more than a list of its files. */
  async function look() {
    try {
      const { deviceMemory: memory } = navigator as { deviceMemory?: number };
      if ((await missing()).length) cannot = 'Prove doesn’t work in this browser. It needs a current Chrome or Edge, on a computer or a phone with enough memory. The rest works here.';
      else if (memory !== undefined && memory < ENOUGH_MEMORY) cannot = `Prove may not work on this device, which has about ${memory} GB of memory. The rest works here.`;
      else download = await toDownload('own');
    } catch {
      return; // no connection: Prove itself says so
    }
    render();
  }

  function close() {
    if (!open) return;
    open = false;
    box.hidePopover();
  }

  $('welcome-run').onclick = () => {
    close();
    run();
  };
  $('welcome-lessons').onclick = startLessons;
  $('welcome-close').onclick = () => box.hidePopover();
  box.addEventListener('toggle', (event) => {
    if ((event as ToggleEvent).newState !== 'closed' || !open) return;
    // What is wrong with the link that they came by takes its place for a moment. Then it's still their first visit.
    if (trouble.matches(':popover-open')) return;
    open = false;
    // (the browser takes the focus out of a closed popup only at the next frame)
    const at = document.activeElement;
    if (at === document.body || box.contains(at)) $('run').focus();
  });
  trouble.addEventListener('toggle', (event) => {
    if ((event as ToggleEvent).newState === 'closed' && open && !box.matches(':popover-open')) box.showPopover();
  });

  if (open) void look();

  return {
    close,
    /** Another program was opened. Whoever chose one has found the way. */
    opened(id: string, fromLink: boolean) {
      if (!open) return;
      if (!fromLink && id !== firstExample.id) return close();
      shared = fromLink;
      render();
      if (!box.matches(':popover-open') && !trouble.matches(':popover-open')) box.showPopover();
    },
  };
}
