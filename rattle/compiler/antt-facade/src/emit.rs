// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

//! Lossless recording and replay of [`Project`] proof obligations when `RATTLE_EMIT_ANTT` is set.
//!
//! When `RATTLE_EMIT_ANTT` is unset or empty, [`Project::default`] leaves recording disabled
//! (`None`) so normal compiler runs allocate nothing extra and produce byte-for-byte identical
//! outputs.

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::io::BufRead as _;
use std::io::BufReader;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::Path as FsPath;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;

use antt_text::hash::Sha256;

use crate::import_line;
use crate::import_line::Brings;
use crate::import_line::Line;
use crate::imports::Imports;
use crate::levels::Level;
use crate::levels::Levels;
use crate::levels::Parameter;
use crate::levels::Signature;
use crate::library::File;
use crate::library::Files;
use crate::module::Module;
use crate::packed::Packed;
use crate::project::Path;
use crate::project::Project;
use crate::records::records_length;
use crate::report::Report;
use crate::term::Fields;
use crate::term::Snippet;
use crate::term::Term;

const MAGIC: &[u8; 6] = b"RPRJ\x00\x01";

const OP_ADD_FOLDER: u8 = 0;
const OP_HOLD_FOLDER: u8 = 1;
const OP_CHECK_WHOLE: u8 = 2;
const OP_ACCEPT_AXIOM: u8 = 3;
const OP_ADD_CACHE: u8 = 4;
const OP_ADD_INTERFACE: u8 = 5;
const OP_ADD_STORED_INTERFACE: u8 = 6;
const OP_ADD_FILES: u8 = 7;
const OP_REDIRECT: u8 = 8;
const OP_NUMBER_GREATER_LEVEL_BY: u8 = 9;
const OP_TYPE_BY: u8 = 10;
const OP_ADD_MODULE: u8 = 11;
const OP_EXPORT: u8 = 12;
const OP_REPORT_ALONE: u8 = 13;
const OP_MARK_INDIRECT: u8 = 14;
const OP_COMPUTE: u8 = 15;

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Returns the target directory from `RATTLE_EMIT_ANTT`, or `None` when emission is disabled.
pub(crate) fn emit_dir() -> Option<PathBuf> {
    let value = std::env::var_os("RATTLE_EMIT_ANTT")?;
    if value.is_empty() {
        return None;
    }
    Some(PathBuf::from(value))
}

