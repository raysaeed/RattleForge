// Compiles and runs a Rattle program with WebAssembly only: no server and no native tool.
//
//   const rattle = await loadRattle({ base: './dist/' });
//   const result = await rattle.run(source, { stdin: 'some input\n', timeLimit: 10000 });
//
// It works in a page and, with node-worker.mjs, in Node. Nothing here checks a proof or a contract: the
// front end reports syntax, name, type and borrow errors, and the program then runs.

const HERE = new URL('./', import.meta.url);
const HOST_WORKER = new URL('../rattle-wasm/host/worker.mjs', HERE);
const COMPILE_WORKER = new URL('./compile-worker.mjs', HERE);
const encoder = new TextEncoder();

const DEFAULTS = {
  args: ['program'], // the program's own name, then its arguments
  stdin: '', // the whole input; the program reads its end after it
  timeLimit: 10000, // milliseconds that the program may run
  compileTimeLimit: 60000, // milliseconds that compiling may take
  outputLimit: 1 << 20, // bytes of output, after which the program is stopped
  onOutput: null, // (stream, bytes) as the output comes, where stream is 'stdout' or 'stderr'
  onStage: null, // ('compile' | 'run') when each begins
  signal: null, // an AbortSignal: aborting it stops everything at once
};

/**
 * Downloads and compiles what a run needs. Do it once for a page. `base` is where build.sh's files are;
 * `load(name)` can replace fetch, and gives the bytes of one of them as a Uint8Array.
 */
export async function loadRattle({ base = new URL('./dist/', HERE), load = fetcher(base), makeWorker = pageWorker, onProgress = () => {} } = {}) {
  const manifest = JSON.parse(new TextDecoder().decode(await load('manifest.json')));
  const names = Object.keys(manifest.files);
  const total = names.reduce((sum, name) => sum + manifest.files[name].compressed, 0);
  let loaded = 0;
  const got = Object.fromEntries(await Promise.all(names.map(async (name) => {
    const packed = await load(name);
    loaded += packed.length;
    onProgress(loaded, total);
    const bytes = await gunzip(packed);
    if (bytes.length !== manifest.files[name].bytes) throw new Error(`${name} is not the file that manifest.json names; build it again`);
    return [name, bytes];
  })));
  const [frontend, builder] = await Promise.all([
    WebAssembly.compile(got['rattle-frontend.wasm.gz']),
    WebAssembly.compile(got['rattle-wasm.wasm.gz']),
  ]);
  const parts = { frontend, builder, library: shareable(got['library.pack.gz']), index: manifest.library };
  return { manifest, run: (source, options) => run(parts, makeWorker, source, { ...DEFAULTS, ...options }) };
}

/**
 * The result of a run:
 *   stage     'compile' if the program could not be compiled, else 'run'
 *   outcome   'errors'    the source has mistakes: see `errors`
 *             'finished'  the program ended by itself: see `status`
 *             'crashed'   it panicked, overflowed its stack or trapped: see `status` and `message`
 *             'stopped'   by a limit or by `signal`: see `message`
 *             'failed'    these tools broke or can't do this program: see `message`
 *   errors    the compiler's messages, as text
 *   mistakes  the same as a list of { message, line, column, length, notes }, for marks in an editor. Lines and
 *             columns count from 1, and columns count characters, so an emoji is one. `notes` is such a list too.
 *   stdout, stderr   what the program printed, as bytes
 *   guarded   whether the source is in the Rust dialect, where a bad index or an overflow panics. Without that
 *             line Rattle relies on proofs instead, and none is checked here: such a mistake goes unnoticed, and
 *             the program carries on with wrong values
 *   warnings  parts of the program that will stop it if it reaches them
 *   times     milliseconds: frontend, builder, compile (with the worker's start), run, total, firstOutput
 *   memory    bytes of WebAssembly memory at the end: frontend, builder
 *   wasm      the program as a module's bytes
 */
