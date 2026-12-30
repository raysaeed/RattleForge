// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import { version } from '../package.json';
import { promisesNothing, readContracts } from './contracts.ts';
import { MAIN, SYMBOLS, createEditor, withCode } from './editor.ts';
import { loadEngine, missingFeature, type Engine, type Mistake, type Result } from './engine.ts';
import { fixHalfway } from './examples.ts';
import { createLessons } from './lesson-panel.ts';
import { missing } from './prover.ts';
import { createOffline } from './offline.ts';
import { ENOUGH_MEMORY, createProof, nameOf } from './proof.ts';
import { createFiles } from './file.ts';
import { createShare } from './share.ts';
import { createPicture } from './picture.ts';
import { createProgress } from './progress.ts';
import { reportAddress } from './report.ts';
import { placeOf, readSigns, type Hint } from './signs.ts';
import * as store from './store.ts';
import { byTouch } from './touch.ts';
import { createWelcome } from './welcome.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const proveKeys = `${mac ? 'Option' : 'Alt'}+Enter`;

/** A program that runs longer is stopped. The Stop button works long before that. */
const TIME_LIMIT = 60_000;
/** So is one that prints more, or the page itself would become slow. */
const OUTPUT_LIMIT = 1 << 20;

type State = 'loading' | 'ready' | 'compile' | 'run' | 'errors' | 'finished' | 'crashed' | 'stopped' | 'failed' | 'unavailable';
type Tab = 'output' | 'proof' | 'mistakes' | 'input';

let program = store.lastOpen();
/** The open program came in a link. It isn't saved here before the reader changes it or asks for that. */
let visiting = false;
let engine: Engine | null = null;
let running: AbortController | null = null;
let clock = 0;
/** The last run, which may still be stopping after another program was opened. */
let settled: Promise<unknown> = Promise.resolve();

// Results

function show(state: State, status: string, detail = '') {
  if (state === 'unavailable') welcome.hide(); // (this comes first)
  document.body.dataset.state = state;
  if ($('status').textContent !== status) $('status').textContent = status;
  $('detail').textContent = detail;
  const busy = state === 'compile' || state === 'run';
  $('stop').hidden = !busy;
  $('run').hidden = busy;
  $<HTMLButtonElement>('run').disabled = !engine || busy;
}

/** What the keys for Prove do: just what the button does, and nothing while it's away because a proof runs. */
function pressProve() {
  if (!$('prove').hidden) $('prove').click();
}

function ready() {
  const keys = `Or press ${mac ? '⌘' : 'Ctrl'}+Enter while you type.`;
  show('ready', 'Press Run to see it go', byTouch() ? '' : keys);
}

const tabs: Tab[] = ['output', 'proof', 'mistakes', 'input'];

function openTab(tab: Tab) {
  for (const one of tabs) {
    $(`tab-${one}`).setAttribute('aria-selected', String(one === tab));
    $(`tab-${one}`).tabIndex = one === tab ? 0 : -1;
    $(`pane-${one}`).hidden = one !== tab;
  }
}

/** On a narrow screen, one card shows at a time. */
function view(which: 'code' | 'results') {
  document.body.dataset.view = which;
  $('show-code').setAttribute('aria-pressed', String(which === 'code'));
  $('show-results').setAttribute('aria-pressed', String(which === 'results'));
}

function clearResults() {
  $('unguarded').hidden = true;
  $('output').hidden = true;
  $('output').replaceChildren();
  $('copy').hidden = true;
}

/** Adds output as it comes, at most once a frame however fast the program prints. */
function printer() {
  const output = $('output');
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  let waiting: { stream: 'stdout' | 'stderr'; text: string }[] = [];
  let frame = 0;
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!waiting.length) return;
    const atEnd = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    output.hidden = false;
    for (const { stream, text } of waiting) {
      let last = output.lastElementChild as HTMLElement | null;
      if (last?.dataset.stream !== stream) {
        last = document.createElement('span');
        last.dataset.stream = stream;
        output.append(last);
      }
      last.append(text);
    }
    waiting = [];
    if (atEnd) output.scrollTop = output.scrollHeight;
  };
  return {
    add(stream: 'stdout' | 'stderr', bytes: Uint8Array) {
      // A copy, as a decoder refuses a view of memory that is shared between threads.
      const text = decoders[stream].decode(bytes.slice(), { stream: true });
      const last = waiting.at(-1);
      if (last?.stream === stream) last.text += text;
      else if (text) waiting.push({ stream, text });
      frame ||= requestAnimationFrame(flush);
    },
    flush,
  };
}

function seconds(ms: number | undefined): string {
  if (ms === undefined) return '';
  return ms < 995 ? `${Math.max(1, Math.round(ms))}\u00a0ms` : `${(ms / 1000).toFixed(1)}\u00a0s`;
}

/** What the badge above the code says, from all of its words to none but its dot. */
let badge = ['', '', ''];

/**
 * Makes room above the code. The names of the files come first, so the badge gives way, and then the word on the button
 * for a new one. What still doesn't fit can be scrolled, and fades out where it goes on.
 */
