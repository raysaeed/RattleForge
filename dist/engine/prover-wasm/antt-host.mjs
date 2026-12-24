// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// The `host` imports of tools/wasm64/host64.mjs, for a module whose functions are called from outside, one at a time.
// `run` there makes them for a program that runs once from start to end. Apart from that they are the same.

const NOT_FOUND = -1, EXISTS = -2, IS_DIR = -3, NOT_DIR = -4, NOT_EMPTY = -5, NO_ROOM = -9, READ_ONLY = -10;
const READ = 1, WRITE = 2, TRUNCATE = 8, CREATE = 16, CREATE_NEW = 32;

/** A number for a file or a folder, which no other has had. */
let last = 0;
const numbers = new WeakMap();
const number = (it) => { if (!numbers.has(it)) numbers.set(it, ++last); return numbers.get(it); };

/**
 * Gives { imports, bind, failed }; call `bind` with the instance before any of its functions. `say` gets what AnTT prints.
 *
 * With `ownStack` and ANTT_WASM_SEGMENT, a check that nests deep goes on with fresh stacks, as in host64.mjs. `failed`
 * is then a promise that rejects when one of them fails: race it with the run, since nothing that waits for it goes on.
 */
export function anttHost({ files, env, say, ownStack = false }) {
  let memory, table, fail;
  const failed = new Promise((_, no) => { fail = no; });
  failed.catch(() => {});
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
  const decoders = { 1: new TextDecoder(), 2: new TextDecoder() };

  const imports = {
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
    args: (buf, cap) => write(strings([]), buf, cap),
    vars: (buf, cap) => write(strings(Object.entries(env).map(([k, v]) => `${k}=${v}`)), buf, cap),
    clock: (wall) => BigInt(Math.round((wall ? Date.now() : performance.now()) * 1e6)),
    output(fd, buf, len) {
      const it = decoders[fd].decode(view(buf, len), { stream: true });
      say(it);
    },
    exit(code) { throw new Error(`AnTT ended with exit code ${code}`); },
    on_new_stack: ownStack && WebAssembly.promising
      ? new WebAssembly.Suspending((call, data) => new Promise((back) => { WebAssembly.promising(table.get(call))(data).then(back, fail); }))
      : () => { throw new Error("no fresh stack without `ownStack` and JavaScript Promise Integration"); },
  };
  return { imports, failed, bind(instance) { memory = instance.exports.memory; table = instance.exports.__indirect_function_table; } };
}
