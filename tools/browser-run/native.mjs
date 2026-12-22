// What the native tools do with a program: the answers that test.mjs and the page's results have to equal.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';

const LIBRARY = ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std'];
const LIMIT = 1 << 24;

function command(program, args, { cwd, input = '', timeout = 120000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env: {}, timeout, killSignal: 'SIGKILL' });
    const output = { stdout: [], stderr: [] };
    let size = 0;
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (chunk) => {
        size += chunk.length;
        if (size > LIMIT) child.kill('SIGKILL');
        else output[name].push(chunk);
      });
    }
    child.stdin.on('error', () => {}); // a program may end without reading its input
    child.stdin.end(input);
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({
      status: signal ? 128 + constants.signals[signal] : code, signal, stdout: Buffer.concat(output.stdout), stderr: Buffer.concat(output.stderr),
    }));
  });
}

/** `work` is build.sh's folder. Leaves out the run for a program that isn't meant to end. */
export async function native(rattle, work, folder, { source, args = ['program'], stdin = '', runs = true }) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, 'src'), { recursive: true });
  mkdirSync(join(folder, 'empty'));
  writeFileSync(join(folder, 'src/main.rt'), source);
  const common = ['--library-crates', 'core,os,access,heap,global,alloc,std', '--crate-name', 'program'];
  const given = LIBRARY.flatMap((name) => ['--interface', `${work}/stage/${name}.interface`, '--codegen-interface', `${work}/stage/${name}.codegen-interface`]);

  const front = await command(rattle, ['mir', ...common, '--output', 'program.rtm', ...given, 'src/main.rt'], { cwd: folder });
  if (front.status !== 0) return { built: false, errors: front.stderr.toString() };
  const must = async (what, ...rest) => {
    const done = await command(...rest);
    if (done.status !== 0) throw new Error(`native ${what} failed: ${done.stderr}`);
  };
  const tool = await command(`${work}/tool/rattle-wasm`, ['--crate-name', 'program', '--output', 'program.wasm', ...LIBRARY.map((name) => `${work}/mir/${name}.rtm`), 'program.rtm'], { cwd: folder });
  if (tool.status !== 0) return { built: false, errors: tool.stderr.toString() };
  const wasm = readFileSync(join(folder, 'program.wasm'));
  if (!runs) return { built: true, wasm };
  await must('object', rattle, ['object', ...common, '--baseline', '--output', 'program.object', ...given, 'src/main.rt'], { cwd: folder });
  await must('link', rattle, ['link', ...common, '--unproved', '--output', 'program.exe', ...LIBRARY.map((name) => `${work}/stage/${name}.object`), 'program.object'], { cwd: folder });
  await must('chmod', '/bin/chmod', ['+x', 'program.exe'], { cwd: folder });
  const began = performance.now();
  const ran = await command('../program.exe', args.slice(1), { cwd: join(folder, 'empty'), input: stdin });
  return { built: true, wasm, ...ran, time: performance.now() - began };
}
