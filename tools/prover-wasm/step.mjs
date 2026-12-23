// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs one step of the compiler, with AnTT, in WebAssembly only. It works in Node and in a browser's Worker.
//
//   compiler (rattle-wasm, 32-bit memory) -> glue.wasm -> AnTT (64-bit memory)
//
// Both halves see the same files, a `Files` of tools/wasm64/host64.mjs.

import { createHost, stopped } from "../rattle-wasm/host/host.mjs";
import { Files as Descriptors } from "../rattle-wasm/host/files.mjs";
import { newMemory } from "../rattle-wasm/host/threads.mjs";
import { anttHost } from "./antt-host.mjs";
import { keepLong } from "./long-results.mjs";

const E = { ENOENT: -2n, EBADF: -9n, EEXIST: -17n, ENOTDIR: -20n, EISDIR: -21n, EINVAL: -22n, EROFS: -30n };
const folder = (it) => it instanceof Map;

/** The compiler's system calls on a `Files` of host64.mjs. An entry of `open` holds the file itself, as on Linux. */
class Shared extends Descriptors {
  constructor(store) { super(); this.store = store; this.numbers = new Map(); }
  inode(it) { if (!this.numbers.has(it)) this.numbers.set(it, this.numbers.size + 2); return this.numbers.get(it); }
  resolve(at, path) {
    if (path.startsWith("/") || at === -100) return super.resolve(at, path);
    const entry = this.open.get(at);
    return entry && folder(entry.it) ? this.store.parts(`${entry.name}/${path}`).join("/") : null;
  }
  openAt(at, path, flags) {
    if (path === "") return E.ENOENT;
    const name = this.resolve(at, path), writes = (flags & 3) !== 0;
    if (name === null) return E.EBADF;
    let it = this.store.find(name);
    if (folder(it)) { if (writes) return E.EISDIR; }
    else if (flags & 0o200000) return it ? E.ENOTDIR : E.ENOENT;
    else if (!it) {
      const [parent, last] = this.store.place(name);
      if (!(flags & 0o100) || !folder(parent)) return E.ENOENT;
      parent.set(last, (it = { data: new Uint8Array(), size: 0 }));
    } else if (flags & 0o100 && flags & 0o200) return E.EEXIST;
    else if (writes && !it.data) return E.EROFS;
    else if (flags & 0o1000 && writes) { it.data = new Uint8Array(); it.size = 0; }
    const fd = this.lowest();
    this.open.set(fd, { it, name, position: 0, flags });
    return BigInt(fd);
  }
  close(fd) { return this.open.delete(fd) ? 0n : E.EBADF; }
  read(fd, target, offset = null) {
    const entry = this.open.get(fd);
    if (!entry || (entry.flags & 3) === 1) return E.EBADF;
    if (folder(entry.it)) return E.EISDIR;
    const { it } = entry, from = offset ?? entry.position;
    if (from < 0) return E.EINVAL;
    const count = Math.max(0, Math.min(target.length, it.size - from));
    if (count) { const to = target.subarray(0, count); if (it.data) to.set(it.data.subarray(from, from + count)); else it.copy(to, from); }
    if (offset === null) entry.position += count;
    return BigInt(count);
  }
  write(fd, source, offset = null) {
    const entry = this.open.get(fd);
    if (!entry || (entry.flags & 3) === 0 || folder(entry.it)) return E.EBADF;
    const { it } = entry, from = offset ?? (entry.flags & 0o2000 ? it.size : entry.position), end = from + source.length;
    if (from < 0) return E.EINVAL;
    if (end > it.data.length) {
      const data = new Uint8Array(Math.max(end, Math.min(it.data.length * 2, it.data.length + 2 ** 26)));
      data.set(it.data.subarray(0, it.size));
      it.data = data;
    }
    it.data.set(source, from);
    it.size = Math.max(it.size, end);
    if (offset === null) entry.position = end;
    return BigInt(source.length);
  }
  seek(fd, offset, whence) {
    const entry = this.open.get(fd);
    if (!entry) return E.EBADF;
    const to = [0, entry.position, folder(entry.it) ? 0 : entry.it.size][whence] + offset;
    if (!(to >= 0)) return E.EINVAL;
    entry.position = to; entry.listing = null;
    return BigInt(to);
  }
  truncate(fd, size) {
    const entry = this.open.get(fd);
    if (!entry || folder(entry.it)) return E.EBADF;
    const data = new Uint8Array(size);
    data.set(entry.it.data.subarray(0, Math.min(size, entry.it.size)));
    entry.it.data = data; entry.it.size = size;
    return 0n;
  }
  describe(it) {
    if (it === undefined || it === null) return null;
    return folder(it) ? { mode: 0o040755, size: 0, inode: this.inode(it) } : { mode: 0o100644, size: it.size, inode: this.inode(it) };
  }
  describeOpen(fd) { return this.describe(this.open.get(fd)?.it); }
  describeAt(at, path) {
    if (path === "") return at === -100 ? null : this.describeOpen(at);
    const name = this.resolve(at, path);
    return name === null ? null : this.describe(this.store.find(name));
  }
  entries(fd, target) {
    const entry = this.open.get(fd);
    if (!entry) return E.EBADF;
    if (!folder(entry.it)) return E.ENOTDIR;
    entry.listing ??= [[".", entry.it], ["..", entry.it], ...[...entry.it].sort((a, b) => (a[0] < b[0] ? -1 : 1))];
    const data = new DataView(target.buffer, target.byteOffset, target.length);
    let used = 0;
    for (; entry.position < entry.listing.length; entry.position++) {
      const [name, it] = entry.listing[entry.position], text = new TextEncoder().encode(name), size = (19 + text.length + 1 + 7) & ~7;
      if (used + size > target.length) { if (!used) return E.EINVAL; break; }
      target.fill(0, used, used + size);
      data.setBigUint64(used, BigInt(this.inode(it)), true);
      data.setBigInt64(used + 8, BigInt(entry.position + 1), true);
      data.setUint16(used + 16, size, true);
      data.setUint8(used + 18, folder(it) ? 4 : 8);
      target.set(text, used + 19);
      used += size;
    }
    return BigInt(used);
  }
  makeFolder(at, path) {
    const name = this.resolve(at, path);
    if (path === "" || name === null) return E.ENOENT;
    const [parent, last] = this.store.place(name);
    if (last === undefined || (folder(parent) && parent.has(last))) return E.EEXIST;
    if (!folder(parent)) return E.ENOENT;
    parent.set(last, new Map());
    return 0n;
  }
  remove(at, path, wantsFolder) {
    const name = this.resolve(at, path);
    const [parent, last] = path === "" || name === null ? [] : this.store.place(name);
    const it = folder(parent) ? parent.get(last) : undefined;
    if (!it) return E.ENOENT;
    if (folder(it) !== wantsFolder) return wantsFolder ? E.ENOTDIR : E.EISDIR;
    if (wantsFolder && it.size) return -39n;
    parent.delete(last);
    return 0n;
  }
  rename(fromAt, from, toAt, to) {
    const [source, target] = [this.resolve(fromAt, from), this.resolve(toAt, to)];
    if (!source || !target) return E.ENOENT;
    const [[parent, last], [other, next]] = [this.store.place(source), this.store.place(target)];
    const it = folder(parent) ? parent.get(last) : undefined;
    if (!it || !folder(other)) return E.ENOENT;
    if (folder(it) || folder(other.get(next))) return E.EISDIR;
    parent.delete(last);
    other.set(next, it);
    return 0n;
  }
}