function fitHead() {
  const files = $('files');
  const check = $('check');
  const fits = () => files.scrollWidth <= files.clientWidth;
  $('add-file').classList.toggle('short', files.childElementCount > 1);
  for (const words of badge) {
    check.textContent = words;
    if (fits()) break;
  }
  if (!fits() && badge[1]) {
    // The files have to be scrolled anyway, so the number of mistakes stays if the first file still has its room.
    if (check.dataset.check === 'bad') check.textContent = badge[1];
    if (files.firstElementChild!.clientWidth > files.clientWidth) check.textContent = '';
  }
  if (!fits()) $('add-file').classList.add('short');
  fadeFiles();
}

function fadeFiles() {
  const { style, scrollLeft, scrollWidth, clientWidth } = $('files');
  style.setProperty('--before', `${Math.min(24, scrollLeft)}px`);
  style.setProperty('--after', `${Math.min(24, Math.max(0, scrollWidth - clientWidth - scrollLeft))}px`);
}

/** What the compiler said. Null means that it hasn't looked yet. */
let mistakes: Mistake[] | null = null;
/** Promises with signs that the prover doesn't take. It would say so itself, but only after a proof. */
let hints: Hint[] = [];

function setMistakes(now: Mistake[] | null) {
  mistakes = now;
  editor.showMistakes(mistakes ?? []);
  sayFindings();
}

function setHints(now: Hint[]) {
  hints = now;
  const text = editor.text();
  editor.showHints(hints.map((hint) => ({ message: hint.message, ...placeOf(text, hint), fix: hint.edits ? () => fixSigns(hint) : undefined })));
  sayFindings();
}

/** Writes a promise with the signs that it takes, or all of them. It looks again, as the text may have changed since the hint. */
function fixSigns(one?: Hint) {
  const like = (all: Hint[]) => all.filter(({ message }) => message === one?.message);
  const now = readSigns(editor.text(), program.files);
  const some = one ? like(now).slice(like(hints).indexOf(one)).slice(0, 1) : now;
  const edits = some.flatMap((hint) => hint.edits ?? []);
  if (!edits.length) return;
  view('code');
  editor.edit(edits);
  listFiles();
  setHints(readSigns(editor.text(), program.files));
}

/** Shows what was found, in the badge and in the list. */
function sayFindings() {
  const count = mistakes?.length ?? 0;
  const words = count === 1 ? '1 mistake' : `${count} mistakes`;
  const some = hints.length === 1 ? '1 hint' : `${hints.length} hints`;
  const check = $('check');
  check.dataset.check = count ? 'bad' : hints.length ? 'hint' : mistakes === null ? 'none' : 'good';
  badge = count ? [words, String(count), ''] : hints.length ? [`${some} for Prove`, some, ''] : mistakes === null ? ['', '', ''] : ['Code compiles', 'Compiles', ''];
  check.setAttribute('aria-label', badge[0]);
  fitHead();
  $('mistake-count').hidden = !count && !hints.length;
  $('mistake-count').textContent = String(count + hints.length);
  $('no-mistakes').hidden = count > 0;
  $('no-mistakes').textContent = hints.length ? `${mistakes === null ? '' : 'The code compiles. '}Before you press Prove, write ${hints.length === 1 ? 'this promise' : 'these promises'} another way:`
    : mistakes === null ? 'Nothing checked yet.' : 'The code compiles. Only Prove checks its promises.';
  $('mistakes').replaceChildren(
    ...(mistakes ?? []).map((mistake) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const where = document.createElement('span');
      where.textContent = `Line ${mistake.line}`;
      const message = document.createElement('strong');
      message.append(...withCode(mistake.message));
      button.append(where, message);
      for (const note of mistake.notes) {
        const line = document.createElement('small');
        // A note about another place already names it in words, as `file:line:column`.
        line.append(...withCode(note.message.replace(/ at src\/main\.rt:(\d+):\d+$/, ' on line $1')));
        button.append(line);
      }
      button.onclick = () => {
        view('code');
        editor.goTo(mistake);
        listFiles();
      };
      item.append(button);
      return item;
    }),
    ...hints.map((hint) => {
      const item = document.createElement('li');
      item.className = 'hint';
      const button = document.createElement('button');
      const where = document.createElement('span');
      const place = placeOf(editor.text(), hint);
      where.textContent = `Line ${place.line}`;
      const message = document.createElement('strong');
      message.append(...withCode(hint.message));
      button.append(where, message);
      for (const reason of hint.why) {
        const line = document.createElement('small');
        line.append(...withCode(reason));
        button.append(line);
      }
      button.onclick = () => {
        view('code');
        editor.goTo(place);
        listFiles();
      };
      item.append(button);
      if (hint.edits) {
        const fix = document.createElement('button');
        fix.className = 'ghost';
        fix.textContent = 'Fix it for me';
        fix.setAttribute('aria-label', `Fix the promise in line ${place.line} for me`);
        fix.onclick = () => fixSigns(hint);
        item.append(fix);
      }
      return item;
    }),
  );
}

