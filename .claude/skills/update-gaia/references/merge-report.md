# update-gaia: the merge report

The merge agent writes this report and its candidate files. The orchestrator checks it with `update-gaia-report.sh validate`, asks its open items, applies the answers and prints its rows. A is the project's file, B the baseline copy, L the latest copy.

Contents: The report; File entries; Open items; Options; Summary rows.

## The report

`<run dir>/report.json`:

```jsonc
{
  "schemaVersion": 1,
  "baseline": "2.0.4", "latest": "2.0.7", "latestTag": "v2.0.7",
  "backupDir": ".gaia-backup/20261018-120000",
  "files": [ FileEntry ],          // one per path `update-gaia-report.sh expected-paths` prints
  "regions": { "declarationsLoaded": 0 },   // merge-generated.md has the rest, when a release declares a region
  "settings": { "state": "regenerated" | "stale" | "pending-resolution", "detail": "..." },
  "labels": { "state": "applied", "created": 0, "renamed": 0, "descriptions": 0, "colorDrift": 0 }
          | { "state": "degraded", "degradedAt": "read" | "write" | "unknown", "manualCount": 0, "manualCommands": ["..."] }
          | { "state": "nonzero" },
  "adopterActions": [ { "subject": "...", "command": "...", "changelog": "..." } ]
}
```

## File entries and statuses

```jsonc
{
  "path": "<path>",
  "class": "owned" | "shared" | "wiki-owned" | null,   // null: not in the latest manifest
  "baselineTag": "v2.0.4",                              // the release B came from
  "status": "...",
  "note": "...",                                        // skip only
  "backedUp": true,                                     // when A was backed up
  "autoCandidate": "candidates/<path>.auto",            // auto-merged entries of a judgment-only agent only
  "fieldMerge": { "applied": [], "alreadyLatest": [], "keptRemoved": [], "removedUpstream": [] },   // field-aware only
  "items": [ OpenItem ]                                 // one for open, one per key conflict for field-aware
}
```

- `skip`: nothing to write; `note` is `no-upstream-change`, `already-latest`, `design-system`, `service-layer-absent` or `service-layer-changed`.
- `overwrite`: an `owned` file replaced with L.
- `merge`: a `shared` or `wiki-owned` file the user never edited, replaced with L.
- `add`: new in this release, copied in.
- `removed`: absent from the project and left absent.
- `auto-merged`: both sides changed it for independent reasons, and the clean merge is in A, or in `autoCandidate`.
- `deleted`: removed upstream and never edited, so deleted after a backup.
- `field-aware`: a `package.json` or `pnpm-workspace.yaml` merged key by key.
- `open`: a question about the whole file. A is unchanged until the answer.
- `pending-judgment`: another chunk's agent judges it. Never in a final report.

## Open items

```jsonc
{
  "id": "<path>" | "<path>#<key>",
  "kind": "...",
  "key": "<section>.<key>" | "<setting>",   // field-aware items only
  "adopterChange": "<what the user changed, in plain words, never a diff>",
  "gaiaChange": "<what GAIA changed, the same way>",
  "changelogReason": "<text>" | null,
  "recommended": "<options[0].id>",
  "reason": "<one line: why the first option comes first>",
  "suggestion": "<one line>",               // same-concern-adopter only
  "earlierDecision": { "tag": "v2.0.4", "decision": "keep" | "blend" } | null,
  "options": [ Option ]
}
```

- `text-conflict`: both changed the same lines for independent reasons.
- `same-concern-gaia`: both address one concern, and GAIA's change covers it.
- `same-concern-adopter`: both address one concern, and the user's change covers something GAIA's misses. `suggestion` is "open an issue on gaia-harness/gaia describing what yours covers".
- `contradictory`: the changes pull in opposite directions.
- `binary`: a binary file both changed.
- `merge-error`: the merge command failed.
- `write-denied`: A could take GAIA's change without a question, but the backup or the copy was refused, so A is unchanged. `adopterChange` is exactly "nothing" unless the user edited the file.
- `absent-baseline`: the user's own, different file at a path new in this release, so there is no baseline copy. `gaiaChange` says what GAIA's file does, and `reason` instead names what in GAIA does not work while the user's file stays there, or says that nothing depends on it.
- `version-pin`: a key conflict on a version.
- `field-conflict`: a key conflict on anything else.
- `removal`: removed upstream, but the user edited it.

`changelogReason` is the text of an entry in `$CHANGELOG_RANGE` that names the path or its file name, else null. `earlierDecision` is what `bash .gaia/scripts/update-decisions.sh context --file "$DECISIONS" --path <path>` (with `--key <key>` for a field) prints after `EARLIER`, else null. State the user's change as fact, "yours also catches X; GAIA's does not", never as the better one.

## Options and the option order table

```jsonc
{ "id": "...", "label": "...", "decision": "...",
  "candidate": "candidates/<path>.<id>",   // whole-file items: combine and gaia
  "value": <json>,                          // field-aware items: the value this option writes
  "preview": "<the combined lines>" }       // combine only
```

