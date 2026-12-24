// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// What works with no internet, newer versions, and installing. sw.js keeps the page's own files, one whole
// version at a time. The prover keeps its own, and only once somebody asked for it, as they are large.

import { createProgress } from './progress.ts';
import { needs } from './needs.ts';
import { PRIVATE, PROVER_CHANGED, SPACE, getProver, heldParts, isHere, isProving, lacksRoom, missing, watchLine, type Held } from './prover.ts';
import { unlessCanceled } from './patient.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const megabytes = (bytes: number) => Math.round(bytes / 1e6);

const mark = document.querySelector<HTMLMetaElement>('meta[name=version]')!;
/** Empty while working on the page, where no list of its files was made. */
const VERSION = mark.content;
/** Which of the prover's files go with this page. */
const PACKS = mark.dataset.packs ?? '';
/** The same for the prover on this device, if all that Prove needs is here. Asking the prover itself would load it. */
const HELD = 'rattleforge.prover';
/** Set when this tab threw a mixed version out, so that it can't go on doing so. */
const THROWN = 'rattleforge.thrown';
const HOUR = 3_600_000;

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
interface Hello { version: string; whole: boolean; other?: boolean }

/** Asks sw.js something. One that doesn't answer in time gives null. */
function ask<T>(worker: ServiceWorker, message: { type: string; version?: string }, time = 60_000): Promise<T | null> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(null), time);
    port1.onmessage = ({ data }) => { clearTimeout(timer); port1.close(); resolve(data); };
    worker.postMessage(message, [port2]);
  });
}

