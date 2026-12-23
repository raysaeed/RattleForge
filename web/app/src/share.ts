// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The Share button and its message, and what the page says of a link that doesn't open.

import { LONGEST, LONGEST_IN_APPS, LONGEST_ON_X, LinkError, fromLink, isLink, toLink, type Shared } from './link.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Where links lead: this page, unless it was built with VITE_SITE. A copy on the reader's own PC needs that. */
const home = import.meta.env.VITE_SITE || location.origin + location.pathname;
const onThisPC = /^(localhost|127\.[\d.]+|\[::1\])$/.test(new URL(home).hostname);

const count = new Intl.NumberFormat('en');

/** What is worth knowing about this link, and nothing where there is nothing to know. */
function notes(link: string, { stdin, files }: Shared): string[] {
  const proofs = Object.keys(files).length > 0;
  const more = [proofs && 'your proof files', stdin && 'what you typed under Input'].filter(Boolean).join(' and ');
  const { length } = link;
  return [
    more && `It also holds ${more}.`,
    onThisPC && 'It opens on a PC that has RattleForge running, like this one.',
    length > LONGEST_ON_X ? `It’s a long link, ${count.format(length)} characters. X won’t make it clickable, and some apps can’t open it. Pasted into a browser, it works.`
      : length > LONGEST_IN_APPS && `It’s a long link, ${count.format(length)} characters. If an app doesn’t open it, paste it into a browser.`,
  ].filter((note): note is string => !!note);
}

export interface ShareOptions {
  current: () => Shared;
  /** Opens a program that came in a link. */
  open: (program: Shared) => void;
  /** The address no longer holds the program that is open. */
  leave: () => void;
}

export function createShare(options: ShareOptions) {
  const field = $<HTMLInputElement>('share-link');
  const button = $('copy-link');
  let preparing: Promise<void> = Promise.resolve();
  let started = false;

  async function prepare() {
    field.value = '';
    button.textContent = 'Copy link';
    const program = options.current();
    const part = await toLink(program, LONGEST - home.length);
    $('share-ready').hidden = part === null;
    $('share-too-long').hidden = part !== null;
    if (part === null) return;
    field.value = home + part;
    $('share-notes').replaceChildren(...notes(field.value, program).map((note) => {
      const line = document.createElement('p');
      line.textContent = note;
      return line;
    }));
  }

  $('share').addEventListener('beforetoggle', (event) => {
    if ((event as ToggleEvent).newState === 'open') preparing = prepare();
  });
  field.onfocus = () => field.select();
  button.onclick = async () => {
    await preparing;
    try {
      await navigator.clipboard.writeText(field.value);
      button.textContent = 'Copied';
    } catch {
      // The browser said no. The link is still there to copy by hand.
      field.focus();
      button.textContent = 'Copy it from here';
    }
  };

  async function arrive() {
    const { hash } = location;
    // What it said of an earlier link isn't true of this one.
    $('link-trouble').hidePopover();
    if (!isLink(hash)) return options.leave();
    try {
      const program = await fromLink(hash);
      if (location.hash === hash) options.open(program);
    } catch (error) {
      if (location.hash !== hash) return;
      const kind = error instanceof LinkError ? error.kind : 'damaged';
      const [title, detail] = {
        damaged: ['This link isn’t complete', 'A part of it is missing or changed. Some apps shorten long links. Ask for the whole link, and paste it into the address bar.'],
        large: ['This link is too large', 'It holds more than RattleForge opens from a link. Ask for the code itself.'],
        newer: ['This link needs a newer RattleForge', 'Reload the page to get the newest version, then open the link again.'],
      }[kind];
      $('link-title').textContent = title;
      $('link-detail').textContent = `${detail} Your own programs are as you left them.`;
      forget();
      options.leave();
      $('link-trouble').showPopover();
    }
  }
  $('link-close').onclick = () => $('link-trouble').hidePopover();
  addEventListener('hashchange', arrive);

  /** Takes the program out of the address, so that a reload opens what the reader has now. */
  function forget() {
    // The page opens the reader's last program first, which mustn't take away the link it was opened with.
    if (started && isLink(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  }
  return {
    forget,
    /** Opens the link that the page was opened with, if it was one. */
    start() {
      started = true;
      if (isLink(location.hash)) void arrive();
    },
  };
}
