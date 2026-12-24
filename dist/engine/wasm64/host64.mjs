// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// The host of a 64-bit WebAssembly build of AnTT: an in-memory file system, clocks and output.
// The other half is the `host` module that tools/wasm64/std.patch adds to Rust's standard library.
// It runs in Node and in a browser's Worker.

const NOT_FOUND = -1, EXISTS = -2, IS_DIR = -3, NOT_DIR = -4, NOT_EMPTY = -5, NO_ROOM = -9, READ_ONLY = -10;
const READ = 1, WRITE = 2, TRUNCATE = 8, CREATE = 16, CREATE_NEW = 32;

export class Exit extends Error {
  constructor(code) { super(`exit ${code}`); this.code = code; }
}

/** A number for a file or a folder, which no other has had. */
let last = 0;
const numbers = new WeakMap();
const number = (it) => { if (!numbers.has(it)) numbers.set(it, ++last); return numbers.get(it); };

const whole = (file) => file.data ? file.data.subarray(0, file.size) : file.piece(0, file.size);

/** Pages of a source that were read last are kept, and `pages` counts those that were ever read. */
const PAGE = 2 ** 16, KEPT = 256;
function source({ size, read, readInto }) {
  const kept = new Map(), pages = new Set();
  const page = (k) => {
    let it = kept.get(k);
    if (it) kept.delete(k); else { it = read(k * PAGE, Math.min(PAGE, size - k * PAGE)); pages.add(k); }
    kept.set(k, it);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value);
    return it;
  };
  return {
    size, pages,
    piece(from, count) {
      const first = Math.floor(from / PAGE), end = from + count;
      if (end <= (first + 1) * PAGE) return page(first).subarray(from - first * PAGE, end - first * PAGE);
      for (let k = first; k * PAGE < end; k++) pages.add(k);
      return read(from, count);
    },
    /** The same, without a copy of its own where it is long. */
    copy(to, from) {
      if (!readInto || to.length <= PAGE) return to.set(this.piece(from, to.length));
      for (let k = Math.floor(from / PAGE); k * PAGE < from + to.length; k++) pages.add(k);
      readInto(to, from);
    },
  };
}

/**
 * Files by path, without a leading slash. A file is { data: Uint8Array, size }; data may be longer than size.
 * Or it is a source, { size, read(from, count), readInto?(to, from) }, which is only read, a piece at a time, and never held whole.
 */
export class Files {
  constructor() { this.root = new Map(); }
  parts(path) {
    const out = [];
    for (const it of path.split("/")) {
      if (it === "" || it === ".") continue;
      if (it === "..") out.pop(); else out.push(it);
    }
    return out;
  }
  find(path) {
    let node = this.root;
    for (const it of this.parts(path)) {
      if (!(node instanceof Map)) return undefined;
      node = node.get(it);
      if (node === undefined) return undefined;
    }
    return node;
  }
  /** The folder of a path, and its last name. */
  place(path) {
    const parts = this.parts(path), name = parts.pop();
    return [this.find(parts.join("/")), name];
  }
  mkdirs(path) {
    let node = this.root;
    for (const it of this.parts(path)) {
      if (!node.has(it)) node.set(it, new Map());
      node = node.get(it);
    }
    return node;
  }
  /** Takes the bytes as they are, not a copy, or a source. */
  put(path, it) {
    const parts = this.parts(path), name = parts.pop();
    this.mkdirs(parts.join("/")).set(name, it.read ? source(it) : { data: it, size: it.length });
  }
  read(path) {
    const file = this.find(path);
    return file && !(file instanceof Map) ? whole(file) : null;
  }
  /** How much of the sources was read, in whole pages, and how much there is. */
  readOf(node = this.root) {
    let [read, size] = [0, 0];
    for (const it of node.values()) {
      if (it instanceof Map) { const below = this.readOf(it); read += below[0]; size += below[1]; }
      else if (it.pages) { size += it.size; for (const k of it.pages) read += Math.min(PAGE, it.size - k * PAGE); }
    }
    return [read, size];
  }
  /** All files below a folder, as [path, bytes]. */
  *walk(path) {
    const node = this.find(path);
    if (!(node instanceof Map)) return;
    for (const [name, child] of node) {
      const at = `${path}/${name}`;
      if (child instanceof Map) yield* this.walk(at); else yield [at, whole(child)];
    }
  }
}

