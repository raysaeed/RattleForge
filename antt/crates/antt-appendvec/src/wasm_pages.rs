// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Written for RattleForge's WebAssembly build of antt. Included by path (`#[path]`) into
// antt-appendvec's reserve.rs, antt-values' raw.rs and antt-judge's raw.rs, on WebAssembly only, so
// that the three keep one copy of it without depending on each other.

//! Large zeroed regions of WebAssembly linear memory that are committed only when touched.
//!
//! On Linux antt reserves address space with `mmap` and the kernel backs a page only when it is
//! first written. WebAssembly has no `mmap`; the allocator's `alloc_zeroed` (wasi-libc's
//! `calloc`) writes zeros over the whole block, so every byte of a large reservation is backed
//! at once. Pages that `memory.grow` adds are zero by the WebAssembly specification, and
//! engines (Wasmtime, V8, SpiderMonkey, JavaScriptCore) back them lazily, as `mmap` does. So
//! regions of [`BIG`] bytes or more are taken here, straight from `memory.grow`.
//!
//! Linear memory never shrinks, so a region that is given back is kept on a list and handed out
//! again, zeroed, for a request of exactly its size (antt's sizes are powers of two, and the same
//! ones recur). Other code also grows memory (the allocator does); regions taken here are never
//! touched by it, as `memory.grow` gives each caller pages that no one else has.

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32 as arch;
#[cfg(target_arch = "wasm64")]
use core::arch::wasm64 as arch;
use std::sync::Mutex;

/// The size of a WebAssembly page.
const PAGE: usize = 1 << 16;

/// Requests of this size or more come from `memory.grow`; smaller ones from the allocator.
pub const BIG: usize = 1 << 20;

/// Regions that were given back: their addresses and sizes.
static FREE: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());

/// The default budget of linear memory that antt plans for, when `ANTT_WASM_MEMORY` is not set.
pub const DEFAULT_BUDGET: usize = 512 << 20;

/// The bytes of linear memory that antt plans for: `ANTT_WASM_MEMORY` (bytes, or a number with
/// `K`, `M` or `G`), else [`DEFAULT_BUDGET`]. It is read once. Tables are sized from it, as they
/// are from `ulimit -v` on Linux; it is a plan, not a limit that is enforced.
pub fn budget() -> usize {
    static BUDGET: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *BUDGET.get_or_init(|| {
        let Ok(text) = std::env::var("ANTT_WASM_MEMORY") else {
            return DEFAULT_BUDGET;
        };
        let text = text.trim();
        let (digits, shift) = match text.as_bytes().last() {
            Some(b'k' | b'K') => (&text[..text.len() - 1], 10),
            Some(b'm' | b'M') => (&text[..text.len() - 1], 20),
            Some(b'g' | b'G') => (&text[..text.len() - 1], 30),
            _ => (text, 0),
        };
        let parsed = digits.parse::<u64>().ok().and_then(|n| n.checked_shl(shift));
        // (at least 64 MiB, at most what a WebAssembly engine lets a memory have: 4 GiB, or 16 GiB at 64 bits)
        let most = (usize::MAX as u64).min(16 << 30);
        parsed.map_or(DEFAULT_BUDGET, |n| n.clamp(64 << 20, most) as usize)
    })
}

/// `bytes` zeroed bytes at an address that is a multiple of 64 KiB, or `None` if linear memory
/// cannot grow by so much.
pub fn take(bytes: usize) -> Option<*mut u8> {
    let bytes = bytes.max(1).checked_next_multiple_of(PAGE)?;
    let again = {
        let mut free = FREE.lock().unwrap_or_else(|e| e.into_inner());
        (free.iter().position(|&(_, len)| len == bytes)).map(|i| free.swap_remove(i).0)
    };
    if let Some(at) = again {
        let p = std::ptr::with_exposed_provenance_mut::<u8>(at);
        // SAFETY: the region is `bytes` long, was taken here, and was given back by its owner.
        unsafe { p.write_bytes(0, bytes) };
        return Some(p);
    }
    let first = arch::memory_grow(0, bytes / PAGE);
    (first != usize::MAX).then(|| std::ptr::with_exposed_provenance_mut(first * PAGE))
}

/// Gives back a region that [`take`] gave for `bytes`.
///
/// # Safety
/// `p` came from `take(bytes)`, and no one uses the region any more.
pub unsafe fn give(p: *mut u8, bytes: usize) {
    let Some(bytes) = bytes.max(1).checked_next_multiple_of(PAGE) else {
        return;
    };
    let mut free = FREE.lock().unwrap_or_else(|e| e.into_inner());
    free.push((p.expose_provenance(), bytes));
}
