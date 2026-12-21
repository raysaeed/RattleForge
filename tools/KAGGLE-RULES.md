# Kaggle run rules

Ray's rule (22 Dec 2026): never lose the build cache again. Follow this in every Kaggle run that uses Bazel.

Why: the first C1 run (21 Dec 2026) kept its Bazel cache only under /tmp. Kaggle keeps only /kaggle/working when a run ends, so hours of build results could not be reused.

## The three rules

1. Snapshot during the run. Every 20 minutes, and after each finished step, save a compressed copy of the Bazel cache in /kaggle/working.
2. Save it when the run ends, pass or fail. Turn the last good snapshot into a new PRIVATE Kaggle dataset.
3. Start from the newest. The next run copies in the newest cache dataset, not the oldest one.

## How to do it

- Keep the live cache in /tmp and pass it with --disk_cache. Only the snapshot, logs and results go in /kaggle/working.
- Run the snapshot as a background loop. The compiler build is one long command, and an out-of-memory kill may skip any exit handler.
- Write each snapshot under a temporary name, check that the archive opens, then rename it over the last good one.
- Print the free space of /tmp and /kaggle/working at the start. Keep /kaggle/working under 18 GB (the volume is 20 GB). If a new snapshot won't fit, keep the last good one and say so in the log.
- Don't use Bazel's own disk cache size limit to control space during a build. It cleans up only while Bazel is idle between builds.
- Name datasets rattle-bazel-cache-<commit>-<YYYYMMDD-HHMM>. In the description, give the source commit, Bazel version, snapshot size, sha256, and whether the run passed or failed.
- Use the same Bazel version as the run that made the cache. After a compiler change, the parts that depend on it still rebuild.
- Never delete an older cache dataset without Ray's word.

## Before starting a run, check

- [ ] Newest cache dataset attached, and its name written in the log
- [ ] Snapshot loop started, and the first snapshot opened successfully
- [ ] The step that saves the dataset also runs after a failure

## Not proven yet

Whether Kaggle keeps /kaggle/working after a run is killed partway or hits its time limit. Test it with a tiny notebook. Until it passes, don't assume a killed run leaves its snapshot behind.

## Sources

- Bazel disk cache: https://bazel.build/remote/caching
- Kaggle datasets command: https://github.com/Kaggle/kaggle-cli/blob/main/docs/datasets.md (private by default, folders skipped unless --dir-mode is set)
