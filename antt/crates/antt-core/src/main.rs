// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified for RattleForge in December 2026: see RATTLEFORGE-CHANGES.md.

#![forbid(unsafe_code)]

#[cfg(not(target_family = "wasm"))]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    antt_core::run(&[])
}