/// Lowercase hexadecimal SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes).0;
    let mut out = String::with_capacity(64);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for byte in digest {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub(crate) struct Recorder {
    dir: PathBuf,
    ops: Vec<u8>,
    op_count: u32,
    folders: Vec<String>,
    input_interfaces: Vec<InterfaceMeta>,
    file_libraries: Vec<(String, usize, usize)>,
    author_files: Vec<(String, String, String)>,
    generated_modules: Vec<(String, usize)>,
    exports: Vec<String>,
    computed: Vec<(String, String)>,
    axioms: Vec<String>,
    check_whole: Vec<String>,
    uses_cache: bool,
    errors: Vec<String>,
}

struct InterfaceMeta {
    kind: &'static str,
    sha256: String,
    bytes: u64,
    is_shared: bool,
    is_passed_on: bool,
}

pub(crate) struct Emitted {
    manifest_path: PathBuf,
    rproj_name: String,
    label: String,
    folders: Vec<String>,
    input_interfaces: Vec<InterfaceMeta>,
    file_libraries: Vec<(String, usize, usize)>,
    generated_modules: Vec<(String, usize)>,
    exports: Vec<String>,
    computed: Vec<(String, String)>,
    axioms: Vec<String>,
    check_whole: Vec<String>,
    uses_cache: bool,
    emit_errors: Vec<String>,
}

impl Recorder {
    pub(crate) fn new(dir: PathBuf) -> Recorder {
        Recorder {
            dir,
            ops: Vec::new(),
            op_count: 0,
            folders: Vec::new(),
            input_interfaces: Vec::new(),
            file_libraries: Vec::new(),
            author_files: Vec::new(),
            generated_modules: Vec::new(),
            exports: Vec::new(),
            computed: Vec::new(),
            axioms: Vec::new(),
            check_whole: Vec::new(),
            uses_cache: false,
            errors: Vec::new(),
        }
    }

    pub(crate) fn record_add_folder(&mut self, name: &str, folder: &str) {
        self.op_count += 1;
        self.ops.push(OP_ADD_FOLDER);
        write_str(&mut self.ops, name);
        write_str(&mut self.ops, folder);
        self.folders.push(name.to_string());
        let dst = self.dir.join("folders").join(name);
        if let Err(err) = copy_antt_dir(FsPath::new(folder), &dst) {
            self.errors
                .push(format!("copy folder `{name}` from `{folder}`: {err}"));
        }
    }

    pub(crate) fn record_hold_folder(&mut self, name: &str, paths: &str, bytes: &[u8]) {
        self.op_count += 1;
        self.ops.push(OP_HOLD_FOLDER);
        write_str(&mut self.ops, name);
        write_str(&mut self.ops, paths);
        write_bytes(&mut self.ops, bytes);
    }

    pub(crate) fn record_check_whole(&mut self, name: &str) {
        self.op_count += 1;
        self.ops.push(OP_CHECK_WHOLE);
        write_str(&mut self.ops, name);
        self.check_whole.push(name.to_string());
    }

    pub(crate) fn record_accept_axiom(&mut self, whole_name: &str) {
        self.op_count += 1;
        self.ops.push(OP_ACCEPT_AXIOM);
        write_str(&mut self.ops, whole_name);
        self.axioms.push(whole_name.to_string());
    }

    pub(crate) fn record_add_cache(&mut self, folder: &str) {
        self.op_count += 1;
        self.ops.push(OP_ADD_CACHE);
        write_str(&mut self.ops, folder);
        self.uses_cache = true;
    }

    pub(crate) fn record_add_interface(&mut self, bytes: &[u8]) {
        let hash = sha256_hex(bytes);
        let target = self.dir.join("interfaces").join(format!("{hash}.iantt"));
        if let Err(err) = write_once(&target, bytes) {
            self.errors.push(format!("write interface {hash}: {err}"));
        }
        self.op_count += 1;
        self.ops.push(OP_ADD_INTERFACE);
        write_str(&mut self.ops, &hash);
        write_u64(&mut self.ops, bytes.len() as u64);
        self.input_interfaces.push(InterfaceMeta {
            kind: "inline",
            sha256: hash,
            bytes: bytes.len() as u64,
            is_shared: false,
            is_passed_on: false,
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record_add_stored_interface(
        &mut self,
        records: &[u8],
        path: &str,
        start: u64,
        length: u64,
        checksum: &[u8],
        is_shared: bool,
        is_passed_on: bool,
    ) {
        let slice = read_file_slice(path, start, length);
        let hash = match slice {
            Ok(bytes) => {
                let hash = sha256_hex(&bytes);
                let target = self.dir.join("interfaces").join(format!("{hash}.iantt"));
                if let Err(err) = write_once(&target, &bytes) {
                    self.errors
                        .push(format!("write stored interface {hash}: {err}"));
                }
                hash
            }
            Err(err) => {
                self.errors.push(format!(
                    "read stored interface `{path}`[{start}..+{}]: {err}",
                    length
                ));
                String::new()
            }
        };
        self.op_count += 1;
        self.ops.push(OP_ADD_STORED_INTERFACE);
        write_bytes(&mut self.ops, records);
        write_str(&mut self.ops, &hash);
        write_u64(&mut self.ops, length);
        write_bytes(&mut self.ops, checksum);
        write_bool(&mut self.ops, is_shared);
        write_bool(&mut self.ops, is_passed_on);
        self.input_interfaces.push(InterfaceMeta {
            kind: "stored",
            sha256: hash,
            bytes: length,
            is_shared,
            is_passed_on,
        });
    }

    pub(crate) fn record_add_files(&mut self, path: &Path, files: &Files) {
        self.op_count += 1;
        self.ops.push(OP_ADD_FILES);
        write_path(&mut self.ops, path);
        let entries = files.raw_entries();
        write_u64(&mut self.ops, entries.len() as u64);
        let mut file_count = 0usize;
        let mut total_bytes = 0usize;
        let lib_str = path.to_string();
        for (suffix, list) in entries {
            write_str(&mut self.ops, suffix);
            write_u64(&mut self.ops, list.len() as u64);
            for file in list {
                write_str(&mut self.ops, &file.text);
                write_u32(&mut self.ops, file.location_id);
                file_count += 1;
                total_bytes += file.text.len();
                let rel = if suffix.is_empty() {
                    "Lib.antt".to_string()
                } else {
                    format!("{}.antt", suffix.trim_start_matches('.').replace('.', "/"))
                };
                self.author_files
                    .push((lib_str.clone(), rel, file.text.clone()));
            }
        }
        self.file_libraries.push((lib_str, file_count, total_bytes));
    }

    pub(crate) fn record_redirect(&mut self, from: &Path, to: &Path) {
        self.op_count += 1;
        self.ops.push(OP_REDIRECT);
        write_path(&mut self.ops, from);
        write_path(&mut self.ops, to);
    }

    pub(crate) fn record_number_greater_level_by(&mut self, module: &Path, item: &str) {
        self.op_count += 1;
        self.ops.push(OP_NUMBER_GREATER_LEVEL_BY);
        write_path(&mut self.ops, module);
        write_str(&mut self.ops, item);
    }

    pub(crate) fn record_type_by(&mut self, written: &Path, generated: &Path, suffix: &str) {
        self.op_count += 1;
        self.ops.push(OP_TYPE_BY);
        write_path(&mut self.ops, written);
        write_path(&mut self.ops, generated);
        write_str(&mut self.ops, suffix);
    }

    pub(crate) fn record_add_module(&mut self, path: &Path, module: &Module) {
        self.op_count += 1;
        self.ops.push(OP_ADD_MODULE);
        write_path(&mut self.ops, path);
        let mut encoded = Vec::new();
        encode_module(&mut encoded, module);
        write_bytes(&mut self.ops, &encoded);
        self.generated_modules
            .push((path.to_string(), module.definitions.len()));
    }

    pub(crate) fn record_export(&mut self, path: &Path) {
        self.op_count += 1;
        self.ops.push(OP_EXPORT);
        write_path(&mut self.ops, path);
        self.exports.push(path.to_string());
    }

    pub(crate) fn record_report_alone(&mut self, path: &Path) {
        self.op_count += 1;
        self.ops.push(OP_REPORT_ALONE);
        write_path(&mut self.ops, path);
    }

    pub(crate) fn record_mark_indirect(&mut self, path: &Path) {
        self.op_count += 1;
        self.ops.push(OP_MARK_INDIRECT);
        write_path(&mut self.ops, path);
    }

    pub(crate) fn record_compute(&mut self, path: &Path, item: &str) {
        self.op_count += 1;
        self.ops.push(OP_COMPUTE);
        write_path(&mut self.ops, path);
        write_str(&mut self.ops, item);
        self.computed.push((path.to_string(), item.to_string()));
    }

    /// Flushes the recorded `.rproj` (and any readable author `.antt` files) to disk before
    /// `check()` runs, returning a handle to write the manifest after `check()` completes.
    pub(crate) fn finish_before_check(mut self) -> Emitted {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = process_id();
        let label = self.derive_label();
        let safe_label = sanitize_filename(&label);
        let stem = format!("{pid:08}_{seq:04}_{safe_label}");

        let mut payload = Vec::with_capacity(MAGIC.len() + 4 + self.ops.len());
        payload.extend_from_slice(MAGIC);
        write_u32(&mut payload, self.op_count);
        payload.extend_from_slice(&self.ops);

        let checks_dir = self.dir.join("checks");
        let rproj_name = format!("{stem}.rproj");
        let rproj_path = checks_dir.join(&rproj_name);
        if let Err(err) = write_atomic(&rproj_path, &payload) {
            self.errors
                .push(format!("write {}: {err}", rproj_path.display()));
        }

        if !self.author_files.is_empty() {
            let files_root = checks_dir.join(format!("{stem}.files"));
            for (lib, rel, text) in &self.author_files {
                let path = files_root.join(lib.replace('.', "/")).join(rel);
                if let Err(err) = write_atomic(&path, text.as_bytes()) {
                    self.errors
                        .push(format!("write author file {}: {err}", path.display()));
                }
            }
        }

        Emitted {
            manifest_path: checks_dir.join(format!("{stem}.manifest.json")),
            rproj_name,
            label,
            folders: self.folders,
            input_interfaces: self.input_interfaces,
            file_libraries: self.file_libraries,
            generated_modules: self.generated_modules,
            exports: self.exports,
            computed: self.computed,
            axioms: self.axioms,
            check_whole: self.check_whole,
            uses_cache: self.uses_cache,
            emit_errors: self.errors,
        }
    }

    fn derive_label(&self) -> String {
        if let Some(last) = self.exports.last() {
            return last.clone();
        }
        if let Some((last, _)) = self.generated_modules.last() {
            return last.clone();
        }
        if let Some((last, _, _)) = self.file_libraries.last() {
            return last.clone();
        }
        if !self.check_whole.is_empty() {
            return "logic".to_string();
        }
        "check".to_string()
    }
}

impl Emitted {
    pub(crate) fn write_manifest(self, report: &Report, elapsed_ms: u128) {
        let iface = report.interface();
        let rec_len = records_length(iface);
        let iface_body = iface.get(rec_len..).unwrap_or_default();
        let iface_sha = if iface.is_empty() {
            String::new()
        } else {
            sha256_hex(iface)
        };
        let iface_body_sha = if iface_body.is_empty() {
            String::new()
        } else {
            sha256_hex(iface_body)
        };

        let mut json = String::new();
        json.push_str("{\n");
        push_json_kv_str(&mut json, "rproj", &self.rproj_name, true);
        push_json_kv_str(&mut json, "label", &self.label, true);
        push_json_kv_bool(&mut json, "uses_cache", self.uses_cache, true);
        push_json_kv_str_list(&mut json, "folders", &self.folders, true);
        push_json_kv_str_list(&mut json, "check_whole", &self.check_whole, true);
        push_json_kv_str_list(&mut json, "axioms", &self.axioms, true);
        push_json_kv_str_list(&mut json, "exports", &self.exports, true);

        json.push_str("  \"input_interfaces\": [");
        for (i, it) in self.input_interfaces.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&format!(
                "\n    {{\"kind\": {}, \"sha256\": {}, \"bytes\": {}, \"is_shared\": {}, \"is_passed_on\": {}}}",
                json_str(it.kind),
                json_str(&it.sha256),
                it.bytes,
                it.is_shared,
                it.is_passed_on
            ));
        }
        if !self.input_interfaces.is_empty() {
            json.push_str("\n  ");
        }
        json.push_str("],\n");

        json.push_str("  \"file_libraries\": [");
        for (i, (path, count, bytes)) in self.file_libraries.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&format!(
                "\n    {{\"path\": {}, \"files\": {}, \"bytes\": {}}}",
                json_str(path),
                count,
                bytes
            ));
        }
        if !self.file_libraries.is_empty() {
            json.push_str("\n  ");
        }
        json.push_str("],\n");

        json.push_str("  \"generated_modules\": [");
        for (i, (path, defs)) in self.generated_modules.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&format!(
                "\n    {{\"path\": {}, \"definitions\": {}}}",
                json_str(path),
                defs
            ));
        }
        if !self.generated_modules.is_empty() {
            json.push_str("\n  ");
        }
        json.push_str("],\n");

        json.push_str("  \"computed\": [");
        for (i, (path, item)) in self.computed.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&format!(
                "\n    [{}, {}]",
                json_str(path),
                json_str(item)
            ));
        }
        if !self.computed.is_empty() {
            json.push_str("\n  ");
        }
        json.push_str("],\n");

        push_json_kv_str_list(&mut json, "emit_errors", &self.emit_errors, true);

        json.push_str("  \"native_result\": {\n");
        json.push_str(&format!("    \"accepted\": {},\n", report.is_accepted()));
        json.push_str(&format!("    \"error_count\": {},\n", report.error_count()));
        json.push_str(&format!("    \"interface_bytes\": {},\n", iface.len()));
        json.push_str(&format!(
            "    \"interface_records_bytes\": {},\n",
            rec_len
        ));
        json.push_str(&format!(
            "    \"interface_sha256\": {},\n",
            json_str(&iface_sha)
        ));
        json.push_str(&format!(
            "    \"interface_body_sha256\": {},\n",
            json_str(&iface_body_sha)
        ));
        json.push_str(&format!(
            "    \"computed_count\": {},\n",
            report.computed_count()
        ));
        json.push_str(&format!("    \"elapsed_ms\": {}\n", elapsed_ms));
        json.push_str("  }\n");
        json.push_str("}\n");

        let _ = write_atomic(&self.manifest_path, json.as_bytes());
    }
}