function finish(result: Result) {
  const { compile, run } = result.times;
  const times = [compile !== undefined && `compiled in ${seconds(compile)}`, run !== undefined && `ran for ${seconds(run)}`]
    .filter(Boolean).join(', ');
  const timing = times && times[0].toUpperCase() + times.slice(1) + '.';
  const silent = !result.stdout.length && !result.stderr.length;
  $('copy').hidden = silent;
  if (result.outcome === 'errors') setMistakes(result.mistakes);
  else if (result.stage === 'run') setMistakes([]);
  switch (result.outcome) {
    case 'errors': {
      const count = result.mistakes.length;
      show('errors', count === 1 ? 'Found 1 mistake' : count ? `Found ${count} mistakes` : 'Found a mistake', 'The program didn’t run.');
      if (count) openTab('mistakes');
      else {
        // The compiler said something that has no line of its own.
        $('output').textContent = result.errors;
        $('output').hidden = false;
      }
      return;
    }
    case 'finished':
      show('finished', result.status ? `Finished with exit code ${result.status}` : 'Finished', [silent && 'It printed nothing.', timing].filter(Boolean).join(' '));
      return;
    case 'crashed':
      show('crashed', 'Crashed', result.message);
      return;
    case 'stopped':
      if (result.stdout.length + result.stderr.length >= OUTPUT_LIMIT) show('stopped', 'Stopped', 'It printed more than 1 MB.');
      // Where the reader pressed Stop, there is nothing to explain.
      else show('stopped', 'Stopped', result.message === 'Stopped.' ? '' : result.message);
      return;
    case 'failed':
      show('failed', 'RattleForge can’t run this', result.message);
  }
}

// Mistakes while typing

let checking: AbortController | null = null;
let checkSoon = 0;
let hintSoon = 0;
let live = store.read('rattleforge.live') !== 'off';

function stopCheck() {
  clearTimeout(checkSoon);
  checking?.abort();
  checking = null;
  delete $('check').dataset.busy;
}

function checkLater(wait: number) {
  stopCheck();
  clearTimeout(hintSoon);
  if (live) hintSoon = window.setTimeout(() => setHints(readSigns(editor.text(), program.files)), wait);
  if (live && engine && !running) checkSoon = window.setTimeout(check, wait);
}

/** Compiles the program and stops before it would run. */
async function check() {
  if (!engine || running) return;
  const current = (checking = new AbortController());
  $('check').dataset.busy = '';
  await settled;
  if (checking !== current) return;
  const pending = engine.run(editor.text(), {
    signal: current.signal,
    onStage: (stage) => { if (stage === 'run') current.abort(); },
  });
  settled = pending.catch(() => {});
  const result = await pending.catch(() => null);
  if (checking !== current) return;
  checking = null;
  delete $('check').dataset.busy;
  if (result?.outcome === 'errors') setMistakes(result.mistakes);
  else setMistakes(result?.stage === 'run' ? [] : null);
}

/**
 * After a run that went well, Prove is the next thing to press, so it gets a ring, and Run steps back. Not where the page knows
 * the answer already, where nothing is promised, or where this device can't prove.
 */
async function pointToProve() {
  const { text } = program;
  const { own, stale, about } = proof.report();
  const { deviceMemory = ENOUGH_MEMORY } = navigator as { deviceMemory?: number };
  if (promisesNothing(readContracts(text)) || (about && !stale) || own.state === 'load' || own.state === 'work' || deviceMemory < ENOUGH_MEMORY) return;
  if ((await missing().catch(() => ['a connection'])).length || program.text !== text || running) return;
  document.body.dataset.next = 'prove';
}

async function run() {
  if (!engine || running) return;
  welcome.close();
  stopCheck();
  const current = (running = new AbortController());
  clearResults();
  show('compile', 'Compiling');
  openTab('output');
  view('results');
  const print = printer();
  const source = editor.text();
  const { guarded } = engine;
  let result: Result | null = null;
  let broken: unknown;
  try {
    await settled;
    const pending = engine.run(source, {
      stdin: program.stdin,
      timeLimit: TIME_LIMIT,
      outputLimit: OUTPUT_LIMIT,
      signal: current.signal,
      onStage(stage) {
        if (stage !== 'run' || running !== current) return;
        const began = performance.now();
        show('run', 'Running');
        $('unguarded').hidden = guarded(source);
        clock = window.setInterval(() => {
          $('detail').textContent = `${Math.floor((performance.now() - began) / 1000)} s`;
        }, 1000);
      },
      onOutput(stream, bytes) {
        if (running === current) print.add(stream, bytes);
      },
    });
    settled = pending.catch(() => {});
    result = await pending;
  } catch (error) {
    broken = error;
  }
  // If another program was opened meanwhile, these results aren't its own.
  if (running !== current) return;
  running = null;
  clearInterval(clock);
  print.flush();
  const hadFocus = document.activeElement === $('stop');
  if (result) {
    finish(result);
    if (result.outcome === 'finished') void pointToProve();
  } else {
    console.error(broken);
    show('failed', 'Something went wrong in RattleForge', broken instanceof Error ? broken.message : String(broken));
  }
  if (hadFocus) $('run').focus();
  lessons.update();
}

function stop() {
  running?.abort();
}

// The compiler

// On a phone the code is what shows first, so the line under it has a bar too.
const compiler = [createProgress($('compiler-progress')), createProgress($('compiler-progress-too'))];
function waitForCompiler(done: number, total: number) {
  $('compiler-wait').hidden = false;
  for (const bar of compiler) if (done < total) bar.show(done, total); else bar.work();
}
function compilerCame() {
  $('compiler-wait').hidden = true;
  for (const bar of compiler) bar.hide();
}

