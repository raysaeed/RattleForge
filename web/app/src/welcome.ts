// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What a newcomer reads first: where they are, and two ways to begin. It stands where the output will be, or above
// the code on a phone, and it goes for good at the first Run, Prove or lesson.

import { ENOUGH_MEMORY } from './proof.ts';
import { getProver, missing } from './prover.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const megabytes = (bytes: number) => Math.round(bytes / 1e6);

export function createWelcome({ first, startLessons }: { first: boolean; startLessons: () => void }) {
  const box = $('welcome');
  const phone = matchMedia('(max-width: 820px)');
  const [firstExample] = store.exampleIds();
  let open = first;
  let shared = false;
  /** Why Prove can't work here, or an empty text. */
  let cannot = '';
  /** What Prove would still download, in bytes: for the program's own code, and in all. */
  let download: { own: number; whole: number } | null = null;

  function place() {
    if (phone.matches) document.querySelector('main')!.prepend(box);
    else $('pane-output').prepend(box);
  }

  function render() {
    $('welcome-prove').textContent = shared ? 'Prove this program' : 'Find the bug';
    $('welcome-prove').hidden = !!cannot;
    // The lessons would take the place of a shared program, which isn't saved here.
    $('welcome-lessons').hidden = shared;
    $('welcome-lessons').classList.toggle('second', !cannot);
    // A refused program never gets as far as the final check, so finding the bug takes only the first part.
    const size = download && (shared ? download.whole : download.own);
    const first = size === null ? 'The first proof downloads the prover.' : size ? `The first proof downloads the prover, ${shared ? 'up to ' : ''}${megabytes(size)} MB.` : '';
    const what = shared ? 'Somebody shared this program with you.' : 'The example has a bug that running it doesn’t show.';
    $('welcome-note').textContent = `${what} ${cannot || first}`.trim();
  }

  /** Asks what this device can do. Of the prover, this gets no more than a list of its files. */
  async function look() {
    try {
      const { deviceMemory: memory } = navigator as { deviceMemory?: number };
      if ((await missing()).length) cannot = 'Prove doesn’t work in this browser. It needs a current Chrome or Edge on a computer. The rest works here.';
      else if (memory !== undefined && memory < ENOUGH_MEMORY) cannot = `Prove may not work on this device, which has about ${memory} GB of memory. The rest works here.`;
      else {
        const { own, whole } = await (await getProver()).held();
        download = { own: own.total - own.done, whole: whole.total - whole.done };
      }
    } catch {
      return; // no connection: Prove itself says so
    }
    render();
  }

  function close() {
    if (!open) return;
    open = false;
    box.hidden = true;
    phone.removeEventListener('change', place);
  }

  $('welcome-prove').onclick = () => {
    $('prove').focus();
    $('prove').click();
    // Prove gets the focus back once the proof ends (proof.ts).
    if (!$('cancel-proof').hidden) $('cancel-proof').focus();
  };
  $('welcome-lessons').onclick = startLessons;
  $('welcome-close').onclick = () => {
    close();
    $('run').focus();
  };

  if (open) {
    place();
    phone.addEventListener('change', place);
    void look();
  }

  return {
    close,
    /** Another program was opened. Whoever chose one has found the way. */
    opened(id: string, fromLink: boolean) {
      if (!open) return;
      if (!fromLink && id !== firstExample.id) return close();
      shared = fromLink;
      render();
      box.hidden = false;
    },
  };
}