/// Configuration for replaying an emitted `.rproj` obligation bundle.
pub struct ReplayOptions {
    /// Root directory produced by `RATTLE_EMIT_ANTT` (holds `folders/` and `interfaces/`).
    pub bundle_dir: PathBuf,
    /// Writable cache directory for this check.
    pub cache_dir: PathBuf,
    /// Optional replayed checked-logic cache directory used for `AddCache` ops.
    pub below_cache: Option<PathBuf>,
    /// Optional map from native interface SHA-256 (full or post-records body) to a freshly
    /// replayed full interface file on disk (from this binary's own build ID).
    pub interface_map: BTreeMap<String, PathBuf>,
    /// Worker threads to pass to `antt_facade::check`.
    pub threads: usize,
}

/// The records that an interface's file starts with, the checksum after them, and how long the file is without its
/// records. The rest is not read here, since it can be a gigabyte: the project reads it from the file, and checks it.
fn start_of_stored(path: &FsPath) -> std::io::Result<(Vec<u8>, [u8; 16], u64)> {
    let file = fs::File::open(path)?;
    let length = file.metadata()?.len();
    let (mut file, mut records, mut checksum) = (BufReader::new(file), Vec::new(), [0; 16]);
    while file.fill_buf()?.first() == Some(&b'{') {
        file.read_until(b'\n', &mut records)?;
    }
    file.read_exact(&mut checksum)?;
    let rest = length.saturating_sub(records.len() as u64);
    Ok((records, checksum, rest))
}