async function start() {
  $('retry').hidden = true;
  const missing = missingFeature();
  if (missing) {
    show('unavailable', 'Programs can’t run here', `${missing} You can still read and edit code. Use a current Chrome, Edge, Firefox or Safari, and open the page the way its instructions say.`);
    return;
  }
  document.body.style.setProperty('--loaded', '0');
  show('loading', 'Getting the compiler ready');
  waitForCompiler(0, 0);
  let over = false;
  try {
    engine = await loadEngine((done, total) => {
      if (over) return; // (one file failed, and the others still come in)
      document.body.style.setProperty('--loaded', String(total ? done / total : 0));
      waitForCompiler(done, total);
      $('detail').textContent = total && done >= total ? 'Almost there.' : '';
    }, (lost) => {
      if (over) return;
      if (lost) for (const bar of compiler) bar.pause();
      const status = lost ? 'Connection lost. Trying again…' : 'Getting the compiler ready';
      if ($('status').textContent !== status) $('status').textContent = status;
    });
    compilerCame();
    ready();
    checkLater(0);
  } catch (error) {
    over = true;
    compilerCame();
    console.error(error);
    if (error instanceof WebAssembly.CompileError) {
      show('unavailable', 'This browser is too old to run programs', 'Update it, or use a current Chrome, Edge, Firefox or Safari. You can still read and edit code here.');
      return;
    }
    show('unavailable', 'The compiler didn’t load', 'Check your connection, then press Retry. Your code is still here.');
    $('retry').hidden = false;
  }
}

// Programs

let saving = 0;

function saveNow() {
  clearTimeout(saving);
  if (saving) store.save(program);
  saving = 0;
  sayWhereSaved();
}

function saveSoon() {
  keep();
  clearTimeout(saving);
  saving = window.setTimeout(saveNow, 300);
}

/** Makes a program that came in a link one of the reader's own. */
function keep() {
  if (!visiting) return;
  visiting = false;
  program.name = store.freeName(program.name);
  store.save(program);
  store.setLastOpen(program.id);
  share.forget();
  sayName();
  sayWhereSaved();
}

function sayWhereSaved() {
  $('keep').hidden = !visiting;
  $('saved').textContent = visiting ? 'Not saved here yet' : store.canSave ? 'Saved on this device' : 'This browser won’t save your code. Copy it before you leave.';
}

function open(next: store.Program, fromLink = false) {
  saveNow();
  running?.abort();
  clearInterval(clock);
  running = null;
  program = next;
  visiting = fromLink;
  if (!visiting) {
    store.setLastOpen(program.id);
    share.forget();
  }
  delete document.body.dataset.next;
  editor.open(program.text, program.files);
  listFiles();
  proof.reset();
  $<HTMLTextAreaElement>('stdin').value = program.stdin;
  sayInputSize();
  sayName();
  clearResults();
  setMistakes(null);
  setHints([]);
  openTab('output');
  view('code');
  sayWhereSaved();
  if (engine) ready();
  checkLater(0);
  lessons.opened(program.id, program.text);
  welcome.opened(program.id, visiting);
}

/** What index.html calls the page. Search engines run it too, so what opens first for everyone keeps this title. */
const TITLE = document.title;

/** The last word gets the color, as in the headings of raysaeed.com. The name of the reader's own program is a button. */
function sayName() {
  renaming = null;
  const { name } = program;
  const cut = name.lastIndexOf(' ') + 1;
  const last = document.createElement('em');
  last.textContent = name.slice(cut);
  const isOwn = !visiting && !store.isExample(program.id);
  if (isOwn) {
    const button = document.createElement('button');
    button.id = 'name';
    button.title = 'Rename';
    button.setAttribute('aria-label', `${name}. Rename`);
    const words = document.createElement('span');
    words.append(name.slice(0, cut), last);
    button.append(words);
    button.insertAdjacentHTML('beforeend', '<svg class="i" aria-hidden="true"><use href="#i-pen"/></svg>');
    button.onclick = rename;
    $('title').replaceChildren(button);
  } else $('title').replaceChildren(name.slice(0, cut), last);
  $('about').textContent = store.exampleIds().find((one) => one.id === program.id)?.about ?? lessons.about(program.id) ?? (visiting ? 'Shared with you' : '');
  document.title = !visiting && program.id === store.exampleIds()[0].id ? TITLE : `${name} · RattleForge`;
}

/** The field that the name is changed in, while it is. */
let renaming: HTMLInputElement | null = null;

/** Changes the name where it stands. Enter or a click elsewhere keeps it, and Escape doesn't. */
function rename() {
  const field = document.createElement('input');
  Object.assign(field, { id: 'new-name', value: program.name, maxLength: 60, autocomplete: 'off', spellcheck: false, enterKeyHint: 'done' });
  field.setAttribute('aria-label', 'Name of this program');
  const done = (keepIt: boolean, byKey: boolean) => {
    if (renaming !== field) return;
    const name = field.value.replace(/\s+/g, ' ').trim();
    // Without a name it can't be found again, so the field stays until there is one, or gives up as the reader leaves it.
    if (keepIt && !name && byKey) {
      field.setAttribute('aria-invalid', 'true');
      field.placeholder = 'Type a name';
      return;
    }
    if (keepIt && name && name !== program.name) {
      program.name = store.freeName(name, program.id);
      store.save(program);
    }
    sayName();
    if (byKey) $('name').focus();
  };
  field.onkeydown = (event) => {
    if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    done(event.key === 'Enter', true);
  };
  field.oninput = () => field.removeAttribute('aria-invalid');
  field.onblur = () => done(true, false);
  $('title').replaceChildren(field);
  renaming = field;
  field.focus();
  field.select();
}

