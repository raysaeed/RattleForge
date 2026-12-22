// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

import { createEditor, withCode } from './editor.ts';
import { isGuarded, loadEngine, missingFeature, type Engine, type Mistake, type Result } from './engine.ts';
import * as store from './store.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const mac = /Mac|iPhone|iPad/.test(navigator.platform);

/** A program that runs longer is stopped. The Stop button works long before that. */
const TIME_LIMIT = 60_000;
/** So is one that prints more, or the page itself would become slow. */
const OUTPUT_LIMIT = 1 << 20;

type State = 'loading' | 'ready' | 'compile' | 'run' | 'errors' | 'finished' | 'crashed' | 'stopped' | 'failed' | 'unavailable';

let program = store.lastOpen();
let engine: Engine | null = null;
let running: AbortController | null = null;
let clock = 0;
/** The last run, which may still be stopping after another program was opened. */
let settled: Promise<unknown> = Promise.resolve();

// Results

function show(state: State, status: string, detail = '') {
  document.body.dataset.state = state;
  if ($('status').textContent !== status) $('status').textContent = status;
  $('detail').textContent = detail;
  const busy = state === 'compile' || state === 'run';
  $('stop').hidden = !busy;
  $('run').hidden = busy;
  $<HTMLButtonElement>('run').disabled = !engine || busy;
}

function ready() {
  const keys = `Press Run, or ${mac ? '⌘' : 'Ctrl'}+Enter while you type.`;
  show('ready', 'Ready to run', matchMedia('(hover: none)').matches ? 'Press Run.' : keys);
}