/// Decodes an `.rproj` recording and checks it through `antt_facade::check`.
pub fn replay_rproj(bytes: &[u8], opts: &ReplayOptions) -> Result<Report, String> {
    let mut reader = Reader::new(bytes);
    let magic = reader.read_fixed::<6>()?;
    if &magic != MAGIC {
        return Err(format!("bad .rproj magic: {magic:?}"));
    }
    let op_count = reader.read_u32()?;
    let mut project = Project::new_unrecorded();

    for idx in 0..op_count {
        let tag = reader.read_u8()?;
        match tag {
            OP_ADD_FOLDER => {
                let name = reader.read_str()?;
                let _orig_folder = reader.read_str()?;
                let folder = opts.bundle_dir.join("folders").join(&name);
                project.add_folder(&name, &folder.to_string_lossy());
            }
            OP_HOLD_FOLDER => {
                let name = reader.read_str()?;
                let paths = reader.read_str()?;
                let bytes = reader.read_bytes()?;
                project.hold_folder(&name, &paths, &bytes);
            }
            OP_CHECK_WHOLE => {
                let name = reader.read_str()?;
                project.check_whole(&name);
            }
            OP_ACCEPT_AXIOM => {
                let whole_name = reader.read_str()?;
                project.accept_axiom(&whole_name);
            }
            OP_ADD_CACHE => {
                let _orig_folder = reader.read_str()?;
                if let Some(below) = &opts.below_cache {
                    project.add_cache(&below.to_string_lossy());
                }
            }
            OP_ADD_INTERFACE => {
                let hash = reader.read_str()?;
                let _raw_len = reader.read_u64()?;
                let path = opts.interface_map.get(&hash).ok_or_else(|| {
                    format!(
                        "soundness error: op {idx} add_interface requires a re-checked interface \
                         for hash {hash}, but none was provided via --map-interface"
                    )
                })?;
                let data = fs::read(path)
                    .map_err(|e| format!("op {idx} add_interface `{}`: {e}", path.display()))?;
                project.add_interface(&data);
            }
            OP_ADD_STORED_INTERFACE => {
                let records = reader.read_bytes()?;
                let hash = reader.read_str()?;
                let _length = reader.read_u64()?;
                let _checksum = reader.read_bytes()?;
                let is_shared = reader.read_bool()?;
                let is_passed_on = reader.read_bool()?;

                let mapped = opts.interface_map.get(&hash).ok_or_else(|| {
                    format!(
                        "soundness error: op {idx} add_stored_interface requires a re-checked \
                         interface for hash {hash}, but none was provided via --map-interface"
                    )
                })?;
                let (all_records, new_checksum, body_len) = start_of_stored(mapped).map_err(|e| {
                    format!(
                        "op {idx} mapped stored_interface `{}`: {e}",
                        mapped.display()
                    )
                })?;
                let new_records = if records.is_empty() {
                    &[][..]
                } else {
                    &all_records[..]
                };
                project.add_stored_interface(
                    new_records,
                    &mapped.to_string_lossy(),
                    all_records.len() as u64,
                    body_len,
                    &new_checksum,
                    is_shared,
                    is_passed_on,
                );
            }
            OP_ADD_FILES => {
                let path = reader.read_path()?;
                let entry_count = reader.read_usize()?;
                let mut map = BTreeMap::new();
                for _ in 0..entry_count {
                    let suffix = reader.read_str()?;
                    let file_count = reader.read_usize()?;
                    let mut list = Vec::with_capacity(file_count);
                    for _ in 0..file_count {
                        let text = reader.read_str()?;
                        let location_id = reader.read_u32()?;
                        list.push(File { text, location_id });
                    }
                    map.insert(suffix, list);
                }
                project.add_files(&path, Files::from_raw_entries(map));
            }
            OP_REDIRECT => {
                let from = reader.read_path()?;
                let to = reader.read_path()?;
                project.redirect(from, to);
            }
            OP_NUMBER_GREATER_LEVEL_BY => {
                let module = reader.read_path()?;
                let item = reader.read_str()?;
                project.number_greater_level_by(module, &item);
            }
            OP_TYPE_BY => {
                let written = reader.read_path()?;
                let generated = reader.read_path()?;
                let suffix = reader.read_str()?;
                project.type_by(written, generated, &suffix);
            }
            OP_ADD_MODULE => {
                let path = reader.read_path()?;
                let encoded = reader.read_bytes()?;
                let module = decode_module(&encoded)
                    .map_err(|e| format!("op {idx} add_module `{path}`: {e}"))?;
                project.add_module(&path, module);
            }
            OP_EXPORT => {
                let path = reader.read_path()?;
                project.export(&path);
            }
            OP_REPORT_ALONE => {
                let path = reader.read_path()?;
                project.report_alone(&path);
            }
            OP_MARK_INDIRECT => {
                let path = reader.read_path()?;
                project.mark_indirect(&path);
            }
            OP_COMPUTE => {
                let path = reader.read_path()?;
                let item = reader.read_str()?;
                project.compute(&path, &item);
            }
            other => return Err(format!("unknown .rproj op tag {other} at op {idx}")),
        }
    }

    if !reader.is_empty() {
        return Err(format!(
            "trailing {} bytes after {op_count} ops in .rproj",
            reader.remaining()
        ));
    }

    let cache_str = opts.cache_dir.to_string_lossy();
    Ok(crate::check(project, &cache_str, opts.threads))
}

