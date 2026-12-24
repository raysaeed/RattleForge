// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The Prove button and what it shows. It checks the program's own code, and trusts the library code that comes with
// Rattle. After that, the reader can have the library code checked too, which takes a second download. A setting does
// that each time.
//
// It says "proved" in one case only: the prover accepted exactly the text that is in the editor now, and that text
// promises something. It says so of the library code only for that same text, and only if no axiom was needed.

import { promisesNothing, readContracts, type Contracts } from './contracts.ts';
import { MAIN, withCode } from './editor.ts';
import { createProgress } from './progress.ts';
import type { ProofReport } from './proof-report.ts';
import { needs, type Need } from './needs.ts';
import { unlessCanceled } from './patient.ts';
import { PRIVATE, SPACE, getProver, lacksRoom, missing, removeProver, toDownload, watchLine, type ProofResult, type ProofStage } from './prover.ts';
import { readRefusal, startInvariants, type Reason } from './refusal.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** A proof that takes longer is stopped. What comes before it, such as the download, may take as long as it needs. */
const TIME_LIMIT = 8 * 60_000;
/** What a proof takes, in the words of the page. */
const MEMORY = '2 GB';
/** Chrome gives the PC's memory in whole powers of two, and an 8 GB PC as 8. */
export const ENOUGH_MEMORY = 8;
/** Set while a proof runs, to what runs. If it is still there when the page opens, the browser closed the page then. */
const UNFINISHED = 'rattleforge.proving';

/** Whether the library code is checked after each proof. */
const LIBRARY = 'rattleforge.library';

/** What the page says while each part is at work. */
const PROVING = { own: 'Proving your code', library: 'Checking the library' };

/** What the prover says when a file of its own, or of the library, isn't as it was written. */
const DAMAGED = /^error: (an interface|made\/\S+) is damaged/m;
const AGAIN = 'Its files on this device have changed, so it didn’t trust them. Press Remove the prover in Settings, then try again. That downloads them again.';

type Own = ProofReport['own']['state'];
type Whole = ProofReport['whole']['state'];
interface Said<State> {
  state: State;
  status: string;
  detail: string;
}

export interface Text {
  text: string;
  files: Record<string, string>;
}

export interface ProofOptions {
  current: () => Text;
  /** Whether the compiler's own checks run in this program. */
  guarded: (source: string) => boolean;
  /** Shows the Proof tab. */
  reveal: () => void;
  goTo: (reason: Reason) => void;
  mark: (reasons: Reason[]) => void;
  writeFile: (file: string, text: string) => void;
  /** Promises written with signs of Rust, which the prover doesn't take, and what puts all of them right. */
  signs: () => { message: string; why: string[]; fixes: boolean; at: number; line: number; column: number; length: number }[];
  fixSigns: () => void;
  /** Puts in the known fix of this program, or null if it has none. */
  fix: () => (() => void) | null;
  /** Gets each new state of what `report` gives, also while a proof runs. */
  onReport?: (report: ProofReport) => void;
}

const same = (a: Text, b: Text) => a.text === b.text && store.sameFiles(a.files, b.files);
const megabytes = (bytes: number) => Math.round(bytes / 1e6);
const element = (tag: string, content: string | (string | HTMLElement)[], className = '') => {
  const it = document.createElement(tag);
  it.append(...(typeof content === 'string' ? withCode(content) : content));
  if (className) it.className = className;
  return it;
};