| Option id | Label | Decision | What applying it does |
|---|---|---|---|
| `combine` | Combine both | `blend` | copies `candidates/<path>.combine` over the path |
| `keep` | Keep mine | `keep` | leaves A as it is (a field-aware item writes the adopter's own value, already in A) |
| `gaia` | Take GAIA's | `gaia` | copies the option's `candidate` over the path, or writes the option's `value` on a field-aware item |
| `higher` | Use the higher version | `gaia` when the value is GAIA's, `keep` when it is the adopter's | writes the option's `value` |
| `remove` | Remove | `gaia` | deletes the file after a backup |
| `defer` | Decide later | `deferred` | leaves A as it is and records the path for the next update |

`recommended` is always the first option, and `defer` the last:

| Kind | Recommended | Options, in order |
|---|---|---|
| `text-conflict` (combining meaningful) | `combine` | `combine, keep, gaia, defer` |
| `text-conflict` (combining not meaningful) | class fallback: `keep` for shared and wiki-owned, `gaia` for owned | recommended, then the other of `keep`/`gaia`, then `defer` (no `combine`) |
| `same-concern-gaia` | `combine` (GAIA's version of that concern, the adopter's other edits kept) | `combine, keep, gaia, defer` |
| `same-concern-adopter` | `combine` (both parts kept), with `suggestion` set | `combine, keep, gaia, defer` |
| `contradictory` | whichever fits, with `reason` | recommended, then the rest of `combine, keep, gaia` in that order, then `defer` |
| `binary`, `merge-error` | class fallback as above | recommended, then the other of `keep`/`gaia`, then `defer` |
| `write-denied` | `gaia` | `gaia, keep, defer` |
| `absent-baseline` | `keep` | `keep, gaia, defer` |
| `version-pin` with a strictly higher side | `higher` | `higher, keep, gaia, defer` |
| `version-pin` without one (equal lower bounds, a non-semver spec) | `keep` | `keep, gaia, defer` |
| `field-conflict` (any non-version key) | `keep` | `keep, gaia, defer` |
| `removal`, nothing references the file | `remove` | `remove, keep, defer` |
| `removal`, a tracked file references it | `keep` | `keep, remove, defer` |

**Candidates** are whole files in the run directory, at `<run dir>/candidates/<path>.<id>`. `gaia` is a copy of L. `combine` is your resolved combination, for `same-concern-gaia` GAIA's version of that concern with the user's other edits. A candidate never holds a conflict marker. When you cannot write one without, combining is not meaningful. When writing a candidate is refused, leave its option out, recommend `keep` when it was the recommended one, and have `reason` say that the write was refused and that keeping the file means this change is not offered again.

**The `gaia` option of a `write-denied` item** writes what the refused copy would have written:

- After a clean three-way merge, that is the merged file, which keeps the user's edits. Its `candidate` is the merged file's own path from the run directory, such as `work-1/<path>.merged`: never L, which would drop those edits. Its `decision` is `blend`.
- When `adopterChange` is "nothing", it is L, at `candidates/<path>.gaia`. When writing that candidate is refused too, leave `candidate` out and keep the option: the orchestrator then copies L itself.

## Summary rows

The orchestrator prints these in the review summary. Each backticked row is the exact text.

**Package settings.** `regenerated`, or a sync that succeeded after the answers: `Package settings: regenerated and drift-clean`, then each `warning:` line in `settings.detail` as printed, or those of the later sync when the main session ran one. Else `Package settings: stale (<detail>); run ./.gaia/cli/gaia packages sync-settings by hand`.

**Labels.**

- `nonzero`: `Labels: unknown (gaia labels sync exited non-zero; some labels may already have been applied)`
- `applied`, every count 0: `Labels: no changes (already in sync)`
- `applied`: `Labels: <created> created, <renamed> renamed, <descriptions> descriptions updated, <colorDrift> color drift found (color drift not applied; your own recolor wins)`
- `degraded`, with `manualCommands` in a fenced block under the summary:
  - `write`: `Labels: could not write (token lacks label scope); <manualCount> manual commands still owed, listed below. The mutations applied before the refusal are not repeated.`
  - `read`: `Labels: could not read or write (token lacks label scope); the <manualCount> commands below are the whole registry, not the work remaining, because the repository's labels could not be read. A create for a label you already have fails harmlessly.`
  - `unknown`: `Labels: could not complete (token lacks label scope); <manualCount> manual commands, listed below. This CLI does not record which refusal degraded it, so the list is either the mutations still owed or the whole registry. A create for a label you already have fails harmlessly either way.`

**Regions.** `Regions: none declared by this release`, unless `merge-generated.md` applies: then its `## Summary rows`.

**Adopter actions.** Each one as a suggestion with its subject and command, which the user runs only if they choose. When the saved release notes file does not exist: `Adopter-action suggestions skipped: the release CHANGELOG could not be fetched.`

**Service layer.** For entries with note `service-layer-changed`: `Service layer: this release changed <paths>, which your project no longer has; port any of those changes you want by hand`