fn encode_module(out: &mut Vec<u8>, module: &Module) {
    write_bool(out, module.has_level);
    match &module.instance {
        Some((path, item)) => {
            write_bool(out, true);
            write_path(out, path);
            write_str(out, item);
        }
        None => write_bool(out, false),
    }
    write_u64(out, module.opened.len() as u64);
    for path in &module.opened {
        write_path(out, path);
    }
    write_u64(out, module.used.len() as u64);
    for path in &module.used {
        write_path(out, path);
    }
    write_u64(out, module.passed_on.len() as u64);
    for (path, item) in &module.passed_on {
        write_path(out, path);
        write_str(out, item);
    }
    write_u64(out, module.unfolded.len() as u64);
    for (path, item) in &module.unfolded {
        write_path(out, path);
        write_str(out, item);
    }
    write_u64(out, module.withheld.len() as u64);
    for (loc, name) in &module.withheld {
        write_u32(out, *loc);
        write_str(out, name);
    }
    write_bool(out, module.has_wrong_parts);

    write_u64(out, module.imports.len() as u64);
    for import in module.imports.keys() {
        write_path(out, import);
    }

    let (written, served) = module.authors_imports.raw_parts();
    write_u64(out, written.len() as u64);
    for (id, line) in written {
        write_u32(out, *id);
        encode_import_line(out, line);
    }
    write_u64(out, served.len() as u64);
    for (snippet, ids) in served {
        write_u32(out, *snippet);
        write_u64(out, ids.len() as u64);
        for id in ids {
            write_u32(out, *id);
        }
    }

    write_u64(out, module.definitions.len() as u64);
    for def in &module.definitions {
        write_str(out, &def.name);
        encode_packed(out, &def.ty);
        encode_packed(out, &def.body);
        write_bool(out, def.opaque);
        write_u32(out, def.location_id);
        encode_signature(out, &def.signature);
    }
}

fn decode_module(bytes: &[u8]) -> Result<Module, String> {
    let mut r = Reader::new(bytes);
    let mut module = Module::default();
    if r.read_bool()? {
        module.take_level();
    }
    if r.read_bool()? {
        let path = r.read_path()?;
        let item = r.read_str()?;
        module.take_instance(path, &item);
    }
    for _ in 0..r.read_usize()? {
        module.open(r.read_path()?);
    }
    for _ in 0..r.read_usize()? {
        module.use_module(r.read_path()?);
    }
    for _ in 0..r.read_usize()? {
        let path = r.read_path()?;
        let item = r.read_str()?;
        module.pass_on(path, &item);
    }
    for _ in 0..r.read_usize()? {
        let path = r.read_path()?;
        let item = r.read_str()?;
        module.unfold(path, &item);
    }
    for _ in 0..r.read_usize()? {
        let loc = r.read_u32()?;
        let name = r.read_str()?;
        module.withhold(loc, &name);
    }
    module.has_wrong_parts = r.read_bool()?;

    for _ in 0..r.read_usize()? {
        let import = r.read_path()?;
        module.ensure_import(&import);
    }

    let written_count = r.read_usize()?;
    let mut written = BTreeMap::new();
    for _ in 0..written_count {
        let id = r.read_u32()?;
        let line = decode_import_line(&mut r)?;
        written.insert(id, line);
    }
    let served_count = r.read_usize()?;
    let mut served = BTreeMap::new();
    for _ in 0..served_count {
        let snippet = r.read_u32()?;
        let count = r.read_usize()?;
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            ids.push(r.read_u32()?);
        }
        served.insert(snippet, ids);
    }
    module.authors_imports = Arc::new(Imports::from_raw_parts(written, served));

    let def_count = r.read_usize()?;
    for _ in 0..def_count {
        let name = r.read_str()?;
        let ty = decode_packed(&mut r, &module)?;
        let body = decode_packed(&mut r, &module)?;
        let opaque = r.read_bool()?;
        let location_id = r.read_u32()?;
        let signature = decode_signature(&mut r)?;
        module.define_packed(name, ty, body, opaque, location_id, signature);
    }

    if !r.is_empty() {
        return Err(format!("trailing {} bytes in module", r.remaining()));
    }
    Ok(module)
}

fn encode_import_line(out: &mut Vec<u8>, line: &Line) {
    write_path(out, &line.from);
    write_u64(out, line.levels.len() as u64);
    for lvl in &line.levels {
        write_u32(out, lvl.constant);
        write_u64(out, lvl.above.len() as u64);
        for (k, v) in &lvl.above {
            write_str(out, k);
            write_u32(out, *v);
        }
    }
    match &line.terms {
        Some(snippet) => {
            write_bool(out, true);
            encode_snippet(out, snippet);
        }
        None => write_bool(out, false),
    }
    write_u64(out, line.words.len() as u64);
    for w in &line.words {
        write_str(out, w);
    }
    write_u64(out, line.generics.len() as u64);
    for g in &line.generics {
        write_str(out, g);
    }
    match &line.brings {
        Brings::Module(alias) => {
            out.push(0);
            write_str(out, alias);
        }
        Brings::Items(items) => {
            out.push(1);
            write_u64(out, items.len() as u64);
            for (item, alias) in items {
                write_str(out, item);
                write_str(out, alias);
            }
        }
        Brings::Nothing => out.push(2),
    }
}

