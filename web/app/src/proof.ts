// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// The Prove button and what it shows. It says "proved" in one case only: the prover accepted exactly the text that
// is in the editor now, and that text promises something.

import { promisesNothing, readContracts, type Contracts } from './contracts.ts';
import { MAIN, withCode } from './editor.ts';
import { getProver, missing, removeProver, type ProofResult } from './prover.ts';
import { readRefusal, startInvariants, type Reason } from './refusal.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** A proof that takes longer is stopped. */
const TIME_LIMIT = 8 * 60_000;
/** Chrome gives the PC's memory in whole powers of two, and an 8 GB PC as 8. */
const ENOUGH_MEMORY = 8;
/** Set while a proof runs. If it is still there when the page opens, the browser closed the page in the middle. */
const UNFINISHED = 'rattleforge.proving';

type State = 'idle' | 'load' | 'work' | 'proved' | 'open' | 'nothing' | 'stale' | 'stopped' | 'failed';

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
  /** The text that the shown answer is about, and that answer's state. */
  let about: Text | null = null;
  let answer: State = 'idle';
  let anyway = false;

  function show(state: State, status: string, detail = '') {
    document.body.dataset.proof = state;
    if ($('proof-status').textContent !== status) $('proof-status').textContent = status;
    $('proof-detail').replaceChildren(...withCode(detail));
    $('proof-detail').hidden = !detail;
    const busy = state === 'load' || state === 'work';
    $('prove').hidden = busy;
    $('cancel-proof').hidden = !busy;
    const proved = state === 'proved';
    // A phone has room for the last word only (style.css).
    $('seal-text').innerHTML = proved ? '<span class="wide">Contracts </span><span class="last">proved</span>' : 'Not proved';
    $('seal-title').textContent = proved ? 'These contracts are proved' : 'Nothing here is proved yet';
  }

  /** New words under the same state, as while something goes on. */
  function tell(detail: string) {
    $('proof-detail').textContent = detail;
    $('proof-detail').hidden = false;
  }

  function clear() {
    $('proof-body').replaceChildren();
    $('proof-words').hidden = true;
    options.mark([]);
  }

  /** Shows an answer, and remembers which text it is about. */
  function settle(state: State, text: Text | null, status: string, detail = '') {
    answer = state;
    about = text;
    show(state, status, detail);
  }

  const idle = () => settle('idle', null, 'Do the promises always hold?', 'Run tries your program once. Prove checks what its functions promise, for every input there is.');

  /** Called at each edit, so it has to be quick. */
  function changed() {
    if (running || !about) return;
    const now = options.current();
    if (same(now, about)) {
      if (document.body.dataset.proof === 'stale') restore();
    } else if (document.body.dataset.proof !== 'stale') {
      kept = { status: $('proof-status').textContent!, detail: [...$('proof-detail').childNodes] };
      show('stale', 'Changed since the last proof', 'What’s below is about the text before your change. Press Prove to check it again.');
    }
  }
  let kept = { status: '', detail: [] as Node[] };
  function restore() {
    show(answer, kept.status);
    $('proof-detail').replaceChildren(...kept.detail);
    $('proof-detail').hidden = !kept.detail.length;
  }

  const fact = (label: string, content: string | HTMLElement) => element('span', [element('b', label), ' ', content], 'fact');
  const code = (text: string) => element('code', [text]);

  function list(contracts: Contracts, times: ProofResult['times']) {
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
    const proved = element('ol', items, 'reasons');
    const limits = [
      'This is about the contracts in your code. It isn’t a proof of the whole program, and it takes the standard library’s own contracts as true.',
      contracts.functions.some(({ ends, neverPanics }) => !ends || !neverPanics) && 'A function that isn’t marked `#[total]` may still run forever, and without `#[never_panics]` it may panic.',
      contracts.hidden && 'Macros in this program may write more contracts, which aren’t in this list.',
      times.theorem !== undefined && `It took ${Math.round((times.theorem + (times.typing ?? 0)) / 1000)} seconds.`,
    ].filter((it): it is string => !!it);
    $('proof-body').replaceChildren(proved, element('p', limits.join(' '), 'limits'));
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
    const { kind, reasons, invariants } = readRefusal(result.text);
    const count = reasons.length;
    if (kind === 'limit') settle('failed', text, 'The prover gave up', 'This says nothing about your program. It’s too large for the prover, or uses something that the prover can’t do yet.');
    else if (kind === 'mistake') settle('open', text, count === 1 ? 'A mistake to fix first' : `${count} mistakes to fix first`, 'The prover can’t read this contract or proof yet, so nothing is proved.');
    else settle('open', text, count === 1 ? 'One thing isn’t proved' : `${count} things aren’t proved`, promisesNothing(contracts) ? 'Rattle asks for a proof wherever this program could go wrong.' : 'So the program may break its contract, or the prover needs help to see that it doesn’t.');
    const body: HTMLElement[] = [element('ol', reasons.map((reason) => row(reason, [
      ...(reason.detail ? [kind === 'open' ? code(reason.detail) : element('small', reason.detail)] : []),
      ...(reason.here ? [fact('Here', code(reason.here))] : []),
      ...(reason.example ? [fact('For example', code(reason.example))] : []),
    ])), 'reasons')];
    if (invariants) {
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
    } else if (kind === 'open') body.push(element('p', 'If the promise is wrong for some input, fix the code or the promise. If it always holds, prove the step yourself in Proofs. The prover’s own words below say what it knows, and how a proof starts.', 'limits'));
    $('proof-body').replaceChildren(...body);
    $('proof-words').hidden = false;
    $('proof-text').textContent = result.text.replaceAll('src/program/', '').trim();
    if (kind !== 'limit') options.mark(reasons.filter((reason) => reason.line));
  }

  async function prove() {
    if (running) return;
    clear();
    options.reveal();
    const { text, files } = options.current();
    const now: Text = { text, files: { ...files } };
    const contracts = readContracts(text);

    if (contracts.outside) return settle('failed', now, 'This program can’t be proved here', 'It has an `extern` block, so it works with code from another language. The prover would take that code’s contract as true, and nothing here can check it.');
    if (promisesNothing(contracts) && options.guarded(text)) {
      settle('nothing', now, 'No promises to prove', contracts.hidden
        ? 'Only macros write contracts in this program, and the page can’t say what those promise. Write one on a function, and Prove checks it.'
        : 'This program has no contracts. Say what a function promises, and Prove checks that for every input:');
      if (!contracts.hidden) $('proof-body').replaceChildren(element('pre', ['fn half(n: u32) -> u32\n    ensures { result * 2 ≤ n }\n{\n    n / 2\n}']));
      return;
    }
    const memory = (navigator as { deviceMemory?: number }).deviceMemory;
    if (memory !== undefined && memory < ENOUGH_MEMORY && !anyway) {
      settle('failed', null, 'This device may be too small', `A proof needs about 2 GB of free memory, and this device has about ${memory} GB in all. The page could close in the middle. Your code is saved either way.`);
      const go = element('button', 'Try anyway', 'ghost');
      go.onclick = () => { anyway = true; void prove(); };
      $('proof-body').replaceChildren(go);
      return;
    }

    const current = (running = new AbortController());
    let late = false;
    let limit = 0;
    show('load', 'Getting the prover ready');
    document.body.style.setProperty('--loaded', '0');
    store.write(UNFINISHED, '1');
    let result: ProofResult | null = null;
    let problem = '';
    try {
      const lacks = await missing();
      if (lacks.length) problem = `It lacks ${lacks.join(', ')}. Use Chrome or Edge, version 137 or later, on a computer.`;
      else {
        const prover = await getProver();
        result = await prover.prove({ [MAIN]: text, ...now.files }, {
          signal: current.signal,
          onDownload(done, total) {
            document.body.style.setProperty('--loaded', String(done / total));
            if (running === current) tell(done < total ? `${megabytes(done)} of ${megabytes(total)} MB. This is only needed the first time.` : 'Almost there.');
          },
          onStage(stage) {
            if (running !== current || stage === 'load') return;
            if (stage === 'typing') return void show('work', 'Checking the compiled code', $('proof-detail').textContent!);
            limit = window.setTimeout(() => { late = true; current.abort(); }, TIME_LIMIT);
            const began = performance.now();
            const tick = () => tell(`${Math.floor((performance.now() - began) / 1000)} s. Most programs take 10 to 60 seconds. You can keep working.`);
            show('work', 'Proving');
            tick();
            clock = window.setInterval(tick, 1000);
          },
        });
      }
    } catch (error) {
      console.error(error);
      problem = 'The prover didn’t load. Check your connection, then try again.';
    }
    clearTimeout(limit);
    clearInterval(clock);
    store.drop(UNFINISHED);
    // If another program was opened meanwhile, this isn't about it.
    if (running !== current) return;
    running = null;
    const hadFocus = document.activeElement === $('cancel-proof');

    if (!result) settle('failed', null, problem.startsWith('It lacks') ? 'This browser can’t prove programs' : 'The prover didn’t start', problem);
    else if (result.outcome === 'stopped') {
      if (late) settle('failed', now, 'Stopped after 8 minutes', 'This says nothing about your program. Smaller functions are faster to prove.');
      else settle('stopped', null, 'Canceled', 'Nothing was proved.');
    } else if (result.outcome === 'broke') {
      console.error(result.message);
      const why = {
        disk: ['There isn’t enough disk space', 'The prover needs 1.3 GB of free space. Make room, then try again.'],
        memory: ['The prover ran out of memory', 'Close other tabs and apps, then try again. This says nothing about your program.'],
        network: ['The prover didn’t load', 'Check your connection, then try again. It goes on where it stopped.'],
        '': ['The prover stopped working', 'This says nothing about your program. Close other tabs, then try again.'],
      }[result.kind];
      settle('failed', null, why[0], why[1]);
      $('proof-words').hidden = false;
      $('proof-text').textContent = result.message;
    } else if (result.outcome === 'refused') refused(now, result, contracts);
    else if (promisesNothing(contracts)) settle('nothing', now, 'No promises to prove', 'The prover found no step that could go wrong, such as an overflow. The program has no contracts, so it promises nothing about its answers.');
    else {
      settle('proved', now, 'Contracts proved', 'Each of these holds for every input, not only for the ones you tried.');
      list(contracts, result.times);
    }
    changed();
    if (hadFocus) $('prove').focus();
  }

  function cancel() {
    running?.abort();
  }

  $('prove').onclick = prove;
  $('cancel-proof').onclick = cancel;
  $('remove-prover').onclick = async () => {
    const said = $('removed');
    try {
      if (running) throw new Error('a proof runs');
      await removeProver();
      said.textContent = 'Removed. The next proof downloads it again.';
    } catch { said.textContent = 'It’s in use. Cancel the proof, or close RattleForge’s other tabs.'; }
  };
  addEventListener('pagehide', () => { if (running) store.drop(UNFINISHED); });

  return {
    prove,
    changed,
    /** Another program was opened. */
    reset() {
      running?.abort();
      running = null;
      clearInterval(clock);
      clear();
      idle();
    },
    /** Says so if the last proof took the whole page with it. */
    checkLastTime() {
      if (store.read(UNFINISHED) === null) return;
      store.drop(UNFINISHED);
      settle('failed', null, 'The page closed during a proof', 'The PC may have run out of memory. Close other tabs and apps, then try again. Your code is still here.');
      options.reveal();
    },
  };
}

export const nameOf = (file: string) => ({ [MAIN]: 'Program', 'specs/Lib.antt': 'Specs', 'proofs/Invariants.antt': 'Invariants', 'proofs/Lib.antt': 'Proofs' })[file] ?? file;