/** `ready` settles once the compiler is there, or can't be. Until then nothing here takes the network from it. */
export function createOffline({ ready, save }: { ready: Promise<unknown>; save: () => void }) {
  const workers = 'serviceWorker' in navigator && VERSION ? navigator.serviceWorker : null;
  type Kept = 'saving' | 'yes' | 'missing' | 'failed' | 'never';
  let kept: Kept = workers ? 'saving' : 'never';
  let getting: AbortController | null = null;
  /** The part whose download ended without a connection. Its bar stays, and its button says Retry. */
  let cut: 'own' | 'library' | null = null;
  const lostNote = () => `Connection lost. ${navigator.onLine ? '' : 'You’re offline. '}What’s here is saved, and Retry goes on from there.`;
  /** The reader has read that there may be too little room for these, and goes on. */
  const warned = new Set<'own' | 'library'>();
  let prompt: InstallPrompt | null = null;
  let newer: ServiceWorker | null = null;

  // The menu

  const progress = createProgress($('offline-progress'));

  function say(id: string, text: string, yes = false) {
    $(id).textContent = text;
    $(id).classList.toggle('yes', yes);
  }

  function sayRun(now: Kept) {
    kept = now;
    say('offline-run', {
      saving: 'Being saved…',
      yes: 'Works offline',
      missing: 'Some files are gone',
      failed: 'Couldn’t be saved',
      never: 'Needs internet',
    }[now], now === 'yes');
    void sayNote();
  }

  async function sayNote(problem = '') {
    const words = problem || {
      saving: '',
      yes: '',
      missing: 'Something cleared them. Open this page once with internet, and it gets them again.',
      failed: 'There may be too little disk space, or the connection broke off. It’s tried again each time you open the page.',
      never: 'This browser doesn’t let pages work offline, or not in a private or incognito window.',
    }[kept];
    $('offline-note').textContent = words;
    if (!words && kept === 'yes' && !await navigator.storage?.persisted?.().catch(() => true)) {
      $('offline-note').textContent = 'If this device runs out of space, the browser may clear this and your programs. Save what matters to a file.';
    }
    $('offline-note').hidden = !$('offline-note').textContent;
  }

  /** The check of the library code is a choice of its own. It needs more files than Prove, and more of the browser. */
  async function sayProve() {
    void sayRemove();
    if (getting) return;
    $('stop-prover').hidden = true;
    $('get-prover').hidden = $('get-library').hidden = true;
    try {
      if ((await missing()).length) return say('offline-prove', needs('own').short);
      const able = !(await missing('whole')).length;
      const { own, library } = await heldParts();
      if (getting) return;
      sayHeld('offline-prove', own, SPACE.own);
      $('offline-library-name').hidden = $('offline-library').hidden = !library.total;
      if (able) sayHeld('offline-library', library, SPACE.library);
      else say('offline-library', needs('library').short);
      const ready = own.done === own.total;
      if (ready) store.write(HELD, PACKS);
      else store.drop(HELD);
      if (cut && (cut === 'own' ? ready : library.done === library.total)) {
        cut = null;
        progress.hide();
      }
      $('get-prover').textContent = cut === 'own' ? 'Retry' : 'Make Prove work offline';
      $('get-library').textContent = cut === 'library' ? 'Retry' : 'Make the library check work offline';
      $('get-prover').hidden = ready;
      $('get-library').hidden = !ready || !able || library.done === library.total;
    } catch {
      say('offline-prove', 'Needs internet first');
    }
  }
  /** There's a button to remove the prover while anything of it is here. */
  async function sayRemove() {
    const here = await isHere();
    const button = $('remove-prover'), said = $('removed');
    if (here) said.textContent = '';
    // (what was just said of it comes next, for a keyboard and for who listens)
    else if (document.activeElement === button) said.focus();
    button.hidden = !here;
  }
  function sayHeld(id: string, { done, total }: Held, space: string) {
    if (done < total) say(id, done ? `${megabytes(done)} of ${megabytes(total)} MB is here` : `Needs ${megabytes(total)} MB, takes ${space}`);
    else if (kept === 'yes') say(id, 'Works offline', true);
    else say(id, 'Once the page is saved too');
  }

  /** The browser decides, and most don't ask the reader. */
  const persist = () => navigator.storage?.persist?.().then(() => sayNote(), () => {});

  async function get(part: 'own' | 'library') {
    if (isProving()) return void sayNote('A proof is using the prover. Try again once it’s done.');
    const current = (getting = new AbortController());
    const button = part === 'own' ? 'get-prover' : 'get-library';
    const row = part === 'own' ? 'offline-prove' : 'offline-library';
    $('get-prover').hidden = $('get-library').hidden = true;
    $('stop-prover').hidden = false;
    $('stop-prover').focus();
    say(row, 'Starting…');
    if (!cut) progress.work();
    cut = null;
    void persist();
    let problem = '';
    const unwatch = watchLine((lost) => { say(row, lost ? 'Connection lost. Trying again…' : 'Starting…'); });
    try {
      const short = warned.has(part) ? '' : await unlessCanceled(current.signal, lacksRoom(part));
      if (short) {
        warned.add(part);
        throw Object.assign(new Error(short), { words: `${short} Otherwise, make room, or press the button again to try anyway.` });
      }
      // (the prover counts its first part in the second, and that is here already)
      const first = part === 'own' ? 0 : (await heldParts()).own.total;
      const result = await (await unlessCanceled(current.signal, getProver())).prepare({
        whole: part === 'library',
        signal: current.signal,
        onDownload(done, total, lost) {
          if (done < total) progress.show(done - first, total - first);
          else progress.work();
          if (lost) progress.pause();
          const words = lost ? 'Connection lost. Trying again…' : done < total ? 'Downloading' : 'Getting it ready';
          if ($(row).textContent !== words) say(row, words);
        },
      });
      if (result.outcome === 'broke') {
        console.error(result.message);
        if (result.kind === 'network') cut = part;
        problem = {
          disk: `There isn’t enough disk space. “Prover” below says how much it takes. ${PRIVATE} Otherwise, make room, then try again.`,
          memory: 'This device ran out of memory. Close other tabs, then try again.',
          network: lostNote(),
          axioms: '',
          '': 'The prover couldn’t be made ready. Close other tabs, then try again.',
        }[result.kind];
      }
    } catch (error) {
      const { words } = error as { words?: string };
      if (!words && !current.signal.aborted) console.error(error);
      if (error instanceof TypeError) cut = part;
      problem = words ?? (current.signal.aborted ? '' : cut ? lostNote() : 'The prover didn’t load. Press the button again.');
    } finally { unwatch(); }
    getting = null;
    if (cut) progress.pause();
    else progress.hide();
    const hadFocus = document.activeElement === $('stop-prover');
    await sayProve();
    await sayNote(problem);
    if (hadFocus) $([button, 'get-library'].find((id) => !$(id).hidden) ?? 'more-button').focus();
  }
  $('get-prover').onclick = () => get('own');
  $('get-library').onclick = () => get('library');
  $('stop-prover').onclick = () => getting?.abort();
  // Whoever waits for the line here needn't press Retry once it's back.
  addEventListener('online', () => { if (cut && !getting && $('more').matches(':popover-open')) void get(cut); });
  $('more').addEventListener('toggle', (event) => { if ((event as ToggleEvent).newState === 'open') void sayProve(); });
  document.addEventListener(PROVER_CHANGED, () => void sayProve());

  // Installing

  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    prompt = event as InstallPrompt;
    $('install').hidden = false;
  });
  addEventListener('appinstalled', () => {
    prompt = null;
    $('install').hidden = true;
    void persist();
  });
  $('install').onclick = async () => {
    const asked = prompt;
    prompt = null; // (a browser takes each one once)
    $('install').hidden = true;
    await asked?.prompt();
  };

  // One version at a time

  /** The version that the site has now, or undefined. The sign-in page of a public network answers every address too. */
  async function onSite() {
    const text = await fetch('./sw.js', { cache: 'no-store', signal: AbortSignal.timeout(20_000) }).then((it) => it.text()).catch(() => '');
    return /^const BUILD = \{"version":"(\w+)"/m.exec(text)?.[1];
  }

  /** Another version's worker answers this page. Without it, all comes from the site, and is of one version. */
  async function throwOut(old: string) {
    if (sessionStorage.getItem(THROWN) === VERSION) return sayRun('failed');
    // What is here is only given up where the site really has another version.
    const theirs = await onSite();
    if (!theirs || theirs === old) return sayRun('missing');
    sessionStorage.setItem(THROWN, VERSION);
    save();
    await (await workers!.getRegistration('./'))?.unregister();
    location.reload();
  }

  async function hello(worker: ServiceWorker) {
    const answer = await ask<Hello>(worker, { type: 'hello', version: VERSION });
    if (!answer) return sayRun('failed');
    if (answer.version !== VERSION || answer.other) return throwOut(answer.version);
    sessionStorage.removeItem(THROWN);
    sayRun(answer.whole ? 'yes' : 'missing');
  }

  /** Whether the newer version goes with the prover that is on this device. If none is, that's no loss. */
  async function keepsProver(worker: ServiceWorker) {
    const held = store.read(HELD);
    return held === null || held === (await ask<{ packs: string }>(worker, { type: 'about' }, 5000))?.packs;
  }

  async function offer(worker: ServiceWorker) {
    newer = worker;
    const words = await loses(worker);
    if (checking || there) return; // (About tells of it)
    $('update').querySelector('span')!.textContent = words;
    $('update').hidden = false;
  }
  const loses = async (worker: ServiceWorker) => (await keepsProver(worker) ? '' : ' Prove has to download its files again after it.');

  /** What the reader should know before the page goes. */
  function stops() {
    if (!store.canSave) return 'Your browser isn’t saving your code. Save it to a file first.';
    if (isProving()) return 'A proof is running, and updating stops it.';
    if (getting) return 'A download is running, and updating stops it.';
    return ['compile', 'run'].includes(document.body.dataset.state!) ? 'Your program is running, and updating stops it.' : '';
  }
  let told = '';
  /** Moves to the newer version, if nothing is in the way. Otherwise `tell` says what is. */
  async function update(tell: (words: string) => void, name: string) {
    save();
    const lost = stops();
    if (lost && told !== lost) {
      told = lost;
      return tell(`${lost} Press ${name} again to go on.`);
    }
    const worker = newer;
    // (a page that no worker answers isn't told when one takes over)
    if (!workers?.controller) worker?.addEventListener('statechange', () => { if (worker.state === 'activated') location.reload(); });
    const answer = worker && await ask<{ others: boolean }>(worker, { type: 'replace' }, 5000);
    if (!answer) location.reload();
    else if (answer.others) tell(`Close RattleForge’s other tabs, then press ${name}.`);
  }
  $('update').querySelector<HTMLButtonElement>('.ghost')!.onclick = () => { $('update').hidden = true; };
  $('update').querySelector<HTMLButtonElement>('.go')!.onclick = () => update((words) => { $('update').querySelector('span')!.textContent = ` ${words}`; }, 'Update');

  // The button in About. A newer version is found without it too, each time the page opens, and this asks now.

  let checking = false;
  /** Set once there is something to update to, be it a worker that waits or, without one, just the site. */
  let there = false;
  function sayUpdate(words: string, yes = false) {
    say('update-said', words, yes);
    const hadFocus = document.activeElement === $('check-update');
    $('check-update').hidden = there;
    $('update-now').hidden = !there;
    if (hadFocus && there) $('update-now').focus();
    if (words) $('version').scrollIntoView({ block: 'nearest' });
  }
  async function sayReady() {
    there = true;
    $('update').hidden = true;
    sayUpdate(`A newer version is ready.${newer ? await loses(newer) : ''}`);
  }

  /** Gives what to say, or nothing if a newer version is ready. */
  async function look(): Promise<string | undefined> {
    const theirs = await onSite();
    if (!theirs) return navigator.onLine ? 'The site didn’t answer. Check your connection, then try again.' : 'You’re offline. Connect, then try again.';
    if (theirs === VERSION) return NEWEST;
    const registration = await workers?.getRegistration('./');
    if (!registration?.active) return; // (nothing is kept here, so a reload brings it)
    await registration.update();
    const worker = registration.installing ?? registration.waiting;
    if (!worker) return 'A newer version is on its way. Try again in a few minutes.';
    if (worker.state === 'installing') {
      sayUpdate('Getting the newer version…');
      await new Promise<void>((resolve) => worker.addEventListener('statechange', () => resolve(), { once: true }));
    }
    if (worker.state === 'redundant') return 'The newer version didn’t arrive whole. Try again in a few minutes.';
    newer = worker;
  }
  const NEWEST = 'You have the newest version.';
  $('check-update').hidden = !VERSION;
  $('check-update').onclick = async () => {
    if (checking) return;
    checking = true;
    sayUpdate('Checking…');
    const words = await look().catch((error) => {
      console.warn(error);
      return 'The site didn’t answer. Check your connection, then try again.';
    });
    checking = false;
    if (words) sayUpdate(words, words === NEWEST);
    else if (newer && !$('about-page').matches(':popover-open')) void offer(newer);
    else await sayReady();
  };
  $('update-now').onclick = () => update(sayUpdate, 'Update now');
  $('about-page').addEventListener('beforetoggle', (event) => {
    if ((event as ToggleEvent).newState !== 'open' || checking || !VERSION) return;
    told = '';
    if (newer) void sayReady();
    else sayUpdate(there ? 'A newer version is ready.' : '');
  });

  async function start(workers: ServiceWorkerContainer) {
    let controlled = workers.controller;
    workers.addEventListener('controllerchange', () => {
      // At the first visit this page's own version takes it on. Later, a newer one did, and has the page for it.
      if (controlled) { save(); location.reload(); }
      controlled = workers.controller;
    });
    // A version that came last time, and is waiting. Nothing has been done in this page yet, so it takes over now.
    const waiting = (await workers.getRegistration('./'))?.waiting;
    if (waiting && controlled && await keepsProver(waiting) && (await ask<{ others: boolean }>(waiting, { type: 'replace' }, 5000))?.others === false) return;
    if (controlled) void hello(controlled);

    await ready;
    // (the script itself is always fetched anew, whatever the server says of it)
    const registration = await workers.register('./sw.js', { updateViaCache: 'none' });
    if (registration.waiting && controlled) void offer(registration.waiting);
    const watch = (worker: ServiceWorker | null) => worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && registration.active) void offer(worker);
      if (worker.state === 'activated' && !controlled) void hello(worker);
      if (worker.state === 'redundant' && !registration.active) sayRun('failed');
    });
    watch(registration.installing);
    registration.addEventListener('updatefound', () => watch(registration.installing));
    // After a reload that goes round the worker (Ctrl+Shift+R), the page isn't its own until it asks.
    if (registration.active && !controlled) void hello(registration.active);

    // An installed window can stay open for days.
    let looked = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || Date.now() - looked < HOUR) return;
      looked = Date.now();
      registration.update().catch(() => {});
    });
  }

  sayRun(kept);
  say('offline-prove', '');
  if (workers) start(workers).catch((error) => {
    console.warn(error);
    // Offline, only the search for a newer version fails.
    if (kept === 'saving') sayRun(workers.controller ? kept : 'failed');
  });
  if (matchMedia('(display-mode: standalone)').matches) void persist();
}
