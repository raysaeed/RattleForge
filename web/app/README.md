# The RattleForge page

An editor that compiles and runs Rattle programs in the browser, with no server. It finds mistakes and runs programs. **It checks no proofs or contracts, and says so on the page.**

| Path | What it is |
|---|---|
| `src/main.ts` | The page: running, results, programs, menus |
| `src/editor.ts` | CodeMirror 6, with each mistake shown on its line |
| `src/rattle-language.ts` | Colors for Rattle. AnTT inside contracts gets a look of its own, because this version sets it aside |
| `src/engine.ts` | The one place that knows the compiler, `../../tools/browser-run` |
| `src/store.ts` | The reader's programs, in the browser's own storage |
| `src/examples.ts` | The examples: `src/examples/contracts.rt`, and test programs from `../../rattle`, unchanged |
| `scripts/engine.mjs` | Copies the compiler into `public/engine`, and checks its hashes and that no file is over 25 MiB |
| `scripts/licenses.mjs` | Makes `licenses.html` from the license files themselves |
| `scripts/windows.mjs`, `windows/` | Pack the page for a Windows PC |

## Building

Node 22.18 or later. `tools/browser-run/build.sh` makes the compiler's files, which aren't in the repository.

```
cd web/app
npm ci --ignore-scripts
ENGINE=path/to/browser-run/dist npm run build   # to dist/
npm test                                        # colors, and every example against Rattle's own answers
CHROME=path/to/chrome npm run test:chrome         # the built page in a real browser, with times
npm run windows                                 # to release/RattleForge-windows.zip
ENGINE=path/to/browser-run/dist npm run dev     # while working on it
```

`dist/` is plain files with relative addresses, so it works in any folder. Its server has to send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, or no program runs. `public/_headers` does that on Cloudflare, `windows/serve.ps1` on Windows.
