# The proof test page

It shows whether a browser can check a real Rattle proof: how long that takes, and how much memory. It checks
`rattle/tests/programs/counter`, and the same program with a mistake (`while done < 49` for `50`), which has to be refused.
The library under it was checked ahead of time by the same checker. It makes no proofs, and gives no final verdict.

| Path | What it is |
|---|---|
| `page/` | The page. `main.js` shows results, and `worker.js` runs one check with `tools/wasm64` |
| `windows/` | Starts it on a Windows PC, on port 8791. `serve.ps1` also tells the page how much memory Chrome and Edge use |
| `scripts/pack.mjs` | Packs the checker, the library and both proofs, and makes the zip |
| `scripts/test.mjs` | Presses the button twice in a real browser |

```sh
# The right one comes from tools/c1-record.sh. For the wrong one, run counter's `theorem` step on a copy of its source
# with the mistake, with RATTLE_EMIT_ANTT set. The compiler refuses it, and records what it refused.
node scripts/pack.mjs --module replay64.wasm --bundle BUNDLE --state STATE --right COUNTER.contracts.rproj \
  --wrong-bundle WRONG --out OUT
node scripts/test.mjs OUT/RattleForge-proof-test/page /path/to/chrome
```

Tested in Chromium 158 on Linux, also through `serve.ps1` under PowerShell 7.4 there, with Windows' path separator and
memory query replaced. On Windows itself it is **not run** yet.