fn decode_import_line(r: &mut Reader<'_>) -> Result<Line, String> {
    let from = r.read_path()?;
    let level_count = r.read_usize()?;
    let mut levels = Vec::with_capacity(level_count);
    for _ in 0..level_count {
        let constant = r.read_u32()?;
        let above_count = r.read_usize()?;
        let mut above = BTreeMap::new();
        for _ in 0..above_count {
            let k = r.read_str()?;
            let v = r.read_u32()?;
            above.insert(k, v);
        }
        levels.push(import_line::Level { constant, above });
    }
    let terms = if r.read_bool()? {
        Some(decode_snippet(r)?)
    } else {
        None
    };
    let word_count = r.read_usize()?;
    let mut words = BTreeSet::new();
    for _ in 0..word_count {
        words.insert(r.read_str()?);
    }
    let gen_count = r.read_usize()?;
    let mut generics = Vec::with_capacity(gen_count);
    for _ in 0..gen_count {
        generics.push(r.read_str()?);
    }
    let brings = match r.read_u8()? {
        0 => Brings::Module(r.read_str()?),
        1 => {
            let n = r.read_usize()?;
            let mut items = Vec::with_capacity(n);
            for _ in 0..n {
                items.push((r.read_str()?, r.read_str()?));
            }
            Brings::Items(items)
        }
        2 => Brings::Nothing,
        other => return Err(format!("invalid Brings tag {other}")),
    };
    Ok(Line {
        from,
        levels,
        terms,
        words,
        generics,
        brings,
    })
}

fn encode_packed(out: &mut Vec<u8>, packed: &Packed) {
    let nodes = packed.raw_nodes();
    write_u64(out, nodes.len() as u64);
    for node in nodes {
        encode_term(out, node);
    }
    let order = packed.raw_order();
    write_u64(out, order.len() as u64);
    for index in order {
        write_u32(out, index);
    }
}

fn decode_packed(r: &mut Reader<'_>, module: &Module) -> Result<Packed, String> {
    let node_count = r.read_usize()?;
    let mut nodes = Vec::with_capacity(node_count);
    for _ in 0..node_count {
        let term = decode_term(r)?;
        nodes.push(module.nodes.share(term));
    }
    let order_count = r.read_usize()?;
    let mut order = Vec::with_capacity(order_count);
    for _ in 0..order_count {
        let idx = r.read_u32()?;
        if (idx as usize) >= nodes.len() {
            return Err(format!("packed index {idx} out of bounds ({})", nodes.len()));
        }
        order.push(idx);
    }
    Ok(Packed::new(nodes, &order))
}

fn encode_snippet(out: &mut Vec<u8>, s: &Snippet) {
    write_str(out, &s.text);
    write_u32(out, s.column);
    write_u32(out, s.location_id);
    write_str(out, &s.level);
}

fn decode_snippet(r: &mut Reader<'_>) -> Result<Snippet, String> {
    Ok(Snippet {
        text: r.read_str()?,
        column: r.read_u32()?,
        location_id: r.read_u32()?,
        level: r.read_str()?,
    })
}

fn encode_level(out: &mut Vec<u8>, lvl: &Level) {
    write_bool(out, lvl.is_blank);
    write_u32(out, lvl.constant);
    match lvl.above_logic {
        Some(v) => {
            write_bool(out, true);
            write_u32(out, v);
        }
        None => write_bool(out, false),
    }
    write_u64(out, lvl.above_further.len() as u64);
    for (k, v) in &lvl.above_further {
        write_u32(out, *k);
        write_u32(out, *v);
    }
}

fn decode_level(r: &mut Reader<'_>) -> Result<Level, String> {
    let is_blank = r.read_bool()?;
    let constant = r.read_u32()?;
    let above_logic = if r.read_bool()? {
        Some(r.read_u32()?)
    } else {
        None
    };
    let count = r.read_usize()?;
    let mut above_further = BTreeMap::new();
    for _ in 0..count {
        above_further.insert(r.read_u32()?, r.read_u32()?);
    }
    Ok(Level {
        is_blank,
        constant,
        above_logic,
        above_further,
    })
}

fn encode_levels(out: &mut Vec<u8>, levels: &Levels) {
    write_u64(out, levels.0.len() as u64);
    for lvl in &levels.0 {
        encode_level(out, lvl);
    }
}

fn decode_levels(r: &mut Reader<'_>) -> Result<Levels, String> {
    let count = r.read_usize()?;
    let mut list = Vec::with_capacity(count);
    for _ in 0..count {
        list.push(decode_level(r)?);
    }
    Ok(Levels(list))
}

fn encode_signature(out: &mut Vec<u8>, sig: &Signature) {
    write_u64(out, sig.further.len() as u64);
    for param in &sig.further {
        write_str(out, &param.name);
        write_u64(out, param.key);
        encode_level(out, &param.least);
    }
    encode_level(out, &sig.least);
    write_bool(out, sig.is_optional);
    write_bool(out, sig.may_be_empty);
    write_bool(out, sig.has_no_level);
    write_bool(out, sig.has_no_instance);
}

fn decode_signature(r: &mut Reader<'_>) -> Result<Signature, String> {
    let count = r.read_usize()?;
    let mut further = Vec::with_capacity(count);
    for _ in 0..count {
        further.push(Parameter {
            name: r.read_str()?,
            key: r.read_u64()?,
            least: decode_level(r)?,
        });
    }
    Ok(Signature {
        further,
        least: decode_level(r)?,
        is_optional: r.read_bool()?,
        may_be_empty: r.read_bool()?,
        has_no_level: r.read_bool()?,
        has_no_instance: r.read_bool()?,
    })
}