async function run(parts, makeWorker, source, options) {
  const started = performance.now();
  const result = {
    stage: 'compile', outcome: 'failed', status: null, message: '', errors: '', mistakes: [], guarded: guarded(source), warnings: [],
    stdout: new Uint8Array(0), stderr: new Uint8Array(0), times: {}, memory: {}, wasm: null,
  };
  const finish = (changes) => {
    Object.assign(result, changes);
    result.times.total = performance.now() - started;
    return result;
  };

  options.onStage?.('compile');
  const compiled = await work(makeWorker(COMPILE_WORKER), { type: 'compile', ...parts, source }, {
    limit: options.compileTimeLimit, signal: options.signal, limitMessage: 'Compiling took too long, so it was stopped.',
  });
  result.times.compile = performance.now() - started;
  if (compiled.stopped) return finish({ outcome: 'stopped', message: compiled.stopped });
  if (compiled.broke) return finish({ message: `The compiler stopped working: ${compiled.broke}` });
  Object.assign(result.times, compiled.times);
  Object.assign(result, { memory: compiled.memory, warnings: compiled.warnings.map(plain), wasm: compiled.wasm });
  if (compiled.outcome !== 'built') return finish({
    outcome: compiled.outcome, errors: compiled.errors, mistakes: mistakes(compiled.errors), message: compiled.message,
  });

  result.stage = 'run';
  options.onStage?.('run');
  const ran = await execute(makeWorker, compiled.wasm, options);
  result.times.run = ran.time;
  if (ran.firstOutput !== null) result.times.firstOutput = ran.firstOutput - started;
  return finish({ outcome: ran.outcome, status: ran.status, message: ran.message, stdout: ran.stdout, stderr: ran.stderr });
}

/** Looks for `#![dialect(Rust)]` among the attributes that a file starts with, and not in its comments. */
export function guarded(source) {
  let rest = source.replace(/^\ufeff/, '');
  for (;;) {
    const skipped = /^(?:\s+|\/\/.*|\/\*[^]*?\*\/)/.exec(rest);
    if (skipped) { rest = rest.slice(skipped[0].length); continue; }
    if (/^#!\[\s*dialect\s*\(\s*Rust\s*\)\s*\]/.test(rest)) return true;
    const other = /^#!\[[^\]]*\]/.exec(rest);
    if (!other) return false;
    rest = rest.slice(other[0].length);
  }
}

/** Reads the compiler's text. A message with no place, such as a missing `main`, is put on the first line. */
export function mistakes(errors) {
  const found = [];
  const lines = errors.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const [, kind, first] = /^(error|note): (.*)$/.exec(lines[index]) ?? [];
    if (!kind) continue;
    let message = first;
    let place = null;
    let after = index + 1;
    for (; after < lines.length && !/^(error|note): /.test(lines[after]); after += 1) {
      const inline = kind === 'note' ? / at src\/main\.rt:(\d+):(\d+)$/.exec(lines[after - 1]) : null;
      place = /^ *--> src\/main\.rt:(\d+):(\d+)$/.exec(lines[after]) ?? inline;
      if (place || lines[after] === '') break;
      message += `\n${lines[after]}`;
    }
    let length = 1;
    for (let at = after; place && at < Math.min(after + 5, lines.length) && !/^(error|note): /.test(lines[at]); at += 1) {
      const carets = /^ *\| *(\^+)$/.exec(lines[at]);
      if (carets) { length = carets[1].length; break; }
    }
    const mistake = { message, line: Number(place?.[1] ?? 1), column: Number(place?.[2] ?? 1), length };
    if (kind === 'note' && found.length > 0) found.at(-1).notes.push(mistake);
    else found.push({ ...mistake, notes: [] });
  }
  return found;
}

/** Sends one job to a worker and waits for its one answer, a limit, or the signal. The worker is then stopped. */
function work(worker, job, { limit, signal, limitMessage }) {
  return new Promise((resolve) => {
    const end = (answer) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      worker.terminate();
      resolve(answer);
    };
    const aborted = () => end({ stopped: 'Stopped.' });
    const timer = setTimeout(() => end({ stopped: limitMessage }), limit);
    if (signal?.aborted) { aborted(); return; }
    signal?.addEventListener('abort', aborted);
    worker.onmessage = (event) => end(event.data);
    worker.onerror = (event) => end({ broke: String(event.message ?? event) });
    worker.postMessage(job);
  });
}

