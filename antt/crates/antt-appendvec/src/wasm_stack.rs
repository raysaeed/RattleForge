// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Included by path (`#[path]`) into antt-values' raw.rs and antt-judge's raw.rs, as wasm_pages.rs is.

//! Deep recursion where the engine's call stack is small.
//!
//! A page's engine gives a WebAssembly call about 1 MB of stack, and no module can ask for more. But an engine with
//! JavaScript Promise Integration gives each call through `WebAssembly.promising` a stack of its own. So when a
//! recursion has used up its share of one stack, [`deeper`] has the host run the rest of it on a fresh one, and waits.
//! It changes where frames lie, and nothing about what is computed: the same function runs once, with the same
//! arguments, and its result or its panic comes back.
//!
//! A module can't see how full the engine's stack is. So each call says about how much a level of its recursion takes.
//! A host switches this on with `ANTT_WASM_SEGMENT` (bytes, or a number with `K`), the share after which a stack is left.

/// Calls `f`, which goes one level deeper and takes about `cost` bytes of the engine's stack.
#[cfg(not(target_arch = "wasm64"))]
#[inline(always)]
pub fn deeper<T>(_cost: usize, f: impl FnOnce() -> T) -> T {
    f()
}

#[cfg(target_arch = "wasm64")]
pub use on::deeper;

#[cfg(target_arch = "wasm64")]
mod on {
    use std::cell::Cell;
    use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};

    #[link(wasm_import_module = "host")]
    unsafe extern "C" {
        /// Has `call(data)` run on a stack of its own, and returns when it has.
        fn on_new_stack(call: extern "C" fn(*mut u8), data: *mut u8);
    }

    thread_local! {
        /// What the recursion has used of this stack.
        static USED: Cell<usize> = const { Cell::new(0) };
        static SHARE: usize = share();
    }

    fn share() -> usize {
        let asked = std::env::var("ANTT_WASM_SEGMENT").ok().and_then(|it| {
            match it.trim().strip_suffix(['k', 'K']) {
                Some(it) => it.parse::<usize>().ok()?.checked_mul(1 << 10),
                None => it.trim().parse().ok(),
            }
        });
        asked.unwrap_or(usize::MAX)
    }

    /// Puts back what was used, also when a panic passes.
    struct Back(usize);

    impl Drop for Back {
        fn drop(&mut self) {
            USED.set(self.0);
        }
    }

    #[inline]
    pub fn deeper<T>(cost: usize, f: impl FnOnce() -> T) -> T {
        let _back = Back(USED.get());
        let used = USED.get().saturating_add(cost);
        if used > SHARE.with(|it| *it) {
            USED.set(cost);
            return elsewhere(f);
        }
        USED.set(used);
        f()
    }

    #[cold]
    #[inline(never)]
    fn elsewhere<T, F: FnOnce() -> T>(f: F) -> T {
        struct Task<T, F> {
            f: Option<F>,
            done: Option<std::thread::Result<T>>,
        }
        extern "C" fn call<T, F: FnOnce() -> T>(data: *mut u8) {
            // SAFETY: `data` is the `Task` below, which nothing else touches until this returns.
            let task = unsafe { &mut *data.cast::<Task<T, F>>() };
            if let Some(f) = task.f.take() {
                task.done = Some(catch_unwind(AssertUnwindSafe(f)));
            }
        }
        let mut task = Task {
            f: Some(f),
            done: None,
        };
        // SAFETY: the host calls `call` with `task`'s address before this returns, and at no other time.
        unsafe { on_new_stack(call::<T, F>, (&raw mut task).cast()) };
        match task.done {
            Some(Ok(it)) => it,
            Some(Err(panic)) => resume_unwind(panic),
            None => panic!("the host did not run what it was given"),
        }
    }
}