/** Opens something in place of a shared program that was never kept. It can be had back, as its address goes too. */
function leaveFor(next: store.Program) {
  const left = visiting ? { ...program } : null;
  open(next);
  if (left) toast(`${left.name} wasn’t saved here.`, () => open(left, true));
}

function sayInputSize() {
  const lines = program.stdin ? program.stdin.replace(/\n$/, '').split('\n').length : 0;
  $('input-size').hidden = lines === 0;
  $('input-size').textContent = String(lines);
  $('tab-input').setAttribute('aria-label', lines === 0 ? 'Input' : lines === 1 ? 'Input, 1 line' : `Input, ${lines} lines`);
}

function programButton(id: string, name: string, about: string, onChoose?: () => void) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  const title = document.createElement('strong');
  title.textContent = name;
  button.append(title);
  if (about) {
    const small = document.createElement('small');
    small.textContent = about;
    button.append(small);
  }
  if (id === program.id) button.setAttribute('aria-current', 'true');
  button.onclick = () => {
    $('programs').hidePopover();
    if (onChoose) return onChoose();
    const chosen = store.load(id);
    if (chosen && id !== program.id) open(chosen);
    editor.view.focus();
  };
  item.append(button);
  return item;
}

/** One of the reader's own programs, with a bin at the end of its row. That one asks first, in the same row. */
function ownRow(one: store.Program) {
  const item = programButton(one.id, one.name, '');
  const bin = document.createElement('button');
  bin.className = 'bin';
  bin.dataset.id = one.id;
  bin.title = 'Delete';
  bin.setAttribute('aria-label', `Delete ${one.name}`);
  bin.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-bin"/></svg>';
  bin.onclick = () => askToDelete(one);
  item.classList.add('own');
  item.append(bin);
  return item;
}

const binOf = (id: string) => [...document.querySelectorAll<HTMLElement>('#own-programs .bin')].find((bin) => bin.dataset.id === id);
/** Does something to the menu that would scroll it. */
function keepPlace(change: () => void) {
  const { scrollTop } = $('programs');
  change();
  $('programs').scrollTop = scrollTop;
}

function askToDelete({ id, name }: store.Program) {
  // One question at a time.
  keepPlace(listPrograms);
  const row = binOf(id)!.parentElement!;
  const ask = document.createElement('div');
  ask.className = 'ask';
  ask.setAttribute('role', 'alertdialog');
  ask.setAttribute('aria-labelledby', 'ask-title');
  ask.setAttribute('aria-describedby', 'ask-about');
  const title = document.createElement('strong');
  title.id = 'ask-title';
  title.textContent = `Delete ${name}?`;
  const about = document.createElement('p');
  about.id = 'ask-about';
  about.textContent = 'This deletes it from this device for good.';
  const yes = document.createElement('button');
  yes.className = 'danger';
  yes.textContent = 'Delete';
  const no = document.createElement('button');
  no.className = 'ghost';
  no.textContent = 'Cancel';
  no.onclick = () => {
    keepPlace(listPrograms);
    binOf(id)?.focus({ preventScroll: true });
  };
  yes.onclick = () => {
    // (what is open is saved as something else opens, so it goes after that)
    if (id === program.id) open(store.own().find((one) => one.id !== id) ?? store.load(store.exampleIds()[0].id)!);
    store.forget(id);
    // The menu stays as it is, for whoever wants to delete another one: the next one's bin has the focus now, or else the last one's.
    const at = [...$('own-programs').children].indexOf(row);
    keepPlace(listPrograms);
    $('deleted').textContent = `${name} is deleted.`;
    const bins = document.querySelectorAll<HTMLElement>('#own-programs .bin');
    (bins[Math.min(at, bins.length - 1)] ?? $('programs')).focus({ preventScroll: true });
  };
  ask.onkeydown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    no.click();
  };
  const buttons = document.createElement('div');
  // Cancel comes where the bin was, so that a second press on it deletes nothing.
  buttons.append(yes, no);
  ask.append(title, about, buttons);
  row.replaceChildren(ask);
  row.className = 'asking';
  no.focus();
  row.scrollIntoView({ block: 'nearest' });
}