async function execute(makeWorker, wasm, options) {
  const module = await WebAssembly.compile(wasm);
  if (typeof SharedArrayBuffer === 'undefined') {
    return { outcome: 'failed', status: null, message: 'This page has to be cross-origin isolated to run a program.', stdout: new Uint8Array(0), stderr: new Uint8Array(0), time: 0, firstOutput: null };
  }
  const { attend } = await import(new URL('../rattle-wasm/host/threads.mjs', HERE).href);
  const input = typeof options.stdin === 'string' ? encoder.encode(options.stdin) : options.stdin;
  const control = new SharedArrayBuffer(8);
  const data = new SharedArrayBuffer(input.length + 1);
  new Uint8Array(data).set(input);
  Atomics.store(new Int32Array(control), 1, input.length);
  const start = { control, data, size: null, stdin: 'nowait' };

  const started = performance.now();
  const output = { stdout: [], stderr: [] };
  let size = 0;
  let firstOutput = null;
  return new Promise((resolve) => {
    const worker = makeWorker(HOST_WORKER);
    let over = false;
    const end = (outcome, status, message) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', aborted);
      crew.stop();
      worker.terminate();
      resolve({ outcome, status, message, stdout: join(output.stdout), stderr: join(output.stderr), time: performance.now() - started, firstOutput });
    };
    const handle = (message) => {
      if (over) return;
      if (message.type === 'stdout' || message.type === 'stderr') {
        firstOutput ??= performance.now();
        const chunk = message.chunk.subarray(0, options.outputLimit - size);
        size += chunk.length;
        output[message.type].push(chunk);
        options.onOutput?.(message.type, chunk);
        if (chunk.length < message.chunk.length) end('stopped', null, `The program printed more than ${options.outputLimit} bytes, so it was stopped.`);
      } else if (message.type === 'exit') {
        const [outcome, text] = ending(message);
        end(outcome, message.status, text);
      }
    };
    const crew = attend(() => makeWorker(HOST_WORKER), start, handle);
    const aborted = () => end('stopped', null, 'Stopped.');
    const timer = setTimeout(() => end('stopped', null, `The program ran for more than ${options.timeLimit / 1000} seconds, so it was stopped.`), options.timeLimit);
    worker.onmessage = (event) => { if (!over && !crew.take(event.data)) handle(event.data); };
    worker.onerror = (event) => end('failed', null, `The program's worker stopped working: ${event.message ?? event}`);
    if (options.signal?.aborted) { aborted(); return; }
    options.signal?.addEventListener('abort', aborted);
    worker.postMessage({ type: 'start', module, args: options.args, env: [], ...start });
  });
}

/** What host/host.mjs says about how the program ended, in plain words. */
function ending({ status, reason }) {
  if (reason === 'returned' || reason === 'exit') return ['finished', ''];
  if (reason.startsWith('aborted: stack overflow')) return ['crashed', 'The program ran out of stack: a function calls itself too deeply.'];
  if (reason === 'aborted: heap overflow') return ['crashed', 'The program ran out of memory.'];
  if (reason.startsWith('aborted')) return ['crashed', 'The program panicked.'];
  if (reason.startsWith('unsupported: ')) return ['failed', `This program uses something that can't run in the browser yet: ${plain(reason.slice(13))}`];
  if (status === 133) return ['crashed', `The program stopped with a fault: ${reason}`];
  return ['failed', reason];
}

/** rattle-wasm names a function that has no Rattle code by an id that means nothing to a reader. */
function plain(reason) {
  return reason.replace(/^(\S+): no body for item#[0-9a-f]+$/, '$1, a function that is not written in Rattle');
}

function join(chunks) {
  const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.length; }
  return all;
}

/** In shared memory, so that each run's worker doesn't get a copy of its own. */
function shareable(bytes) {
  if (typeof SharedArrayBuffer === 'undefined') return bytes;
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
  shared.set(bytes);
  return shared;
}

function pageWorker(url) {
  return new Worker(url, { type: 'module' });
}

function fetcher(base) {
  return async (name) => {
    const response = await fetch(new URL(name, new URL(base, globalThis.location?.href)));
    if (!response.ok) throw new Error(`can't load ${name}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  };
}

async function gunzip(bytes) {
  // A server may already have undone the compression.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
