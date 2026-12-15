# Checking sync merge rules with TLA+ and TLC

`formal/sync/SyncMerge.tla` models one card shared by two devices. TLC explores
every reachable state in the configured bounds, including delayed, reordered
and repeated delivery of writes and deletions. Use it when changing the merge
contract in [sync-merge-rules.md](sync-merge-rules.md).

## Run the model

Install Java 17 or newer and download `tla2tools.jar` from the official
[TLA+ 1.7.4 release](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4).
Verify its SHA-256 before running it:

```bash
shasum -a 256 /path/to/tla2tools.jar
# 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
bun run qa:tlc /path/to/tla2tools.jar
```

The runner uses one worker, at most 1 GB of Java heap, and a temporary state
directory that it removes after checking. It does not start the app, connect
to a database or read application credentials. TLC's exit status is returned
to the caller; a violated invariant fails the command.

`.github/workflows/formal-models.yml` runs the same command on changes to the
model, runner or workflow, and supports manual dispatch. It downloads the
pinned jar and verifies the checksum. This workflow supplements the existing
application gates.

## Properties and bounds

`SyncMerge.cfg` sets two devices and logical clock values up to two. Versions
are ordered by `(clock, device)`, abstracting the total order of valid hybrid
logical clocks. Each device writes a version above the latest it has observed.

| Invariant | Required behavior |
| --- | --- |
| `TypeOK` | Operations, observed sets and current values stay within the model's types. |
| `LatestObserved` | A device never holds a version older than a write it has observed. |
| `NoStaleResurrection` | A live value can supersede an observed deletion only if it is newer. |
| `Converged` | Once both devices have observed all writes, they hold the same value. |

The baseline model has 521 reachable states. Replacing the merge winner with
an unconditional incoming overwrite produces a counterexample to
`LatestObserved`; this mutation check confirms that stale delivery is covered.

Convergence is conditional on delivery. The model does not assume network
fairness or prove that all messages eventually arrive. It excludes physical
clock skew, writes without clocks, explicit resurrection, tombstone garbage
collection, full reconciliation, storage failures and account switching.

The model checks the abstract merge contract. It does not prove that the
TypeScript implementation conforms to it. Compare changes with
`packages/core/src/hlc.ts`, `lib/repos/fsrsNotesD1.ts` and the existing sync
tests; turn useful counterexamples into implementation regression tests.

For exploration of actual browser behavior, see [Bombadil](bombadil.md).