function listPrograms() {
  $('deleted').textContent = '';
  saveNow();
  const wanted = $<HTMLInputElement>('search').value.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(wanted);
  const mine = store.own().filter((one) => matches(one.name));
  const examples = store.exampleIds().filter((one) => matches(`${one.name} ${one.about} ${one.contracts ? 'contracts promises prove' : ''}`));
  $('own-programs').replaceChildren(...mine.map(ownRow));
  $('own-section').hidden = !mine.length;
  // Those that Prove has something to check in come first.
  for (const [id, some] of Object.entries({ 'to-prove': examples.filter((one) => one.contracts), examples: examples.filter((one) => !one.contracts) })) {
    $(id).replaceChildren(...some.map(({ id, name, about }) => programButton(id, name, store.isEdited(id) ? 'You changed this one' : about)));
    $(`${id}-section`).hidden = !some.length;
  }
  const row = lessons.row();
  const showLessons = matches(`${row.name} ${row.about} learn tutorial`);
  $('lessons-row').replaceChildren(...(showLessons ? [programButton('', row.name, row.about, row.open)] : []));
  $('nothing-found').hidden = mine.length + examples.length > 0 || showLessons;
  const isExample = store.isExample(program.id);
  $('reset-example').hidden = !store.isEdited(program.id);
  $('this-program').hidden = wanted !== '' || visiting || !isExample || !store.isEdited(program.id);
}

let undo = () => {};
let toastTimer = 0;

function toast(text: string, onUndo: () => void) {
  undo = onUndo;
  $('toast').firstElementChild!.textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($('toast').hidden = true), 10_000);
}

// The page

/** What each change to the program or its files brings with it. */
function edited() {
  delete document.body.dataset.next;
  saveSoon();
  proof.changed();
  lessons.update();
}

const editor = createEditor({
  parent: $('code'),
  onChange(file, text) {
    if (file === MAIN) {
      program.text = text;
      checkLater(600);
    } else if (text.trim()) program.files[file] = text;
    else delete program.files[file];
    edited();
  },
  onCursor(line, column) {
    $('cursor').textContent = `Line ${line}, column ${column}`;
  },
  onRun: run,
  onStop: stop,
  onProve: pressProve,
});

// Specs and proofs

const FILE_KINDS: Record<string, { about: string; start: string }> = {
  'proofs/Invariants.antt': {
    about: 'What holds each time a loop starts a turn. Most loops need one.',
    start: 'from RattleGenerated.Prelude use ThisTarget\nmod invariants ⦃this_target : ThisTarget⦄ where\n\n-- Press Prove. If a loop needs an invariant, the Proof tab offers a start for it.\n',
  },
  'proofs/Lib.antt': {
    about: 'Your own proofs of what the prover can’t show by itself.',
    start: 'from RattleGenerated.Prelude use ThisTarget\nmod proofs ⦃this_target : ThisTarget⦄ where\n\n-- Tried on each step that you don\'t prove yourself.\npub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n',
  },
  'specs/Lib.antt': {
    about: 'Words for your contracts. A contract calls them specs.NAME.',
    start: 'from Prim.Native.Nat use ℕ, ◌*◌\n\n-- In a contract: ensures { result ≡ specs.double n }\nabbrev pub double : ℕ → ℕ\ndouble n = 2 * n\n',
  },
};

function showFile(file: string) {
  editor.show(file);
  // A file that was emptied is gone once another one is on screen.
  listFiles();
}

/** The file that the open question is about. */
let leaving = '';

/** Asks first where the reader would lose something: any text but the one that the file starts with. */
function askToRemove(file: string) {
  const text = program.files[file]?.trim();
  if (!text || text === FILE_KINDS[file].start.trim()) return removeFile(file);
  leaving = file;
  $('remove-title').textContent = `Remove ${nameOf(file)}?`;
  $('remove-file').showPopover();
}

function removeFile(file: string) {
  const { id } = program;
  const text = program.files[file];
  editor.remove(file);
  delete program.files[file];
  edited();
  listFiles();
  ($('add-file').hidden ? document.querySelector<HTMLButtonElement>('#files .tab')! : $('add-file')).focus();
  if (text) toast(`${nameOf(file)} is removed.`, () => { if (program.id === id && !program.files[file]) writeFile(file, text); });
}

function listFiles() {
  const shown = editor.shown();
  const files = Object.keys(FILE_KINDS).filter((file) => file === shown || program.files[file]);
  $('files').replaceChildren(...[MAIN, ...files].map((file) => {
    const button = document.createElement('button');
    button.className = 'tab';
    button.textContent = nameOf(file);
    button.setAttribute('aria-pressed', String(file === shown));
    button.onclick = () => {
      showFile(file);
      editor.view.focus();
    };
    if (file === MAIN) return button;
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.setAttribute('aria-label', `Remove ${nameOf(file)}`);
    remove.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-close"/></svg>';
    remove.onclick = () => askToRemove(file);
    const both = document.createElement('span');
    both.className = 'file';
    both.append(button, remove);
    return both;
  }));
  const left = Object.entries(FILE_KINDS).filter(([file]) => !files.includes(file));
  $('add-file').hidden = !left.length;
  fitHead();
  ($('files').querySelector('.file:has([aria-pressed=true])') ?? $('files').firstElementChild)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('file-kinds').replaceChildren(...left.map(([file, { about, start }]) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('strong');
    name.textContent = nameOf(file);
    const small = document.createElement('small');
    small.textContent = about;
    button.append(name, small);
    button.onclick = () => {
      $('new-file').hidePopover();
      writeFile(file, start);
    };
    item.append(button);
    return item;
  }));
}

function writeFile(file: string, text: string) {
  view('code');
  editor.write(file, text);
  listFiles();
  editor.view.focus();
}