function clearResults() {
  $('unguarded').hidden = true;
  $('mistakes').hidden = true;
  $('mistakes').replaceChildren();
  $('output').hidden = true;
  $('output').replaceChildren();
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

function listMistakes(mistakes: Mistake[], errors: string) {
  const list = $('mistakes');
  list.replaceChildren(
    ...mistakes.map((mistake) => {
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
      button.onclick = () => editor.goTo(mistake);
      item.append(button);
      return item;
    }),
  );
  list.hidden = !mistakes.length;
  if (!mistakes.length && errors) {
    // The compiler said something that has no line of its own.
    $('output').textContent = errors;
    $('output').hidden = false;
  }
}

function finish(result: Result) {
  const { compile, run } = result.times;
  const times = [compile !== undefined && `compiled in ${seconds(compile)}`, run !== undefined && `ran for ${seconds(run)}`]
    .filter(Boolean).join(', ');
  const timing = times && times[0].toUpperCase() + times.slice(1) + '.';
  const silent = !result.stdout.length && !result.stderr.length;
  switch (result.outcome) {
    case 'errors': {
      const count = result.mistakes.length;
      listMistakes(result.mistakes, result.errors);
      editor.showMistakes(result.mistakes);
      show('errors', count === 1 ? 'Found 1 mistake' : count ? `Found ${count} mistakes` : 'Found a mistake', 'The program didn’t run.');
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

async function run() {
  if (!engine || running) return;
  const current = (running = new AbortController());
  clearResults();
  editor.showMistakes([]);
  show('compile', 'Compiling');
  if (matchMedia('(max-width: 760px)').matches) $('results').scrollIntoView({ block: 'start' });
  const print = printer();
  const source = editor.text();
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
        $('unguarded').hidden = isGuarded(source);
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
    // The compiler's own answer, where it gives one, over this page's reading of the first lines.
    $('unguarded').hidden = result.stage !== 'run' || (result.guarded ?? isGuarded(source));
    finish(result);
  }
  else {
    console.error(broken);
    show('failed', 'Something went wrong in RattleForge', broken instanceof Error ? broken.message : String(broken));
  }
  if (hadFocus) $('run').focus();
}

function stop() {
  running?.abort();
}

// The compiler

async function start() {
  $('retry').hidden = true;
  const missing = missingFeature();
  if (missing) {
    show('unavailable', 'Programs can’t run here', `${missing} You can still read and edit code. Use a current Chrome or Edge, and open the page the way its instructions say.`);
    return;
  }
  document.body.style.setProperty('--loaded', '0');
  show('loading', 'Getting the compiler ready');
  const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);
  try {
    engine = await loadEngine((done, total) => {
      document.body.style.setProperty('--loaded', String(total ? done / total : 0));
      $('detail').textContent = done < total ? `${megabytes(done)} of ${megabytes(total)} MB` : 'Almost there.';
    });
    ready();
  } catch (error) {
    console.error(error);
    if (error instanceof WebAssembly.CompileError) {
      show('unavailable', 'This browser is too old to run programs', 'Use a current Chrome or Edge. You can still read and edit code here.');
      return;
    }
    show('unavailable', 'The compiler didn’t load', 'Check your connection, then try again. Your code is still here.');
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
  clearTimeout(saving);
  saving = window.setTimeout(saveNow, 300);
}

function sayWhereSaved() {
  $('saved').textContent = store.canSave ? 'Saved on this device' : 'This browser won’t save your code. Copy it before you leave.';
}

function open(next: store.Program) {
  saveNow();
  running?.abort();
  clearInterval(clock);
  running = null;
  program = next;
  store.setLastOpen(program.id);
  editor.open(program.text);
  $<HTMLTextAreaElement>('stdin').value = program.stdin;
  $<HTMLDetailsElement>('input').open = program.stdin !== '';
  sayInputSize();
  $('program-name').textContent = program.name;
  document.title = `${program.name} · RattleForge`;
  clearResults();
  sayWhereSaved();
  if (engine) ready();
}

function sayInputSize() {
  const lines = program.stdin ? program.stdin.replace(/\n$/, '').split('\n').length : 0;
  $('input-size').textContent = lines === 0 ? 'Empty' : lines === 1 ? '1 line' : `${lines} lines`;
}

function programButton(id: string, name: string, about: string) {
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
    const chosen = store.load(id);
    if (chosen && id !== program.id) open(chosen);
    editor.view.focus();
  };
  item.append(button);
  return item;
}

function listPrograms() {
  saveNow();
  const mine = store.own();
  $('own-programs').replaceChildren(...mine.map((one) => programButton(one.id, one.name, '')));
  $('own-programs').hidden = !mine.length;
  $('examples').replaceChildren(
    ...store.exampleIds().map(({ id, name, about }) => programButton(id, name, store.isEdited(id) ? `${about}. You changed it.` : about)),
  );
  const isExample = store.isExample(program.id);
  $('rename').hidden = isExample;
  $('delete-program').hidden = isExample;
  $('reset-example').hidden = !store.isEdited(program.id);
  $('this-program').hidden = isExample && !store.isEdited(program.id);
  $<HTMLInputElement>('new-name').value = program.name;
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

const editor = createEditor({
  parent: $('code'),
  onChange(text) {
    program.text = text;
    saveSoon();
  },
  onCursor(line, column) {
    $('cursor').textContent = `Line ${line}, column ${column}`;
  },
  onRun: run,
  onStop: stop,
});

$('run').onclick = run;
$('stop').onclick = stop;
$('retry').onclick = start;
$('run-key').textContent = mac ? '⌘ ↵' : 'Ctrl ↵';
document.addEventListener('keydown', (event) => {
  // The editor has its own bindings. These are for the rest of the page.
  if (event.defaultPrevented || event.key !== 'Enter' || !(mac ? event.metaKey : event.ctrlKey)) return;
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
  if ((event as ToggleEvent).newState === 'open') listPrograms();
});
$('new-program').onclick = () => {
  $('programs').hidePopover();
  open(store.create());
  editor.view.focus();
};
$('rename').onsubmit = (event) => {
  event.preventDefault();
  program.name = $<HTMLInputElement>('new-name').value.trim() || program.name;
  store.save(program);
  $('program-name').textContent = program.name;
  document.title = `${program.name} · RattleForge`;
  $('programs').hidePopover();
};
$('delete-program').onclick = () => {
  const gone = { ...program };
  $('programs').hidePopover();
  open(store.own().find((one) => one.id !== gone.id) ?? store.original(store.exampleIds()[0].id)!);
  store.forget(gone.id);
  toast(`Deleted ${gone.name}.`, () => {
    store.save(gone);
    open(gone);
  });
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

for (const radio of document.querySelectorAll<HTMLInputElement>('[name=theme]')) {
  radio.checked = radio.value === (document.documentElement.dataset.theme ?? 'system');
  radio.onchange = () => {
    if (radio.value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = radio.value;
    store.write('rattleforge.theme', radio.value);
  };
}

const mod = mac ? '⌘' : 'Ctrl';
$('keys').replaceChildren(
  ...Object.entries({
    'Run': `${mod}+Enter`,
    'Stop': `${mod}+Shift+Enter`,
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
  const value = Math.min(75, Math.max(25, Math.round(percent * 10) / 10));
  document.body.style.setProperty('--split', `${value}%`);
  divider.setAttribute('aria-valuenow', String(Math.round(value)));
  return value;
}
let split = setSplit(Number(store.read('rattleforge.split')) || 58);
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
start();