export function createProof(options: ProofOptions) {
  let running: AbortController | null = null;
  let clock = 0;
  /** What is on screen, and the text that it is about. */
  let own: Said<Own> = { state: 'idle', status: '', detail: '' };
  let whole: Said<Whole> = { state: 'none', status: '', detail: '' };
  let about: Text | null = null;
  let stale = false;
  /** What the check of the library code needs of `about`, once the prover accepted that. */
  let theorem: Uint8Array | null = null;
  /** The rest of what `report` gives. */
  let found: { contracts: Contracts | null; reasons: Reason[]; ownSeconds: number | null; wholeSeconds: number | null } = { contracts: null, reasons: [], ownSeconds: null, wholeSeconds: null };
  let anyway = false;
  /** What Prove says where it has nothing to do. */
  let again = '';
  /** The part whose download ended without a connection, and waits for Retry. */
  let cut: 'own' | 'library' | null = null;
  /** What was last known to be kept of each download, in bytes. A bar that comes back goes on from there. */
  const saved: Record<'own' | 'library', { done: number; total: number } | null> = { own: null, library: null };
  /** The same for the parts that there may be too little disk space for. */
  const warned = new Set<'own' | 'library'>();
  /** Set while the library code is checked. An edit ends that, as its answer would be about a text that is gone. */
  let checksWhole = false;
  let always = store.read(LIBRARY) === 'always';
  store.drop('rattleforge.buttons'); // (a setting that is gone)
  /** What the check of the library code would still download, in bytes. Null if this browser can't do it. */
  let librarySize: number | null = 0;

  function put(id: string, { status, detail }: Said<string>) {
    if ($(`${id}-status`).textContent !== status) $(`${id}-status`).textContent = status;
    $(`${id}-detail`).replaceChildren(...withCode(detail));
    $(`${id}-detail`).hidden = !detail;
  }

  const bars = { own: createProgress($('proof-progress')), library: createProgress($('whole-progress')) };

  function render() {
    // (a download shows its own bar: see downloading)
    for (const [bar, { state }] of [[bars.own, own], [bars.library, whole]] as const) {
      if (state === 'work') bar.work();
      else if (state !== 'load' && !(cut && bar === bars[cut])) bar.hide();
    }
    const { dataset } = document.body;
    dataset.proof = stale ? 'stale' : own.state;
    if (cut) dataset.cut = cut;
    else delete dataset.cut;
    // (where only the download failed, the prover hasn't said anything)
    $('proof-words').querySelector('summary')!.textContent = cut === 'own' ? 'Technical details' : 'The prover’s own words';
    $('whole-words').querySelector('summary')!.textContent = cut === 'library' ? 'Technical details' : 'The prover’s own words';
    $('proof-retry').hidden = cut !== 'own';
    $('whole-retry').hidden = cut !== 'library';
    // (what still runs shows that it does)
    dataset.whole = stale && !running && whole.state !== 'none' ? 'stale' : whole.state;
    put('proof', stale ? { state: 'stale', status: 'Changed since the last proof', detail: `What’s below is about the text before your change. Press Prove to check it again.` } : own);
    if ($('proof-again').textContent !== again) $('proof-again').textContent = again;
    put('whole', whole);
    $('whole').hidden = whole.state === 'none';
    $('prove').hidden = !!running;
    $('cancel-proof').hidden = !running;
    const passed = !stale && whole.state === 'passed', proved = !stale && own.state === 'proved';
    // The library code can only be checked with the proof that was just made. A refusal is final, so that isn't asked twice.
    $('library').hidden = !!running || cut === 'library' || stale || !theorem || whole.state === 'refused';
    $('library-trust').hidden = $('library-note').hidden = passed;
    const check = $<HTMLButtonElement>('check-library');
    check.hidden = librarySize === null && !passed;
    // Once it's done, it stays as a sign of that (style.css), with nothing left to press.
    check.disabled = passed;
    check.querySelector('span')!.textContent = passed ? 'Library checked' : 'Check the library code too';
    $('library-hint').hidden = librarySize === null || own.state !== 'proved';
    $('library-note').textContent = librarySize === null ? `${needs('library').title}. ${needs('library').how}` : librarySize ? `Downloads ${megabytes(librarySize)} MB the first time and takes ${SPACE.library} of space.` : '';
    const more = stale ? [] : learnMore();
    $('proof-more').hidden = !more.length;
    $('proof-limits').replaceChildren(...more.map((text) => element('p', text)));
    // The button shows this with its color and its checks (style.css).
    $('prove').setAttribute('aria-label', `Prove. ${proved ? `Your code is proved, and the library code ${passed ? 'is checked' : whole.state === 'refused' ? 'didn’t pass' : librarySize === null ? 'isn’t checked' : 'isn’t checked. Press again to check it'}`
      : passed ? 'Checked, but this code promises nothing' : stale ? 'Your code changed since the last proof' : 'Your code isn’t proved yet'}`);
    // (while that one is away, this one is there)
    $('cancel-proof').setAttribute('aria-label', `Cancel. ${['load', 'work'].includes(whole.state) ? PROVING.library : PROVING.own}`);
    options.onReport?.(report());
  }

  const report = (): ProofReport => ({
    about: about && { text: about.text, files: { ...about.files } },
    stale,
    own: { ...own, contracts: found.contracts, reasons: found.reasons, seconds: found.ownSeconds },
    whole: { ...whole, seconds: found.wholeSeconds },
  });

  function clearWhole() {
    found.wholeSeconds = null;
    whole = { state: 'none', status: '', detail: '' };
    $('whole-words').hidden = true;
    if (cut === 'library') cut = null;
  }

  function clear() {
    $('proof-body').replaceChildren();
    $('proof-words').hidden = true;
    about = null;
    theorem = null;
    again = '';
    cut = null;
    found = { contracts: null, reasons: [], ownSeconds: null, wholeSeconds: null };
    stale = false;
    clearWhole();
    options.mark([]);
  }

  /** Shows an answer about the program's own code, and remembers which text it is about. */
  function settle(state: Own, text: Text | null, status: string, detail = '') {
    own = { state, status, detail };
    about = text;
    changed();
    render();
  }

  function say(state: Whole, status: string, detail = '') {
    whole = { state, status, detail };
    render();
  }

  const idle = () => settle('idle', null, 'Do the promises always hold?', 'Run tries your program once. Prove checks what its functions promise, for every input there is.');

  /** Called at each edit, so it has to be quick. */
  function changed() {
    const now = !!about && !same(options.current(), about);
    if (now === stale) return;
    stale = now;
    again = '';
    render();
    if (stale && checksWhole) running?.abort();
  }

  const fact = (label: string, content: string | HTMLElement) => element('span', [element('b', label), ' ', content], 'fact');
  const code = (text: string) => element('code', [text]);

  function list(contracts: Contracts) {
    const items = contracts.functions.map(({ name, line, needs, keeps, ends, neverPanics }) => {
      const lines: (string | HTMLElement)[] = [];
      for (const text of keeps) lines.push(fact(ends ? 'Always' : 'When it returns', code(text)));
      if (ends) lines.push(fact('Always', 'ends, and never panics'));
      else if (neverPanics) lines.push(fact('Always', 'free of panics'));
      for (const text of needs) lines.push(fact(keeps.length || neverPanics ? 'As long as' : 'Every call gives', code(text)));
      return row({ file: MAIN, line, title: `\`${name}\`` }, lines);
    });
    for (const { type, line, text } of contracts.invariants) items.push(row({ file: MAIN, line, title: `Every \`${type}\`` }, [fact('Always', code(text))]));
    for (const { line, text } of contracts.facts) items.push(row({ file: MAIN, line, title: '`prove!`' }, [fact('There', code(text))]));
    $('proof-body').replaceChildren(element('ol', items, 'reasons'));
  }

  /** What an accepted proof leaves open, for those who want to know. Empty while nothing was accepted. */
  function learnMore(): string[] {
    const { contracts, ownSeconds, wholeSeconds } = found;
    const proved = own.state === 'proved', passed = whole.state === 'passed';
    if (!contracts || !proved && !passed) return [];
    return [
      proved && 'Rattle calls the promises of a function its contract. A proof is about what the contracts say, so read yours twice: they may say too little.',
      proved && contracts.functions.some(({ ends, neverPanics }) => !ends || !neverPanics) && 'A function that isn’t marked `#[total]` may still run forever, and without `#[never_panics]` it may panic.',
      proved && contracts.hidden && 'Macros in this program may write more contracts, which aren’t in this list.',
      passed ? 'The library’s own proofs were checked before, by this same prover. Now it has put them together with your code’s, and nothing in them was left unproved. So for every input, the program does nothing undefined, such as reading memory that isn’t its own. It can still run out of memory.'
        : 'Your code uses library code that comes with Rattle, such as `println!`. This proof takes what that promises as true.',
      'This is about the program as the compiler reads it, for a 64-bit PC with Linux. Run uses WebAssembly that another tool makes from your code, and no proof covers that tool.',
      ownSeconds !== null && `Your code took ${ownSeconds} seconds${passed && wholeSeconds !== null ? `, and the library code ${wholeSeconds}` : ''}.`,
    ].filter((it): it is string => !!it);
  }

  function row(reason: Reason, more: (string | HTMLElement)[]) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    if (reason.line) button.append(element('b', `${reason.file === MAIN ? '' : `${nameOf(reason.file)}, `}line ${reason.line}`.replace(/^l/, 'L'), 'where'));
    const words = element('span', [element('strong', reason.title), ...more], 'words');
    button.append(words);
    button.disabled = !reason.line;
    button.onclick = () => options.goTo(reason);
    item.append(button);
    return item;
  }

  function refused(text: Text, result: ProofResult, contracts: Contracts) {
    if (DAMAGED.test(result.text)) return settle('failed', null, 'The prover needs a new download', `${AGAIN} This says nothing about your program.`);
    const { kind, reasons: said, invariants } = readRefusal(result.text);
    // Where a promise has signs of Rust, what the prover says of that function comes from them, so the plain words take its place.
    const signs = kind === 'mistake' && !stale ? options.signs() : [];
    const lineAt = (place: number) => text.text.slice(0, place).split('\n').length;
    const spoiled = contracts.functions.filter(({ from, to }) => signs.some(({ at }) => from <= at && at < to)).map(({ from, to }) => [lineAt(from), lineAt(to)]);
    const rest = said.filter(({ file, line }) => !(file === MAIN && line && spoiled.some(([first, last]) => first <= line && line <= last)));
    const reasons: Reason[] = [...signs.map(({ message, why, line, column, length }) => ({ file: MAIN, line, column, length, title: message, plain: why.join('\n') })), ...rest];
    if (kind !== 'limit') found.reasons = reasons;
    const count = reasons.length;
    if (kind === 'limit') settle('failed', text, 'The prover gave up', 'This says nothing about your program. It’s too large for the prover, or uses something that the prover can’t do yet.');
    else if (kind === 'mistake') settle('open', text, count === 1 ? 'A mistake to fix first' : `${count} mistakes to fix first`, signs.length ? 'The prover can’t read this promise yet, so nothing is proved. Promises have signs of their own.' : 'The prover can’t read this contract or proof yet, so nothing is proved.');
    else settle('open', text, count === 1 ? 'One thing isn’t proved' : `${count} things aren’t proved`, promisesNothing(contracts) ? 'Rattle asks for a proof wherever this program could go wrong.' : 'So the program may break a promise, or the prover needs help to see that it doesn’t.');
    const body: HTMLElement[] = [element('ol', reasons.map((reason) => row(reason, [
      ...(reason.plain ? [element('span', reason.plain, 'plain')] : reason.detail ? [kind === 'open' ? code(reason.detail) : element('small', reason.detail)] : []),
      ...(reason.here ? [fact('Here', code(reason.here))] : []),
      ...(reason.example ? [fact('For example', code(reason.example))] : []),
    ])), 'reasons')];
    if (signs.some(({ fixes }) => fixes)) {
      const button = element('button', 'Fix it for me', 'go') as HTMLButtonElement;
      button.onclick = () => { if (!stale) options.fixSigns(); };
      body.push(element('div', [button, element('p', 'This writes the signs that a promise takes. You can undo it.')], 'fix'));
    } else if (invariants) {
      const help = element('div', [
        element('p', 'The prover needs to know what holds each time a loop starts a turn. That’s called an invariant. Until you write it, the prover knows nothing about what happened before that turn.'),
      ], 'help');
      const file = 'proofs/Invariants.antt';
      if (!text.files[file]) {
        const start = element('button', 'Start the invariants', 'ghost') as HTMLButtonElement;
        start.onclick = () => options.writeFile(file, startInvariants(invariants));
        help.append(start);
      }
      body.push(help);
    } else if (kind === 'open') {
      const fix = options.fix();
      if (fix) {
        const button = element('button', 'Fix it for me', 'go') as HTMLButtonElement;
        button.onclick = () => { if (!stale) fix(); };
        body.push(element('div', [button, element('p', 'This writes `low + (high - low) / 2` in its place, which never goes over the limit. You can undo it.')], 'fix'));
      } else body.push(element('p', 'If this can really happen, fix the code or the promise. If it can’t, the prover needs your help: add a proof with the Proofs button above the code. The prover’s own words below say how that starts.', 'limits'));
    }
    $('proof-body').replaceChildren(...body);
    $('proof-words').hidden = false;
    $('proof-text').textContent = result.text.replaceAll('src/program/', '').trim();
    if (kind !== 'limit') options.mark(rest.filter((reason) => reason.line));
  }

  /** Shows what goes on, with the seconds that it takes. */
  function count(show: (detail: string) => void, usual: string, meanwhile: string) {
    const began = performance.now();
    const tick = () => show(`${Math.floor((performance.now() - began) / 1000)} s. ${usual} ${meanwhile}`);
    clearInterval(clock);
    tick();
    clock = window.setInterval(tick, 1000);
  }

  /** Shows how far a download is, and gives what to say of it. */
  function downloading(part: 'own' | 'library', done: number, total: number, lost = false): string {
    document.body.style.setProperty('--loaded', String(done / total));
    saved[part] = { done, total };
    if (done < total) bars[part].show(done, total);
    else bars[part].work();
    if (lost) {
      bars[part].pause();
      return `${amount(part)} is saved, and it goes on from there.`;
    }
    return done < total ? `It takes ${SPACE[part]} of space, and is only needed the first time.` : 'The download is done. Now it’s being made ready.';
  }

  /** Rounded down, as the bar does. */
  const amount = (part: 'own' | 'library') => (saved[part] ? `${Math.floor(saved[part].done / 1e6)} of ${megabytes(saved[part].total)} MB` : '');
  const TRYING = 'Connection lost. Trying again…';

  /** A download that ended without a connection, after some tries. The bar stays, with what is saved. */
  function cutOff(part: 'own' | 'library', message: string): [string, string] {
    cut = part;
    if (saved[part]) bars[part].show(saved[part].done, saved[part].total);
    else bars[part].hide();
    bars[part].pause();
    const words = $(part === 'own' ? 'proof-words' : 'whole-words');
    words.hidden = false;
    $(part === 'own' ? 'proof-text' : 'whole-text').textContent = message;
    const goesOn = saved[part]?.done ? `${amount(part)} is saved, and Retry goes on from there.` : 'Press Retry once you’re connected.';
    if (/ is damaged$/.test(message)) return ['The download arrived damaged', goesOn];
    if (/^can't load \S+: \d+$/.test(message)) return ['The download stopped', `The site didn’t send one of the files. ${goesOn}`];
    return ['Connection lost', `${navigator.onLine ? '' : 'You’re offline. '}${goesOn}`];
  }

  /** Runs one part of the work, and stops it if the proof takes too long. `begin` says that the download is behind it. */
  async function limited(current: AbortController, work: (signal: AbortSignal, begin: () => void) => Promise<ProofResult>): Promise<ProofResult & { late: boolean }> {
    const part = new AbortController();
    let late = false;
    let limit = 0;
    const begin = () => { limit ||= window.setTimeout(() => { late = true; part.abort(); }, TIME_LIMIT); };
    const stop = () => part.abort();
    current.signal.addEventListener('abort', stop);
    if (current.signal.aborted) part.abort();
    try { return { ...await work(part.signal, begin), late }; } finally {
      clearTimeout(limit);
      clearInterval(clock);
      current.signal.removeEventListener('abort', stop);
    }
  }

  const WHY: Record<'disk' | 'memory' | '', [string, string]> = {
    disk: ['There isn’t enough disk space', `Prove needs ${SPACE.own} of free space. ${PRIVATE} Otherwise, make room, then try again.`],
    memory: ['The prover ran out of memory', 'Close other tabs and apps, then try again. This says nothing about your program.'],
    '': ['The prover stopped working', 'This says nothing about your program. Close other tabs, then try again.'],
  };

  /** Checks the program's own code, and says whether the library code can be checked after it. */
  async function proveOwn(current: AbortController, now: Text, contracts: Contracts): Promise<boolean> {
    own = { state: 'load', status: 'Getting the prover ready', detail: '' };
    render();
    if (saved.own && saved.own.done < saved.own.total) bars.own.show(saved.own.done, saved.own.total);
    else {
      bars.own.work();
      document.body.style.setProperty('--loaded', '0');
    }
    const onLost = (lost: boolean) => {
      if (running !== current || own.state !== 'load') return;
      if (lost) bars.own.pause();
      own = { ...own, status: lost ? TRYING : 'Getting the prover ready' };
      render();
    };
    const unwatch = watchLine(onLost);
    let result: (ProofResult & { late: boolean }) | null = null;
    let problem = '', connection = false;
    let need: Need | null = null;
    try {
      const lacks = await unlessCanceled(current.signal, missing());
      const short = lacks.length || warned.has('own') ? '' : await unlessCanceled(current.signal, lacksRoom('own'));
      if (running !== current) return false;
      if (short) return tooLittleRoom(short);
      if (lacks.length) {
        console.info(`This browser lacks ${lacks.join(', ')}.`);
        need = needs('own');
      } else {
        const prover = await unlessCanceled(current.signal, getProver());
        result = await limited(current, (signal, begin) => prover.prove({ [MAIN]: now.text, ...now.files }, {
          signal,
          onLost,
          onDownload(done, total, lost) {
            if (running !== current) return;
            const detail = downloading('own', done, total, lost);
            const status = lost ? TRYING : done < total ? 'Downloading the prover' : 'Getting the prover ready';
            if (detail === own.detail && status === own.status) return;
            own = { state: 'load', status, detail };
            render();
          },
          onStage(stage) {
            if (stage !== 'load') begin();
            if (running !== current || stage === 'load') return;
            own = { state: 'work', status: PROVING.own, detail: own.detail };
            if (stage === 'theorem') count((detail) => { own.detail = detail; render(); }, 'Most programs take 10 to 60 seconds.', 'You can keep working.');
            else render();
          },
        }));
      }
    } catch (error) {
      if (!current.signal.aborted) console.error(error);
      connection = error instanceof TypeError;
      problem = error instanceof Error ? error.message : String(error);
    } finally { unwatch(); }
    // If another program was opened meanwhile, this isn't about it.
    if (running !== current) return false;
    found.contracts = contracts;
    if (result?.times.theorem !== undefined) found.ownSeconds = Math.round((result.times.theorem + (result.times.typing ?? 0)) / 1000);

    if (need) settle('failed', null, need.title, `${need.how} Run works without it.`);
    else if (current.signal.aborted && !result) settle('stopped', null, 'Canceled', 'Nothing was proved.');
    else if (!result && connection) settle('failed', null, ...cutOff('own', problem));
    else if (!result) settle('failed', null, 'The prover didn’t start', problem);
    else if (result.outcome === 'stopped') {
      if (result.late) settle('failed', now, 'The proof took over 8 minutes, so it was stopped', 'This says nothing about your program. Press Prove to try again, or split it into smaller functions, which are faster to prove.');
      else settle('stopped', null, 'Canceled', 'Nothing was proved.');
    } else if (result.outcome === 'broke') {
      console.error(result.message);
      if (result.kind === 'network') settle('failed', null, ...cutOff('own', result.message));
      else {
        settle('failed', null, ...WHY[result.kind === 'axioms' ? '' : result.kind]);
        $('proof-words').hidden = false;
        $('proof-text').textContent = result.message;
      }
    } else if (result.outcome === 'refused') refused(now, result, contracts);
    else {
      theorem = result.theorem;
      if (!promisesNothing(contracts)) {
        list(contracts);
        settle('proved', now, 'Your code is proved', 'It keeps each of these promises for every input, not only for the ones you tried.');
      } else if (options.guarded(now.text)) promisedNothing(now, contracts);
      else settle('nothing', now, 'No promises to prove', 'The prover found no step that could go wrong, such as an overflow. The program has no contracts, so it promises nothing about its answers.');
    }
    if (theorem) void sizeLibrary();
    return !!theorem;
  }

  /** The offer to go on all the same, as the browser may be wrong about its room. */
  function tooLittleRoom(short: string) {
    settle('failed', null, 'There may not be enough disk space', `${short} Otherwise, make room, then try again.`);
    const go = element('button', 'Try anyway', 'ghost');
    go.onclick = () => { warned.add('own'); $('prove').click(); };
    $('proof-body').replaceChildren(go);
    return false;
  }

  async function sizeLibrary() {
    try {
      librarySize = (await missing('whole')).length ? null : await toDownload('library');
      render();
    } catch (error) { console.error(error); }
  }

  function promisedNothing(now: Text, contracts: Contracts) {
    found.contracts = contracts;
    settle('nothing', now, 'No promises to prove', contracts.hidden
      ? 'Only macros write contracts in this program, and the page can’t say what those promise. Write one on a function, and Prove checks it.'
      : 'This program has no contracts. Say what a function promises, and Prove checks that for every input:');
    if (!contracts.hidden) $('proof-body').replaceChildren(element('pre', ['fn half(n: u32) -> u32\n    ensures { result * 2 ≤ n }\n{\n    n / 2\n}']));
  }

  /** Checks the library code that the program uses, with the theorem of the text that is shown. */
  async function proveWhole(current: AbortController, contracts: Contracts, goesOn: boolean) {
    const proved = own.state === 'proved';
    const stands = proved ? 'Your code is still proved.' : 'What’s above still stands.';
    document.body.style.setProperty('--loaded', '0');
    cut = null;
    say('load', 'Getting the library check ready');
    if (saved.library && saved.library.done < saved.library.total) bars.library.show(saved.library.done, saved.library.total);
    else bars.library.work();
    const onLost = (lost: boolean) => {
      if (running !== current || whole.state !== 'load') return;
      if (lost) bars.library.pause();
      say('load', lost ? TRYING : 'Getting the library check ready', whole.detail);
    };
    const unwatch = watchLine(onLost);
    if (goesOn) $('whole').scrollIntoView({ block: 'nearest' });
    let result: (ProofResult & { late: boolean }) | null = null;
    let lacks: string[] = [];
    let short = '', problem = '';
    try {
      lacks = await unlessCanceled(current.signal, missing('whole'));
      if (!lacks.length && !warned.has('library')) short = await lacksRoom('library');
      if (!lacks.length && !short) {
        const prover = await unlessCanceled(current.signal, getProver());
        // (the prover counts its first part too, which is here already)
        const { own: { total: first } } = await unlessCanceled(current.signal, prover.held());
        result = await limited(current, (signal, begin) => prover.verify(theorem!, {
          signal,
          onLost,
          onDownload(done, total, lost) {
            if (running !== current) return;
            const detail = downloading('library', done - first, total - first, lost);
            const status = lost ? TRYING : done < total ? 'Downloading the library’s proofs' : 'Getting the library check ready';
            if (detail !== whole.detail || status !== whole.status) say('load', status, detail);
          },
          onStage(stage: ProofStage) {
            if (stage !== 'load') begin();
            if (running !== current || stage !== 'verdict') return;
            count((detail) => say('work', PROVING.library, detail), 'Most programs take 10 to 60 seconds.', 'A change to your code ends it.');
          },
        }));
      }
    } catch (error) {
      if (!current.signal.aborted) console.error(error);
      if (error instanceof TypeError) problem = error.message;
    } finally { unwatch(); }
    if (running !== current) return;

    const words = (text: string) => {
      $('whole-words').hidden = !text;
      $('whole-text').textContent = text.replaceAll('src/program/', '').trim();
    };
    if (lacks.length) {
      console.info(`This browser lacks ${lacks.join(', ')}.`);
      const { title, how } = needs('library');
      say('failed', title, `${how} ${stands}`);
    } else if (short) {
      warned.add('library');
      say('failed', 'There may not be enough disk space', `${short} Press the button again to try anyway. ${stands}`);
    } else if (problem || result?.outcome === 'broke' && result.kind === 'network') {
      const [title, detail] = cutOff('library', problem || result!.message);
      say('failed', title, `${detail} ${stands}`);
    } else if (!result && !current.signal.aborted) say('failed', 'The library check didn’t start', `Press the button to try again. ${stands}`);
    else if (!result || result.outcome === 'stopped') {
      if (result?.late) say('failed', 'The library check took over 8 minutes, so it was stopped', `This says nothing about your program. Press Prove to try it again. ${stands}`);
      else if (stale) say('stopped', 'The library check was stopped', 'You changed your code, and this was about the text before that. Press Prove to start again.');
      else say('stopped', 'The library check was canceled', stands);
    } else if (result.outcome === 'broke') {
      console.error(result.message);
      const why = {
        disk: `It needs ${SPACE.library} more disk space. ${PRIVATE} Otherwise, make room, then try again.`,
        memory: 'It ran out of memory. Close other tabs and apps, then try again.',
        axioms: 'Something that it rests on has no proof. The prover’s own words below say what.',
        '': 'The prover stopped working. Close other tabs, then try again.',
      }[result.kind as Exclude<ProofResult['kind'], 'network'>];
      say('failed', 'The library check didn’t finish', `${why} ${stands}`);
      words(result.text || result.message);
    } else if (result.outcome === 'refused') {
      if (DAMAGED.test(result.text)) say('failed', 'The library check didn’t finish', `${AGAIN} ${stands}`);
      else if (readRefusal(result.text).kind === 'limit') say('failed', 'The library check didn’t finish', `The program is too large for it, or uses something that it can’t do yet. ${stands}`);
      else say('refused', proved ? 'Your code is proved, but the library code it uses isn’t' : 'The library code it uses isn’t proved', 'Some of that library code has no proof, or its proof doesn’t fit with your code.');
      words(result.text);
    } else {
      found.wholeSeconds = Math.round((result.times.verdict ?? 0) / 1000);
      say('passed', 'The library code is proved too', promisesNothing(contracts)
        ? 'Your code and all the library code it uses were checked together. Your code promises nothing about its answers, so this doesn’t either.'
        : 'Your code and all the library code it uses were checked together.');
    }
  }

  /** Whether the prover accepted exactly the text that is in the editor now. */
  const isAccepted = () => !!theorem && !!about && same(options.current(), about);

  /** The answer is there already, so the prover doesn't start. */
  function sayAgain(why = 'Nothing changed, so there’s no need to run it again.') {
    again = '';
    render(); // (so that the next press is heard too)
    again = `Already ${own.state === 'proved' ? 'proved' : 'checked'}. ${why}`;
    requestAnimationFrame(render);
    $('proof-state').scrollIntoView({ block: 'nearest' });
  }

  /**
   * What the Prove button does. The same text gives the same answer, so once the program is proved, it goes on to the
   * library code, and after that there's nothing to do. What failed, or was stopped, runs again.
   */
  async function press() {
    if (running) return;
    if (!isAccepted()) return prove(always ? 'both' : 'own');
    options.reveal();
    if (whole.state === 'passed' || whole.state === 'refused') return sayAgain();
    await sizeLibrary();
    // Too little room is told of first. (`proveWhole` does so)
    const short = librarySize && !warned.has('library') ? await lacksRoom('library').catch(() => '') : '';
    if (running || !isAccepted()) return;
    if (librarySize === null) return sayAgain(`${needs('library').title}. ${needs('library').how}`);
    if (!librarySize || short || always) return prove('both');
    $('ask-library-detail').textContent = `The second tick is for the library code that your program uses. That downloads ${megabytes(librarySize)} MB, only this once, and takes ${SPACE.library} of space.`;
    if (!$('ask-library').matches(':popover-open')) $('ask-library').showPopover();
  }

  /** `parts` is what the reader asked for. The library code is always checked after the program's own. */
  async function prove(parts: 'own' | 'both') {
    if (running) return;
    options.reveal();
    const { text, files } = options.current();
    const now: Text = { text, files: { ...files } };
    const contracts = readContracts(text);
    const goesOn = parts === 'both' && isAccepted();
    if (goesOn) {
      again = '';
      clearWhole();
    } else {
      clear();
      if (contracts.outside) return settle('failed', now, 'This program can’t be proved here', 'It has an `extern` block, so it works with code from another language. The prover would take that code’s contract as true, and nothing here can check it.');
      if (parts === 'own' && promisesNothing(contracts) && options.guarded(text)) return promisedNothing(now, contracts);
    }
    const memory = (navigator as { deviceMemory?: number }).deviceMemory;
    if (memory !== undefined && memory < ENOUGH_MEMORY && !anyway) {
      settle('failed', null, 'This device may be too small', `A proof needs about ${MEMORY} of free memory, and this device has about ${memory} GB in all. The page could close in the middle. Your code is saved either way.`);
      const go = element('button', 'Try anyway', 'ghost');
      go.onclick = () => { anyway = true; void prove(parts); };
      $('proof-body').replaceChildren(go);
      return;
    }

    const fromLibrary = document.activeElement === $('check-library');
    const current = (running = new AbortController());
    store.write(UNFINISHED, 'own');
    if (fromLibrary || [$('prove'), $('proof-retry'), $('whole-retry')].includes(document.activeElement as HTMLElement)) {
      // The button that was pressed goes away now, and a keyboard would lose its place.
      render();
      $('cancel-proof').focus();
    }
    if ((goesOn || await proveOwn(current, now, contracts)) && parts === 'both' && running === current && !stale) {
      store.write(UNFINISHED, 'whole');
      checksWhole = true;
      await proveWhole(current, contracts, goesOn);
      if (running === current) await sizeLibrary();
    }
    if (running !== current) return;
    checksWhole = false;
    store.drop(UNFINISHED);
    const hadFocus = document.activeElement === $('cancel-proof');
    running = null;
    render();
    if (hadFocus) $(fromLibrary && !$('library').hidden && !$('check-library').hidden && whole.state !== 'passed' ? 'check-library' : 'prove').focus();
  }

  function cancel() {
    running?.abort();
  }

  $('prove').onclick = press;
  /** Goes on with what the lost connection ended. */
  function retry() {
    if (running || !cut) return;
    if (cut === 'library') void prove('both');
    else void press();
  }
  $('proof-retry').onclick = $('whole-retry').onclick = retry;
  // Whoever waits for the line needn't press anything once it's back.
  addEventListener('online', retry);
  $('ask-library-go').onclick = () => {
    $('ask-library').hidePopover(); // (the focus goes back to where it was)
    if (isAccepted()) void prove('both');
  };
  $('check-library').onclick = () => prove('both');
  const setting = $<HTMLInputElement>('always-library');
  setting.checked = always;
  setting.onchange = () => {
    always = setting.checked;
    if (always) store.write(LIBRARY, 'always');
    else store.drop(LIBRARY);
  };
  $('cancel-proof').onclick = cancel;
  $('remove-prover').onclick = async () => {
    const said = $('removed');
    try {
      if (running) throw new Error('a proof runs');
      await removeProver();
      saved.own = saved.library = null;
      said.textContent = 'Removed. The next proof downloads it again.';
    } catch { said.textContent = 'It’s in use. Cancel the proof, or close RattleForge’s other tabs.'; }
  };
  addEventListener('pagehide', () => { if (running) store.drop(UNFINISHED); });

  return {
    report,
    changed,
    /** Another program was opened. */
    reset() {
      running?.abort();
      if (running) store.drop(UNFINISHED);
      running = null;
      checksWhole = false;
      clearInterval(clock);
      clear();
      idle();
    },
    /** Says so if the last proof took the whole page with it. */
    checkLastTime() {
      const what = store.read(UNFINISHED);
      if (what === null) return;
      store.drop(UNFINISHED);
      const hint = what !== 'whole' ? '' : always ? ' Checking only your code takes less memory. For that, turn off “Always check the library code too” in Settings.' : ' Checking only your code takes less memory.';
      settle('failed', null, what === 'whole' ? 'The page closed during the library check' : 'The page closed during a proof', `The PC may have run out of memory. Close other tabs and apps, then try again. Your code is still here.${hint}`);
      options.reveal();
    },
  };
}

export const nameOf = (file: string) => ({ [MAIN]: 'Program', 'specs/Lib.antt': 'Specs', 'proofs/Invariants.antt': 'Invariants', 'proofs/Lib.antt': 'Proofs' })[file] ?? file;
