# The front end in Chrome, compared with the native compiler

These scripts run Rattle's front end, compiled to WebAssembly by `tools/frontend-wasm-trial.sh`, in Web
Workers of a real Chrome. They compare every answer with that of the native compiler: exit code, stdout,
error messages and output file, byte for byte. `compare.mjs` has the rules, and `compare.test.mjs` checks
that it finds each kind of difference. An empty or missing output never matches, and neither does a crash.

```
RATTLE=path/to/rattle WASM=path/to/rattle-frontend.wasm tools/frontend-chrome-test/run.sh [WORK_DIR]
```

It needs x86-64 Linux with AVX2, Python 3.12 or later, Node 22 or later, 8 GB of free memory, and the
`playwright` package with a Chrome. `CHROME` names another browser, and `PLAYWRIGHT` the package's folder.

| Group | Programs |
|---|---|
| `trial` | The seven commands of `tools/frontend-wasm-trial.sh` |
| `upstream` | Every `errors_test` that upstream declares, each with the messages that upstream expects |
| `mistakes` | The programs in `mistakes/`, at three steps each: `interface`, `mir` and `object --baseline` |
| `calls` | Missing, damaged and empty files, unknown options, text that isn't UTF-8 |
| `mutations` | 400 of upstream's test programs with one to three random changes; the seed is fixed |
| `deep` | Source that nests or chains 100 to 20,000 deep: upstream's `tests/deep` shapes, and 20 more |
| `heavy` | Those of the above on which the native compiler alone needs over 1 GiB. A wasm module has 4 GiB at most, so they may not fit. `run.sh` runs them last and prints how they end, but they do not decide its result |

`run.mjs chrome ... --fresh` starts a new browser for each case, with nothing compiled or cached, and
reports the time and the memory of each. `trial` and `deep` run like that. The page uses
`tools/rattle-wasm/host/worker.mjs` and `threads.mjs` unchanged, so it tests what a playground would use.
