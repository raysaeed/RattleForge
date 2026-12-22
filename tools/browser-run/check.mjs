// Runs the cases and compares. test.mjs uses it in Node, and page-test.html in a browser.
const text = (bytes) => new TextDecoder().decode(bytes);
const same = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);

/** What differs from the native answers (or from `wanted`), as a list of sentences. Nothing means a match. */
export function differences(test, native, result) {
  const wrong = [];
  const need = (holds, what) => { if (!holds) wrong.push(what); };
  const { wanted } = test;
  if (wanted) {
    need(result.outcome === wanted.outcome, `outcome ${result.outcome}, not ${wanted.outcome} (${result.message || result.errors})`);
    if (wanted.errors !== undefined) need(result.errors === wanted.errors, `errors ${JSON.stringify(result.errors)}`);
    if (wanted.stdout !== undefined) need(text(result.stdout) === wanted.stdout, `output ${JSON.stringify(text(result.stdout).slice(0, 80))}`);
    if (wanted.starts !== undefined) need(text(result.stdout).startsWith(wanted.starts), `output starts ${JSON.stringify(text(result.stdout).slice(0, 80))}`);
    if (wanted.message !== undefined) need(new RegExp(wanted.message).test(result.message), `message ${JSON.stringify(result.message)}`);
    if (native?.built) need(result.wasm?.length > 0 && same(result.wasm, native.wasm), 'the module differs from the native one');
    return wrong;
  }
  if (!native) return ['no native answer'];
  if (!native.built) {
    need(native.errors.length > 0, 'the native compiler said nothing');
    need(result.outcome === 'errors', `outcome ${result.outcome}, not errors`);
    const places = (native.errors.match(/^ *--> src\/main\.rt:\d+:\d+$/gm) ?? []).map((line) => line.trim());
    need(places.length > 0 && String(places) === String(result.mistakes.map((m) => `--> src/main.rt:${m.line}:${m.column}`)), 'the list of mistakes differs from the text');
    need(result.errors === native.errors, `errors ${JSON.stringify(result.errors)}, not ${JSON.stringify(native.errors)}`);
    return wrong;
  }
  need(result.wasm?.length > 0 && same(result.wasm, native.wasm), 'the module differs from the native one');
  need(result.outcome === (native.status === 132 ? 'crashed' : 'finished'), `outcome ${result.outcome} (${result.message || result.errors})`);
  need(result.status === native.status, `status ${result.status}, not ${native.status}`);
  need(same(result.stdout, native.stdout), `output ${JSON.stringify(text(result.stdout).slice(0, 200))}, not ${JSON.stringify(text(native.stdout).slice(0, 200))}`);
  need(same(result.stderr, native.stderr), `messages ${JSON.stringify(text(result.stderr).slice(0, 200))}, not ${JSON.stringify(text(native.stderr).slice(0, 200))}`);
  if (test.expected !== undefined) need(text(result.stdout) === test.expected, "output differs from upstream's expected file");
  return wrong;
}

export async function runCase(rattle, test) {
  const options = { stdin: test.stdin ?? '', args: test.args ?? ['program'], timeLimit: test.timeLimit ?? 20000 };
  if (test.abortAfter) {
    const controller = new AbortController();
    options.signal = controller.signal;
    options.onStage = (stage) => { if (stage === 'run') setTimeout(() => controller.abort(), test.abortAfter); };
  }
  return rattle.run(test.source, options);
}

export function row(test, result, wrong) {
  const ms = (value) => (value === undefined ? '-' : String(Math.round(value)));
  return [wrong.length === 0 ? 'same' : 'DIFFERS', test.name, `${result.stage}/${result.outcome}`, `status ${result.status ?? '-'}`,
    `compile ${ms(result.times.frontend)}+${ms(result.times.builder)} ms`, `first output ${ms(result.times.firstOutput)} ms`, `total ${ms(result.times.total)} ms`,
    `${result.wasm?.length ?? 0} bytes`, ...(wrong.length ? [wrong.join('; ')] : [])].join(' | ');
}