/**
 * `modules` has the compiled `compiler`, `glue` and `antt`. `args` are what follows `rattle`, `files` holds what they
 * name, and gets what the step writes. `anttEnv` sets AnTT's limits, ANTT_WASM_STACK, ANTT_WASM_MEMORY and ANTT_WASM_SEGMENT.
 *
 * `long` is for Node: results of AnTT's from that many bytes stay out of the compiler's memory (long-results.mjs).
 *
 * Gives { status, reason, text, ... }. Only status 0 with reason "returned" means that the step passed.
 */
export async function step(modules, { args, files, anttEnv = {}, ownStack = true, pages = 4096, long = null }) {
  const began = performance.now(), output = { out: "", err: "" };
  const antt = anttHost({ files, env: anttEnv, ownStack, say: (it) => { output.err += it; } });
  const anttHalf = await WebAssembly.instantiate(modules.antt, { host: antt.imports });
  antt.bind(anttHalf);

  const memory = newMemory([pages, 1]);
  const joint = await WebAssembly.instantiate(modules.glue, { rattle: { memory }, antt: anttHalf.exports });
  const decoder = { out: new TextDecoder(), err: new TextDecoder() };
  const say = (to) => (bytes) => { output[to] += decoder[to].decode(bytes, { stream: true }); };
  const nanos = (ms) => BigInt(Math.round(ms * 1e6));
  const host = createHost({
    stdout: say("out"), stderr: say("err"), read: () => new Uint8Array(), waitInput: () => false, pending: () => 0, size: () => null, sleep() {},
    realtime: () => nanos(Date.now()), monotonic: () => nanos(performance.now()),
    random: (to) => { for (let k = 0; k < to.length; k += 65536) to.set(crypto.getRandomValues(new Uint8Array(Math.min(65536, to.length - k))), k); },
  }, { args: ["rattle", ...args], env: {}, memory, fileSystem: new Shared(files) });
  let compiler;
  const kept = long === null ? null : keepLong(long, { antt: anttHalf.exports, joint: joint.exports, memory, compiler: () => compiler.exports });
  compiler = await WebAssembly.instantiate(modules.compiler, { ...host.imports(modules.compiler), foreign: kept?.functions ?? joint.exports });
  joint.exports.map.set(0, compiler.exports.rattle_map);
  joint.exports.start();

  // Every call between the halves is from WebAssembly to WebAssembly, so both run on the one stack that `promising`
  // makes, of about 1 MB in Chrome. A worker's own has half of that. Node's main thread can have far more.
  const main = ownStack && WebAssembly.promising ? WebAssembly.promising(compiler.exports._start) : compiler.exports._start;
  host.bind(compiler);
  let outcome;
  try { outcome = { status: (await Promise.race([main(), antt.failed])) & 0xff, reason: "returned" }; } catch (error) { outcome = stopped(error); }
  return { ...outcome, long: kept?.any() ? kept.parts : null, text: output.err + output.out, ms: performance.now() - began,
    compilerBytes: memory.buffer.byteLength, anttBytes: anttHalf.exports.memory.buffer.byteLength };
}