const picture = createPicture(() => proof.report());
const proof = createProof({
  onReport(report) {
    picture(report);
    lessons.update();
    if (report.own.state === 'idle') return;
    welcome.close();
    delete document.body.dataset.next;
  },
  current: () => ({ text: program.text, files: program.files }),
  guarded: (source) => engine?.guarded(source) ?? false,
  reveal() {
    openTab('proof');
    view('results');
  },
  goTo(reason) {
    view('code');
    editor.goTo({ line: reason.line ?? 1, column: reason.column ?? 1, length: reason.length ?? 0 }, reason.file);
    listFiles();
  },
  mark: (reasons) => editor.showUnproved(reasons.map((reason) => ({ file: reason.file, message: reason.title, line: reason.line!, column: reason.column ?? 1, length: reason.length ?? 0 }))),
  writeFile,
  signs() {
    // (shown in the code too, also where nothing is said while typing)
    setHints(readSigns(editor.text(), program.files));
    return hints.map(({ message, why, ...hint }) => ({ message, why, fixes: !!hint.edits, ...placeOf(editor.text(), hint), at: hint.from }));
  },
  fixSigns() {
    const before = editor.text();
    fixSigns();
    toast('Fixed. Press Prove to check it.', () => editor.change(before));
    if (!byTouch()) $('prove').focus();
  },
  fix() {
    const { id } = program;
    const fixed = id === store.exampleIds()[0].id ? fixHalfway(editor.text()) : null;
    if (!fixed) return null;
    const write = (text: string | null) => {
      if (!text || program.id !== id) return;
      view('code');
      editor.change(text);
      listFiles();
    };
    return () => {
      // (what else the reader changed since then stays)
      write(fixHalfway(editor.text()));
      toast('Fixed. Press Prove to check it.', () => write(fixHalfway(editor.text(), true)));
      if (!byTouch()) $('prove').focus();
    };
  },
});

const lessons = createLessons({
  open: (id) => open(store.load(id)!),
  text: () => program.text,
  write(text) {
    view('code');
    editor.change(text);
    listFiles();
  },
  report: () => proof.report(),
});

// (before the first program is opened, which is what makes this a later visit)
const welcome = createWelcome({
  first: store.isFirstVisit(),
  async run() {
    const { id } = program;
    view('results');
    await started;
    if (program.id !== id) return;
    void run();
    // (a keyboard goes on from here, and Run gets it back at the end)
    if (!$('stop').hidden) $('stop').focus();
  },
  startLessons: lessons.start,
});

const share = createShare({
  current: () => program,
  open: (shared) => open({ ...shared, id: crypto.randomUUID() }, true),
  leave: () => { if (visiting) open(store.lastOpen()); },
});
createFiles({
  current: () => program,
  open(found) {
    saveNow();
    // Opened twice, or on the device that it was saved on, it's the same program still.
    const same = store.own().find((one) => one.name === found.name && one.text === found.text && one.stdin === found.stdin && store.sameFiles(one.files, found.files));
    const next = same ?? { ...found, id: crypto.randomUUID(), name: store.freeName(found.name) };
    if (!same) store.save(next);
    if (next.id !== program.id) leaveFor(next);
  },
  trouble: share.trouble,
});
$('keep').onclick = () => {
  keep();
  editor.view.focus();
};

for (const button of document.querySelectorAll<HTMLButtonElement>('#more [data-opens]')) button.onclick = () => {
  $('more').hidePopover();
  $(button.dataset.opens!).showPopover();
};
$('how-lessons').onclick = () => {
  $('how-page').hidePopover();
  lessons.start();
};

$('remove-go').onclick = () => {
  $('remove-file').hidePopover();
  removeFile(leaving);
};

$('files').addEventListener('scroll', fadeFiles, { passive: true });
// (also as the head comes back into sight, or the letters grow)
const headSize = new ResizeObserver(fitHead);
headSize.observe($('files').parentElement!);
headSize.observe($('check'));
void document.fonts.ready.then(fitHead);

$('run').onclick = run;
$('stop').onclick = stop;
$('retry').onclick = start;
$('run-key').textContent = mac ? '⌘ ↵' : 'Ctrl ↵';
$('prove-key').textContent = mac ? '⌥ ↵' : 'Alt ↵';
$('run').setAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
$('prove').setAttribute('aria-keyshortcuts', 'Alt+Enter');
for (const [what, keys] of Object.entries({ run: mac ? '⌘+Enter' : 'Ctrl+Enter', prove: proveKeys })) {
  document.querySelector(`[data-keys=${what}]`)!.textContent = keys;
}
document.addEventListener('keydown', (event) => {
  // The editor has its own bindings for Enter. These are for the rest of the page.
  if (event.defaultPrevented || event.isComposing) return;
  // (AltGr counts as Ctrl and Alt together on Windows)
  if (event.key === 'Enter' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) pressProve();
    return;
  }
  if (!(mac ? event.metaKey : event.ctrlKey)) return;
  if (event.key.toLowerCase() === 'k') {
    event.preventDefault();
    // The toggle event comes later, and by then the next letter may have been typed.
    if ($('programs').togglePopover()) $('search').focus();
    return;
  }
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (event.shiftKey) stop();
  else run();
});