/**
 * Runs one command of the module. Gives { code, out, err, memoryBytes, ms }; a trap is thrown.
 *
 * Chrome gives a Worker about half of the stack that a page has. A call that may wait (JavaScript Promise Integration)
 * runs on a stack of its own, which is as large as a page's, so that is used where there is one.
 *
 * With ANTT_WASM_SEGMENT, a check that nests deeper than one such stack holds goes on with a fresh one (wasm_stack.rs of
 * antt-appendvec), and `stacks` counts those. Where one of them fails, the whole run ends there: nothing that waits for
 * it goes on.
 */
export async function run(module, { args, env, files, log, ownStack = true }) {
  let memory, table, fail, stacks = 0;
  const n = (it) => Number(BigInt.asUintN(64, it));
  const view = (at, len) => new Uint8Array(memory.buffer, n(at), n(len));
  const text = (at, len) => new TextDecoder().decode(view(at, len));
  const write = (bytes, buf, cap) => {
    if (n(cap) >= bytes.length && bytes.length > 0) view(buf, BigInt(bytes.length)).set(bytes);
    return BigInt(bytes.length);
  };
  const strings = (all) => new TextEncoder().encode(all.map((it) => `${it}\0`).join(""));
  const open = [];
  const tell = (it, of) => {
    const dir = it instanceof Map, to = new DataView(memory.buffer);
    to.setBigUint64(n(of), BigInt(dir ? 0 : it.size), true);
    to.setBigUint64(n(of) + 8, BigInt(number(it)), true);
    return dir ? 2 : 1;
  };
  const out = { 1: [], 2: [] };
  const decoders = { 1: new TextDecoder(), 2: new TextDecoder() };

  const deep = ownStack && !!WebAssembly.promising;
  const host = {
    open(path, len, flags) {
      const p = text(path, len);
      let file = files.find(p);
      if (file instanceof Map && flags & ~READ) return IS_DIR; // (one that is only held open may be a folder)
      if (file && flags & CREATE_NEW) return EXISTS;
      if (!file) {
        if (!(flags & (CREATE | CREATE_NEW))) return NOT_FOUND;
        const [folder, name] = files.place(p);
        if (!folder) return NOT_FOUND;
        if (!(folder instanceof Map)) return NOT_DIR;
        folder.set(name, (file = { data: new Uint8Array(), size: 0 }));
      } else if (flags & WRITE && !file.data) return READ_ONLY;
      else if (flags & TRUNCATE) { file.data = new Uint8Array(); file.size = 0; }
      open.push(file);
      return open.length - 1;
    },
    close(fd) { open[fd] = undefined; },
    pread(fd, buf, len, at) {
      const file = open[fd];
      if (file instanceof Map) return BigInt(IS_DIR);
      const from = n(at), count = Math.max(0, Math.min(n(len), file.size - from));
      if (count > 0) {
        const to = view(buf, BigInt(count));
        if (file.data) to.set(file.data.subarray(from, from + count)); else file.copy(to, from);
      }
      return BigInt(count);
    },
    pwrite(fd, buf, len, at) {
      const file = open[fd], from = n(at), end = from + n(len);
      if (end > file.data.length) {
        try {
          const data = new Uint8Array(Math.max(end, Math.min(file.data.length * 2, file.data.length + 2 ** 28)));
          data.set(file.data.subarray(0, file.size));
          file.data = data;
        } catch { return BigInt(NO_ROOM); }
      }
      file.data.set(view(buf, len), from);
      file.size = Math.max(file.size, end);
      return len;
    },
    size: (fd) => BigInt(open[fd] instanceof Map ? 0 : open[fd].size),
    resize(fd, size) {
      const file = open[fd], to = n(size);
      if (to > file.data.length) { const data = new Uint8Array(to); data.set(file.data.subarray(0, file.size)); file.data = data; }
      else if (to < file.size) file.data.fill(0, to, file.size);
      file.size = to;
      return 0;
    },
    stat(path, len, of) {
      const it = files.find(text(path, len));
      return it ? tell(it, of) : NOT_FOUND;
    },
    fstat: (fd, of) => tell(open[fd], of),
    readdir(path, len, buf, cap) {
      const it = files.find(text(path, len));
      if (!it) return BigInt(NOT_FOUND);
      if (!(it instanceof Map)) return BigInt(NOT_DIR);
      return write(strings([...it].map(([name, child]) => (child instanceof Map ? "\x02" : "\x01") + name)), buf, cap);
    },
    mkdir(path, len) {
      const [folder, name] = files.place(text(path, len));
      if (!folder) return NOT_FOUND;
      if (!(folder instanceof Map)) return NOT_DIR;
      if (name === undefined || folder.has(name)) return EXISTS;
      folder.set(name, new Map());
      return 0;
    },
    unlink(path, len) {
      const [folder, name] = files.place(text(path, len));
      const it = folder instanceof Map ? folder.get(name) : undefined;
      if (!it) return NOT_FOUND;
      if (it instanceof Map) return IS_DIR;
      folder.delete(name);
      return 0;
    },
    rmdir(path, len) {
      const [folder, name] = files.place(text(path, len));
      const it = folder instanceof Map ? folder.get(name) : undefined;
      if (!it) return NOT_FOUND;
      if (!(it instanceof Map)) return NOT_DIR;
      if (it.size) return NOT_EMPTY;
      folder.delete(name);
      return 0;
    },
    rename(from, len, to, toLen) {
      const [folder, name] = files.place(text(from, len)), [other, next] = files.place(text(to, toLen));
      const it = folder instanceof Map ? folder.get(name) : undefined;
      if (!it || !(other instanceof Map)) return NOT_FOUND;
      const old = other.get(next);
      if (old === it) return 0;
      if (old instanceof Map && (!(it instanceof Map) || old.size)) return it instanceof Map ? NOT_EMPTY : IS_DIR;
      if (old && !(old instanceof Map) && it instanceof Map) return NOT_DIR;
      folder.delete(name);
      other.set(next, it);
      return 0;
    },
    args: (buf, cap) => write(strings(args), buf, cap),
    vars: (buf, cap) => write(strings(Object.entries(env).map(([k, v]) => `${k}=${v}`)), buf, cap),
    clock: (wall) => BigInt(Math.round((wall ? Date.now() : performance.now()) * 1e6)),
    output(fd, buf, len) {
      const it = decoders[fd].decode(view(buf, len), { stream: true });
      out[fd].push(it);
      log?.(fd, it);
    },
    exit(code) { throw new Exit(code); },
    on_new_stack: deep
      ? new WebAssembly.Suspending((call, data) => new Promise((back) => {
        stacks++;
        WebAssembly.promising(table.get(call))(data).then(back, fail);
      }))
      : () => { throw new Error("no fresh stack without `ownStack` and JavaScript Promise Integration"); },
  };

  const instance = await WebAssembly.instantiate(module, { host });
  memory = instance.exports.memory;
  table = instance.exports.__indirect_function_table;
  const failed = new Promise((_, no) => { fail = no; });
  failed.catch(() => {});
  const start = performance.now();
  let code;
  try {
    // A worker's stack is about half a megabyte. A call through `promising` gets one of its own, of about 1 MB.
    // Node's main thread can have far more (--stack-size), so there the call stays on it.
    const main = deep ? WebAssembly.promising(instance.exports.main) : instance.exports.main;
    code = await Promise.race([main(0, 0n), failed]);
  } catch (e) {
    if (!(e instanceof Exit)) { e.memoryBytes = memory.buffer.byteLength; e.stderr = out[2].join(""); throw e; }
    code = e.code;
  }
  return { code, out: out[1].join(""), err: out[2].join(""), memoryBytes: memory.buffer.byteLength, stacks, ms: performance.now() - start };
}
