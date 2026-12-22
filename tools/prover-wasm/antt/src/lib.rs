// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

//! What the compiler's half calls: the shims that `rattle shims` writes, as in upstream's bootstrap/image.
//! `../glue.mjs` copies what they read from the compiler's memory to this module's, and needs room for it.

#[path = "antt.shims"]
mod shims;

/// Room for `size` bytes, aligned to 16. It is kept until `prover_give` takes it back.
#[unsafe(no_mangle)]
pub extern "C" fn prover_take(size: usize) -> *mut u128 {
    Box::leak(vec![0u128; size.div_ceil(16)].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `at` has to come from `prover_take` with the same `size`, and only once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn prover_give(at: *mut u128, size: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, size.div_ceil(16))) });
}