fn encode_fields(out: &mut Vec<u8>, fields: &Fields) {
    write_u64(out, fields.0.len() as u64);
    for (name, term) in &fields.0 {
        write_str(out, name);
        encode_term(out, term);
    }
}

fn decode_fields(r: &mut Reader<'_>) -> Result<Fields, String> {
    let count = r.read_usize()?;
    let mut list = Vec::with_capacity(count);
    for _ in 0..count {
        list.push((r.read_str()?, decode_term(r)?));
    }
    Ok(Fields(list))
}

fn encode_term(out: &mut Vec<u8>, term: &Term) {
    match term {
        Term::Global(path, item) => {
            out.push(0);
            write_path(out, path);
            write_str(out, item);
        }
        Term::GlobalAt(path, item, levels) => {
            out.push(1);
            write_path(out, path);
            write_str(out, item);
            encode_levels(out, levels);
        }
        Term::Local(n) => {
            out.push(2);
            write_u64(out, *n as u64);
        }
        Term::Innermost(n) => {
            out.push(3);
            write_u64(out, *n as u64);
        }
        Term::Variable(name) => {
            out.push(4);
            write_str(out, name);
        }
        Term::Number(n) => {
            out.push(5);
            out.extend_from_slice(&n.to_le_bytes());
        }
        Term::Apply(a, b) => {
            out.push(6);
            encode_term(out, a);
            encode_term(out, b);
        }
        Term::Lambda(name, body) => {
            out.push(7);
            write_str(out, name);
            encode_term(out, body);
        }
        Term::Pi(name, dom, cod) => {
            out.push(8);
            write_str(out, name);
            encode_term(out, dom);
            encode_term(out, cod);
        }
        Term::Let(name, val, body) => {
            out.push(9);
            write_str(out, name);
            encode_term(out, val);
            encode_term(out, body);
        }
        Term::LetInstance(val, body) => {
            out.push(10);
            encode_term(out, val);
            encode_term(out, body);
        }
        Term::RecordType(fields) => {
            out.push(11);
            encode_fields(out, fields);
        }
        Term::Telescope(fields) => {
            out.push(12);
            encode_fields(out, fields);
        }
        Term::Record(fields) => {
            out.push(13);
            encode_fields(out, fields);
        }
        Term::Project(rec, field) => {
            out.push(14);
            encode_term(out, rec);
            write_str(out, field);
        }
        Term::Pair(a, b) => {
            out.push(15);
            encode_term(out, a);
            encode_term(out, b);
        }
        Term::OrElse(a, b) => {
            out.push(16);
            encode_term(out, a);
            encode_term(out, b);
        }
        Term::Snippet(s) => {
            out.push(17);
            encode_snippet(out, s);
        }
        Term::Tactic(name, fields) => {
            out.push(18);
            write_str(out, name);
            encode_fields(out, fields);
        }
        Term::Cases(path, fields) => {
            out.push(19);
            write_path(out, path);
            encode_fields(out, fields);
        }
        Term::Universe(n) => {
            out.push(20);
            write_u32(out, *n);
        }
        Term::UniverseAboveLevel(n) => {
            out.push(21);
            write_u32(out, *n);
        }
        Term::UniverseAt(lvl) => {
            out.push(22);
            encode_level(out, lvl);
        }
        Term::LevelNumber(lvl) => {
            out.push(23);
            encode_level(out, lvl);
        }
        Term::UniverseOfBody => out.push(24),
        Term::OwnUniverse => out.push(25),
        Term::UniverseAboveBothLevels => out.push(26),
        Term::InstancePi(name, dom, cod) => {
            out.push(27);
            write_str(out, name);
            encode_term(out, dom);
            encode_term(out, cod);
        }
        Term::Opened(ty) => {
            out.push(28);
            encode_term(out, ty);
        }
        Term::Data(fields) => {
            out.push(29);
            encode_fields(out, fields);
        }
        Term::Declared(fields) => {
            out.push(30);
            encode_fields(out, fields);
        }
        Term::Missing => out.push(31),
    }
}