$<HTMLTextAreaElement>('stdin').oninput = (event) => {
  program.stdin = (event.target as HTMLTextAreaElement).value;
  sayInputSize();
  saveSoon();
};

$('programs').addEventListener('beforetoggle', (event) => {
  if ((event as ToggleEvent).newState !== 'open') return;
  $<HTMLInputElement>('search').value = '';
  listPrograms();
});
$('programs').addEventListener('toggle', (event) => {
  // On a touch screen this would bring up the keyboard over the list.
  if ((event as ToggleEvent).newState === 'open' && !byTouch()) $('search').focus();
});
$('search').oninput = listPrograms;
$('search').onkeydown = (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  document.querySelector<HTMLButtonElement>('#own-programs button, #lessons-row button, #to-prove button, #examples button')?.click();
};
// What is open is saved first (open), and a new name is kept as the field for it loses the focus.
for (const id of ['new-program', 'new-button']) $(id).onclick = () => {
  $('programs').hidePopover();
  leaveFor(store.create());
  editor.view.focus();
};
$('reset-example').onclick = () => {
  const mine = { ...program };
  $('programs').hidePopover();
  open(store.original(program.id)!);
  store.forget(program.id);
  toast(`${mine.name} is back as it was.`, () => {
    store.save(mine);
    open(mine);
  });
};
$('toast').lastElementChild!.addEventListener('click', () => {
  $('toast').hidden = true;
  undo();
});

for (const tab of tabs) {
  $(`tab-${tab}`).onclick = () => openTab(tab);
  $(`tab-${tab}`).onkeydown = (event) => {
    const step = { ArrowLeft: tabs.length - 1, ArrowRight: 1 }[event.key];
    if (!step) return;
    const next = tabs[(tabs.indexOf(tab) + step) % tabs.length];
    openTab(next);
    $(`tab-${next}`).focus();
  };
}
$('check').onclick = () => {
  openTab('mistakes');
  view('results');
};
$('show-code').onclick = () => view('code');
$('show-results').onclick = () => view('results');
$('copy').onclick = async () => {
  await navigator.clipboard.writeText($('output').textContent ?? '');
  $('copy').textContent = 'Copied';
  setTimeout(() => ($('copy').textContent = 'Copy'), 1500);
};
$<HTMLInputElement>('live').checked = live;
$('live').onchange = () => {
  live = $<HTMLInputElement>('live').checked;
  store.write('rattleforge.live', live ? 'on' : 'off');
  if (live) return checkLater(0);
  stopCheck();
  clearTimeout(hintSoon);
  setHints([]);
};

for (const radio of document.querySelectorAll<HTMLInputElement>('[name=theme]')) {
  radio.checked = radio.value === (document.documentElement.dataset.theme ?? 'system');
  radio.onchange = () => {
    if (radio.value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = radio.value;
    store.write('rattleforge.look', radio.value);
  };
}

const mod = mac ? '⌘' : 'Ctrl';
$('keys').replaceChildren(
  ...Object.entries({
    'Run': `${mod}+Enter`,
    'Prove': proveKeys,
    'Stop': `${mod}+Shift+Enter`,
    'Write ≤ ≡ × → in a contract': Object.keys(SYMBOLS).filter((name) => ['le', 'eq', 'and', 'to'].includes(name)).map((name) => `\\${name}`).join(' '),
    'Open a program': `${mod}+K`,
    'Find': `${mod}+F`,
    'Comment a line out': `${mod}+/`,
    'Leave the editor': 'Esc, then Tab',
  }).flatMap(([what, keys]) => {
    const term = document.createElement('dt');
    term.textContent = what;
    const value = document.createElement('dd');
    value.textContent = keys;
    return [term, value];
  }),
);

// The divider

const divider = $('divider');
function setSplit(percent: number) {
  const value = Math.min(72, Math.max(30, Math.round(percent * 10) / 10));
  document.body.style.setProperty('--split', `${value}%`);
  divider.setAttribute('aria-valuenow', String(Math.round(value)));
  return value;
}
let split = setSplit(Number(store.read('rattleforge.split')) || 56);
divider.onpointerdown = (event) => {
  divider.setPointerCapture(event.pointerId);
  divider.onpointermove = (move) => {
    const box = divider.parentElement!.getBoundingClientRect();
    split = setSplit(((move.clientX - box.left) / box.width) * 100);
  };
};
divider.onpointerup = divider.onpointercancel = () => {
  divider.onpointermove = null;
  store.write('rattleforge.split', String(split));
};
divider.onkeydown = (event) => {
  const step = { ArrowLeft: -2, ArrowRight: 2 }[event.key];
  if (!step) return;
  event.preventDefault();
  split = setSplit(split + step);
  store.write('rattleforge.split', String(split));
};

addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => document.hidden && saveNow());

open(program);
proof.checkLastTime();
share.start();
const started = start();
createOffline({ ready: started, save: saveNow });

// Only the site that links its code has this one (scripts/launch.mjs).
const report = document.querySelector<HTMLAnchorElement>('#report-bug');
if (report) report.href = reportAddress(report.href, version, navigator.userAgent, navigator.maxTouchPoints, $('version').dataset.build);
