// The programs that test.mjs runs. Each has to give the native program's output, errors and exit code,
// unless `wanted` says how it ends here instead.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function cases(own, tree) {
  const read = (path) => readFileSync(path, 'utf8');
  const mine = (name, more = {}) => ({ name, source: read(join(own, `${name}.rt`)), ...more });
  const first = join(tree, 'tests/first_programs');
  const theirs = readdirSync(first).filter((name) => existsSync(join(first, name, 'src/main.rt'))).sort().map((name) => ({
    name: `first_programs/${name}`, source: read(join(first, name, 'src/main.rt')), expected: read(join(first, name, 'expected.txt')),
  }));
  if (theirs.length !== 26) throw new Error(`${theirs.length} of upstream's 26 first programs found`);
  const program = (name, more = {}) => ({ name: `programs/${name}`, source: read(join(tree, `tests/programs/${name}/src/main.rt`)), ...more });
  const cat = read(join(tree, 'tests/programs/cat/src/main.rt'));
  return [
    program('hello', { expected: 'hello\n' }),
    ...theirs,
    program('head', { stdin: read(join(tree, 'tests/programs/head/input')), expected: read(join(tree, 'tests/programs/head/output')) }),
    program('cat', { stdin: cat, expected: cat }),
    program('inputs/echo', { args: ['program', 'one', '', 'two words'] }),
    program('text'), program('showing'), program('migrating'), program('endless'),
    ...['loops', 'collections', 'strings', 'integers', 'floats', 'types', 'files', 'threads', 'clock', 'silent', 'exit_code', 'deep', 'speed', 'wide', 'rising', 'shared',
      'panic_index', 'panic_unwrap', 'panic_overflow', 'error_types', 'error_borrow', 'error_syntax'].map((name) => mine(name)),
    mine('input', { stdin: 'Ray\n10\n-3\nx\n 40 \nlast' }),
    { ...mine('input'), name: 'input (none)' },
    // These can't end as they do natively, or have no native answer.
    mine('error_no_main', { wanted: { outcome: 'errors', errors: 'error: the program needs a `fn main()` to start from\n' } }),
    mine('endless', { wanted: { outcome: 'stopped', stdout: 'spinning\n', message: /ran for more than 2 seconds/ }, timeLimit: 2000 }),
    mine('endless_print', { wanted: { outcome: 'stopped', starts: 'line 0\nline 1\n', message: /printed more than/ }, timeLimit: 20000 }),
    { ...mine('endless'), name: 'endless, stop pressed', abortAfter: 500, wanted: { outcome: 'stopped', stdout: 'spinning\n', message: /^Stopped\.$/ } },
    mine('bottomless', { wanted: { outcome: 'crashed', stdout: 'going down\n', message: /ran out of stack/ } }),
    mine('hungry', { wanted: { outcome: 'crashed', starts: 'taking memory\n1024 MiB\n', message: /memory|panicked/ }, timeLimit: 30000 }),
    mine('network', { wanted: { outcome: 'finished', stdout: 'false\n' } }),
    mine('foreign', { wanted: { outcome: 'failed', stdout: 'calling C\n', message: /can't run in the browser yet/ } }),
    // Natively this ends well: 8 MB of stack hold more than 50,000 calls, and Chromium's 1 MB about 2,800.
    mine('deeper', { wanted: { outcome: 'crashed', stdout: '', message: /ran out of stack/ } }),
  ];
}
