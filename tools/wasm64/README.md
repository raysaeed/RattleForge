# The proof checker as 64-bit WebAssembly

32-bit WebAssembly stops at 4 GiB, and `Rattle.core.contracts` alone needs more. A 64-bit memory may have 16 GiB in
Chrome and Edge 133 and later, and this build needs 137 or later. These scripts build `antt-facade-replay` for it and replay a recorded bundle with it.

| File | What it does |
|---|---|
| `build.sh OUT.wasm` | Builds the checker for `wasm64-unknown-unknown`, with a patched copy of the pinned toolchain |
| `std.patch` | The change to Rust's standard library: files, arguments, clock and output come from a `host` import module |
| `host64.mjs` | That module in JavaScript, with files in memory, or read a piece at a time |
| `replay64.mjs` | Replays a bundle of `tools/c1-record.sh`, in Node 24+ or in Chromium, and compares with the native results |
| `replay-worker.mjs` | The loop that both share. In a browser it runs in a worker |
| `test-soundness64.mjs` | Checks that a wrong proof, and a missing, foreign or changed result are refused |

```sh
tools/wasm64/build.sh /tmp/replay64.wasm
# the library, in Node, with a deep stack (takes some 8 GB of memory)
ulimit -s 2000000
node --stack-size=1900000 tools/wasm64/replay64.mjs --module /tmp/replay64.wasm --bundle BUNDLE --state STATE \
  --stack 1024M --memory 6G --label Rattle.hello.contracts
# the library's own proofs, for the final verdict (some 9 to 10 GB each for core and std): the checks named *.crate.items
node --stack-size=1900000 tools/wasm64/replay64.mjs ... --stack 1024M --memory 8100M --label CORE_CRATE_ITEMS.rproj
# a program on top of it, in Chromium
node tools/wasm64/replay64.mjs --module /tmp/replay64.wasm --bundle BUNDLE --state STATE \
  --mode chrome --chrome /path/to/chrome --stack 12M --memory 1500M --label Rattle.cat.contracts
# its final verdict, which nests deeper than a page's call stack
node tools/wasm64/replay64.mjs ... --mode chrome --stack 64M --segment 600K --memory 1500M --label ID_Program.rproj
```

The Chromium mode needs Python's `playwright`. It keeps the library's files on the page's own disk space (OPFS) and reads
them straight into the checker's memory, as an app would: held in memory instead, they cost another 2.7 GB.

`STATE` keeps the results of accepted checks. It names the module that made them, and another module's state is refused.
AnTT itself refuses them too: each interface carries the build id of the checker that wrote it.

A worker's stack is about 0.5 MB. `host64.mjs` calls the checker through `WebAssembly.promising`, which gives it a stack
of about 1 MB. That is enough for a program's contracts and proofs, but not for its final verdict. With `--segment 600K`
(`ANTT_WASM_SEGMENT`) a check goes on with a fresh stack of 1 MB each time it has used about 600 KB of one.
`antt/crates/antt-appendvec/src/wasm_stack.rs` says how. The library is checked in Node, which can have a deep stack.
REPORT-c1.md, section 7, has the results.