fn decode_term(r: &mut Reader<'_>) -> Result<Term, String> {
    match r.read_u8()? {
        0 => Ok(Term::Global(r.read_path()?, r.read_str()?)),
        1 => Ok(Term::GlobalAt(
            r.read_path()?,
            r.read_str()?,
            decode_levels(r)?,
        )),
        2 => Ok(Term::Local(r.read_usize()?)),
        3 => Ok(Term::Innermost(r.read_usize()?)),
        4 => Ok(Term::Variable(r.read_str()?)),
        5 => Ok(Term::Number(u128::from_le_bytes(r.read_fixed::<16>()?))),
        6 => Ok(Term::Apply(
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        7 => Ok(Term::Lambda(r.read_str()?, Box::new(decode_term(r)?))),
        8 => Ok(Term::Pi(
            r.read_str()?,
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        9 => Ok(Term::Let(
            r.read_str()?,
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        10 => Ok(Term::LetInstance(
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        11 => Ok(Term::RecordType(decode_fields(r)?)),
        12 => Ok(Term::Telescope(decode_fields(r)?)),
        13 => Ok(Term::Record(decode_fields(r)?)),
        14 => Ok(Term::Project(Box::new(decode_term(r)?), r.read_str()?)),
        15 => Ok(Term::Pair(
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        16 => Ok(Term::OrElse(
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        17 => Ok(Term::Snippet(decode_snippet(r)?)),
        18 => Ok(Term::Tactic(r.read_str()?, decode_fields(r)?)),
        19 => Ok(Term::Cases(r.read_path()?, decode_fields(r)?)),
        20 => Ok(Term::Universe(r.read_u32()?)),
        21 => Ok(Term::UniverseAboveLevel(r.read_u32()?)),
        22 => Ok(Term::UniverseAt(decode_level(r)?)),
        23 => Ok(Term::LevelNumber(decode_level(r)?)),
        24 => Ok(Term::UniverseOfBody),
        25 => Ok(Term::OwnUniverse),
        26 => Ok(Term::UniverseAboveBothLevels),
        27 => Ok(Term::InstancePi(
            r.read_str()?,
            Box::new(decode_term(r)?),
            Box::new(decode_term(r)?),
        )),
        28 => Ok(Term::Opened(Box::new(decode_term(r)?))),
        29 => Ok(Term::Data(decode_fields(r)?)),
        30 => Ok(Term::Declared(decode_fields(r)?)),
        31 => Ok(Term::Missing),
        other => Err(format!("invalid Term tag {other}")),
    }
}

fn write_bool(out: &mut Vec<u8>, value: bool) {
    out.push(u8::from(value));
}

fn write_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_u64(out: &mut Vec<u8>, value: u64) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    write_u64(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    write_bytes(out, s.as_bytes());
}

fn write_path(out: &mut Vec<u8>, path: &Path) {
    let names = path.names();
    write_u64(out, names.len() as u64);
    for name in names {
        write_str(out, name);
    }
}

struct Reader<'a> {
    rest: &'a [u8],
}

impl<'a> Reader<'a> {
    fn new(rest: &'a [u8]) -> Reader<'a> {
        Reader { rest }
    }

    fn is_empty(&self) -> bool {
        self.rest.is_empty()
    }

    fn remaining(&self) -> usize {
        self.rest.len()
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        self.rest
            .split_off(..n)
            .ok_or_else(|| format!("unexpected EOF reading {n} bytes"))
    }

    fn read_fixed<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let slice = self.take(N)?;
        slice
            .try_into()
            .map_err(|_| format!("short slice reading {N} bytes"))
    }

    fn read_u8(&mut self) -> Result<u8, String> {
        Ok(self.read_fixed::<1>()?[0])
    }

    fn read_bool(&mut self) -> Result<bool, String> {
        match self.read_u8()? {
            0 => Ok(false),
            1 => Ok(true),
            other => Err(format!("invalid bool byte {other}")),
        }
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.read_fixed::<4>()?))
    }

    fn read_u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.read_fixed::<8>()?))
    }

    fn read_usize(&mut self) -> Result<usize, String> {
        usize::try_from(self.read_u64()?).map_err(|_| "length exceeds usize".to_string())
    }

    fn read_bytes(&mut self) -> Result<Vec<u8>, String> {
        let len = self.read_usize()?;
        Ok(self.take(len)?.to_vec())
    }

    fn read_str(&mut self) -> Result<String, String> {
        let len = self.read_usize()?;
        let slice = self.take(len)?;
        std::str::from_utf8(slice)
            .map(String::from)
            .map_err(|e| format!("invalid utf-8: {e}"))
    }

    fn read_path(&mut self) -> Result<Path, String> {
        let count = self.read_usize()?;
        let mut names = Vec::with_capacity(count);
        for _ in 0..count {
            names.push(self.read_str()?);
        }
        Ok(Path::new(names))
    }
}

fn read_file_slice(path: &str, start: u64, length: u64) -> io::Result<Vec<u8>> {
    let len = usize::try_from(length).map_err(|_| io::ErrorKind::InvalidInput)?;
    let mut file = fs::File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)?;
    Ok(buf)
}

fn copy_antt_dir(src: &FsPath, dst: &FsPath) -> io::Result<()> {
    if !src.is_dir() {
        return Ok(());
    }
    let mut stack = vec![(src.to_path_buf(), dst.to_path_buf())];
    while let Some((from, to)) = stack.pop() {
        for entry in fs::read_dir(&from)? {
            let entry = entry?;
            let path = entry.path();
            let target = to.join(entry.file_name());
            if path.is_dir() {
                stack.push((path, target));
            } else if path.extension().is_some_and(|ext| ext == "antt") {
                if !target.exists() {
                    let bytes = fs::read(&path)?;
                    write_once(&target, &bytes)?;
                }
            }
        }
    }
    Ok(())
}

fn unique_tmp(path: &FsPath) -> PathBuf {
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = process_id();
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "tmp".to_string());
    path.with_file_name(format!(".{name}.{pid}.{n}.tmp"))
}

/// A WebAssembly module has none.
fn process_id() -> u32 {
    if cfg!(target_family = "wasm") {
        0
    } else {
        std::process::id()
    }
}

fn write_atomic(path: &FsPath, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = unique_tmp(path);
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

fn write_once(path: &FsPath, bytes: &[u8]) -> io::Result<()> {
    if path.exists() {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = unique_tmp(path);
    fs::write(&tmp, bytes)?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(_) if path.exists() => {
            let _ = fs::remove_file(&tmp);
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

fn sanitize_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        "check".to_string()
    } else {
        out
    }
}

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn push_json_kv_str(out: &mut String, key: &str, val: &str, comma: bool) {
    out.push_str(&format!(
        "  {}: {}{}\n",
        json_str(key),
        json_str(val),
        if comma { "," } else { "" }
    ));
}

fn push_json_kv_bool(out: &mut String, key: &str, val: bool, comma: bool) {
    out.push_str(&format!(
        "  {}: {}{}\n",
        json_str(key),
        val,
        if comma { "," } else { "" }
    ));
}

fn push_json_kv_str_list(out: &mut String, key: &str, list: &[String], comma: bool) {
    out.push_str(&format!("  {}: [", json_str(key)));
    for (i, item) in list.iter().enumerate() {
        if i > 0 {
            out.push_str(", ");
        }
        out.push_str(&json_str(item));
    }
    out.push_str(if comma { "],\n" } else { "]\n" });
}
