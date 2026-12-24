// One compilation: source to MIR with the front end, then MIR to a module with rattle-wasm.
import { createHost, run } from '../rattle-wasm/host/host.mjs';
import { isThreaded, newMemory } from '../rattle-wasm/host/threads.mjs';

const LIBRARY = ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std'];
const ROOT = 'src/main.rt';
const decoder = new TextDecoder();

/** Runs a command-line tool over files in memory. */
function tool(module, args, files) {
  const errors = [];
  const io = {
    stdout: () => {},
    stderr: (chunk) => errors.push(chunk),
    read: () => new Uint8Array(0),
    pending: () => 0,
    waitInput: () => true,
    realtime: () => BigInt(Date.now()) * 1000000n,
    monotonic: () => BigInt(Math.round(performance.now() * 1e6)),
    sleep: () => {},
    random: (target) => crypto.getRandomValues(target),
    size: () => null,
  };
  // The front end can start threads, so its memory is a shared one. It is told of one processor, and starts none.
  const memory = isThreaded(module) ? newMemory([1024]) : undefined;
  const host = createHost(io, { args, env: [], folders: ['out'], memory });
  for (const [name, bytes] of files) {
    host.files.files.set(name, bytes); // not copied: the tools only read these
    host.files.addParents(name);
  }
  const instance = new WebAssembly.Instance(module, host.imports(module));
  const ended = run(instance, host);
  const text = errors.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
  return { ...ended, text, files: host.files.files, memory: (memory ?? instance.exports.memory).buffer.byteLength };
}

function compile({ frontend, builder, library, index, source }) {
  const times = {};
  const memory = {};
  const files = new Map(index.map(({ name, offset, bytes }) => [`library/${name}`, library.subarray(offset, offset + bytes)]));
  const begun = performance.now();
  const front = tool(frontend, [
    'rattle', 'mir', '--library-crates', 'core,os,access,heap,global,alloc,std', '--crate-name', 'program', '--output', 'out/program.rtm',
    ...LIBRARY.flatMap((name) => ['--interface', `library/${name}.interface`, '--codegen-interface', `library/${name}.codegen-interface`]),
    ROOT,
  ], new Map([...files, [ROOT, new TextEncoder().encode(source)]]));
  times.frontend = performance.now() - begun;
  memory.frontend = front.memory;
  const mir = front.files.get('out/program.rtm');
  if (front.reason !== 'returned' && front.reason !== 'exit') {
    return { outcome: 'failed', message: `The compiler could not finish: ${front.reason}`, errors: front.text, times, memory, warnings: [], wasm: null };
  }
  if (front.status !== 0) return { outcome: 'errors', message: '', errors: front.text, times, memory, warnings: [], wasm: null };
  if (!mir?.length) return { outcome: 'failed', message: 'The compiler wrote nothing.', errors: front.text, times, memory, warnings: [], wasm: null };

  const middle = performance.now();
  const built = tool(builder, [
    'rattle-wasm', '--crate-name', 'program', '--output', 'out/program.wasm', ...LIBRARY.map((name) => `library/${name}.rtm`), 'out/program.rtm',
  ], new Map([...files, ['out/program.rtm', mir]]));
  times.builder = performance.now() - middle;
  memory.builder = built.memory;
  const wasm = built.files.get('out/program.wasm');
  if (built.status === 1 && built.text.startsWith('error: program::main is not a function')) {
    return { outcome: 'errors', message: '', errors: 'error: the program needs a `fn main()` to start from\n', times, memory, warnings: [], wasm: null };
  }
  if (built.status !== 0 || !wasm?.length || (built.reason !== 'returned' && built.reason !== 'exit')) {
    const reason = built.reason === 'returned' || built.reason === 'exit' ? built.text.trim() : built.reason;
    return { outcome: 'failed', message: `The program could not be turned into WebAssembly: ${reason}`, errors: '', times, memory, warnings: [], wasm: null };
  }
  const traps = built.text.split(/^statements compiled to traps: .*$/m)[1] ?? '';
  return {
    outcome: 'built', message: '', errors: '', times, memory,
    warnings: traps.split('\n').map((line) => line.trim()).filter(Boolean),
    wasm: wasm.slice(),
  };
}

onmessage = (event) => {
  if (event.data?.type !== 'compile') return;
  let answer;
  try {
    answer = compile(event.data);
  } catch (error) {
    answer = { broke: String(error?.stack ?? error) };
  }
  postMessage(answer);
};
