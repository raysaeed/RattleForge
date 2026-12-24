// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a newcomer reads first: where they are, and two ways to begin. It's a popup over the editor. Its x and
// its buttons end it for good, and so does using the page. A reload, another tab or a press beside it doesn't: then it's
// there again the next time. Neither way to begin downloads the prover. Only Prove does that.

import { ENOUGH_MEMORY } from './proof.ts';
import { needs } from './needs.ts';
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
  /** Until the reader ends it, it comes back. */
  let pending = first;
  if (pending) store.setWelcome(true);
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
      if ((await missing()).length) cannot = `${needs('own').title}. ${needs('own').how} Run works without it.`;
      else if (memory !== undefined && memory < ENOUGH_MEMORY) cannot = `Prove may not work on this device, which has about ${memory} GB of memory. The rest works here.`;
      else download = await toDownload('own');
    } catch {
      return; // no connection: Prove itself says so
    }
    render();
  }

  /** Takes it away for now. */
  function hide() {
    if (!open) return;
    open = false;
    box.hidePopover();
  }
  function end() {
    if (pending) store.setWelcome(false);
    pending = false;
  }
  function close() {
    end();
    hide();
  }

  $('welcome-run').onclick = () => {
    close();
    run();
  };
  $('welcome-lessons').onclick = startLessons;
  $('welcome-close').onclick = () => {
    end();
    box.hidePopover();
  };
  // (the browser closes it, and doesn't say that it was for this key)
  document.addEventListener('keydown', ({ key }) => { if (key === 'Escape' && box.matches(':popover-open')) end(); });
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
    /** The reader does something else, so they have found the way. */
    close,
    hide,
    /** Another program was opened. Whoever chose one has found the way. */
    opened(id: string, fromLink: boolean) {
      if (!fromLink && id !== firstExample.id) return close();
      if (!open) return;
      shared = fromLink;
      render();
      if (!box.matches(':popover-open') && !trouble.matches(':popover-open')) box.showPopover();
    },
  };
}
