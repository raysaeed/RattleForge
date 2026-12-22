// Written for RattleForge. See RATTLEFORGE-CHANGES.md.

mod support;

use base::ItemId;
use mir::{FunctionRef, List, Statement};
use rattle_wasm::compiler::{Compiler, Options};
use std::process::Command;
use support::*;

/// A program that returns what the shim `rattle_shim_scale` gives for (7, 2^32 + 6).
fn calls_a_shim() -> Case {
    let mut case = Case::new("calls_a_shim");
    let callee = FunctionRef::Function(ItemId::root("extern").child("outside::scale::adapter"), List::empty());
    let arguments = [c(U32, 7), c(U64, (1 << 32) + 6)];
    let mut main = Fun::new(&[], U8, &[U8]);
    main.body.push(&Statement::Call(0, callee, List::new(&arguments)));
    main.body.push(&Statement::Return(l(0)));
    case.add("main", main);
    case
}

#[test]
fn a_shim_is_an_import() {
    let mut case = calls_a_shim();
    case.program.add_shim("outside::scale::adapter", "rattle_shim_scale");
    let mut compiler = Compiler::new(&case.program, Options::new());
    let output = compiler.build(case.id("main")).unwrap();
    let report = rattle_wasm::report::summary(&compiler, &output);
    assert!(report.contains("foreign.rattle_shim_scale (2 arguments)"), "{report}");
    assert!(report.contains("statements compiled to traps: 0"), "{report}");

    let path = std::env::temp_dir().join(format!("rattle-wasm-shim-{}.wasm", std::process::id()));
    std::fs::write(&path, &output.wasm).unwrap();
    let script = "const m = new WebAssembly.Module(require('fs').readFileSync(process.argv[1]));
        const seen = [], give = (...args) => { seen.push(...args.map(String)); return 42; };
        const none = () => { throw new Error('called'); };
        const it = new WebAssembly.Instance(m, { rattle: { abort: none, trap: none, remainder: none }, foreign: { rattle_shim_scale: give } });
        console.log(it.exports._start(), seen.join(' '));";
    let ran = Command::new("node").args(["-e", script]).arg(&path).output().unwrap();
    std::fs::remove_file(&path).unwrap();
    assert_eq!(String::from_utf8_lossy(&ran.stdout), "42 7 4294967302\n", "{}", String::from_utf8_lossy(&ran.stderr));
}

#[test]
fn an_unknown_adapter_is_a_trap() {
    let outcome = calls_a_shim().run();
    assert_eq!(outcome.status, 133);
    assert!(outcome.report.contains("statements compiled to traps: 1"), "{}", outcome.report);
}
