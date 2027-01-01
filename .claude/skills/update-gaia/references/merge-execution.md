# update-gaia: merge execution

You are the agent that does the merge for `/update-gaia`. Read this file and `merge-report.md` in full before you start, from the run directory's `instructions/`: the merge can overwrite the project's copies. Also read `merge-generated.md` when this prints anything but `null` or `[]` for either manifest; otherwise no release declares a region:

```bash
jq -c .regions "$BASELINE_DIR/.gaia/manifest.json" "$LATEST_DIR/.gaia/manifest.json"
```

Contents: Prepare; The walk; The report; Judgment-only agent.

- **Ask nothing.** A decision you cannot make becomes an open item in the report.
- **Work only in the acting tree**, where every relative path starts. The bundles are already verified: download nothing.
- **Never write** `.gaia/VERSION` or `.gaia/manifest.json`. The orchestrator does.
- **Write into the run directory only through Bash** (`jq ... >`, `cp`). Edit and Write refuse it from a worktree.
- **The tree may be half merged by an earlier attempt.** Repeating the merge is safe. Never run `git checkout`, `git restore`, `git stash` or `git reset` on it.
- **Run `update` subcommands from `$LATEST_DIR/.gaia/cli/gaia`**, never the project's CLI, which may predate them, and never give the user one as a command to run.

Your prompt gives `BASELINE`, `LATEST`, `LATEST_TAG`, `BASELINE_TAG`, `BASELINE_DIR`, `LATEST_DIR`, `EXTRA_DIR=<tag>:<path>` lines, `RUN_DIR`, `DECISIONS`, `CHANGELOG_RANGE` and, when the work is split, a `chunk-1.txt`.

## Step 6: Prepare

```bash
WORK_DIR="$RUN_DIR/work-1"
rm -rf "$WORK_DIR" && mkdir -p "$WORK_DIR"
LATEST_MANIFEST="$LATEST_DIR/.gaia/manifest.json"
BASELINE_MANIFEST="$BASELINE_DIR/.gaia/manifest.json"
BACKUP_DIR=".gaia-backup/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
```

For each path, A is the project's file, B the baseline copy and L the latest copy, `$LATEST_DIR/<path>`. B is `$BASELINE_DIR/<path>`, except for a path an earlier update deferred. List those:

```bash
bash .gaia/scripts/update-decisions.sh deferred --file "$DECISIONS"
```

`DEFERRED <baselineTag> <path>` means B comes from that tag's `EXTRA_DIR`, and the entry's `baselineTag` is that tag; every other entry's is `$BASELINE_TAG`. A line that ends in a `<key>` defers only that key of a field-aware file (below).

**One entry per path** goes to `$WORK_DIR/entries.jsonl`, a JSON object per line, for exactly these paths:

```bash
bash .gaia/scripts/update-gaia-report.sh expected-paths --baseline-dir "$BASELINE_DIR" --latest-dir "$LATEST_DIR" --decisions "$DECISIONS"
```

## Step 7: The walk

Two groups of paths leave the walk first, each recorded as `skip` and otherwise untouched: no add, merge, delete, question or backup.

**Design system.** When the frontmatter of `wiki/concepts/Design System.md` has `established: true`, the design is the project's own: skip that page and `apps/web/.claude/rules/design-baseline.md`, note `design-system`.

**Service-layer sentinel (runs first).** When the project renamed or deleted the sample service layer, skip its paths:

```bash
SERVICE_LAYER_SKIPS=''
if [ ! -d apps/web/app/services/gaia ]; then
  expected_paths="$(bash .gaia/scripts/update-gaia-report.sh expected-paths --baseline-dir "$BASELINE_DIR" --latest-dir "$LATEST_DIR" --decisions "$DECISIONS")" || exit 1
  SERVICE_LAYER_SKIPS="$(printf '%s\n' "$expected_paths" | grep '^apps/web/app/services/gaia/' || true)"
fi
```

The note is `service-layer-changed` when L exists and B is missing or differs from L, else `service-layer-absent`.

**The decision table.** For every path in the latest manifest's `.files`, whose value is its class, take the first row that matches. Compare with `cmp -s`. A backup goes to `$BACKUP_DIR/<path>` before the file is overwritten or deleted, and sets `backedUp: true`.

| Class | Condition | Action | Status |
|---|---|---|---|
| any | A and B missing | Copy L | `add` |
| any | A missing, B exists | Nothing: the user deleted it | `removed` |
| any | B missing, A equals L | Nothing | `skip`, note `already-latest` |
| any | B missing, A differs from L | Nothing | `open`, kind `absent-baseline` |
| any | B equals L | Nothing | `skip`, note `no-upstream-change` |
| any | A equals B | Back up A, then copy L over it | `overwrite` for `owned`, else `merge` |
| any | A equals L | Nothing | `skip`, note `already-latest` |
| any | A, B and L all differ | The three-way merge | `auto-merged`, `open` or `pending-judgment` |

Every `package.json` and `pnpm-workspace.yaml` takes only the rows with a missing file; with A, B and L all present it is field-aware, below.

**A refused backup or copy.** GAIA guards `.claude/settings.json`, so a write to it may wait for the user's approval. Give its backup and its copy each a command of their own, so that a refusal stops nothing else. When either is refused, do not try it again and do not write the file by another route: leave A as it is, record the path as `open`, kind `write-denied`, and go on.

### The three-way merge

Merge into the scratch directory, never into A:

```bash
mkdir -p "$(dirname "$WORK_DIR/<path>")"
git merge-file -p "<A>" "<B>" "<L>" > "$WORK_DIR/<path>.merged"
```

Exit 0 is a clean merge, 1 to 127 the number of conflicts. A binary file becomes an open item of kind `binary`, any other failure `merge-error`, a refused write of `$WORK_DIR/<path>.merged` included. After that refusal, the item's `reason` says that the write was refused and that keeping the file means this change is not offered again.

**Then judge every such file, a clean merge too.** Two changes can solve the same problem on different lines, and a clean merge would leave both, duplicate or contradictory. Compare the user's change (B to A) with GAIA's (B to L):

| The two changes | Outcome |
|---|---|
| Independent, merged cleanly | `auto-merged`: back A up and copy the merged file over it |
| Independent, in conflict | `open`, kind `text-conflict` |
| Same concern, GAIA's covers it | `open`, kind `same-concern-gaia` |
| Same concern, the user's covers something GAIA's misses | `open`, kind `same-concern-adopter` |
| Contradictory | `open`, kind `contradictory` |

`merge-report.md` gives each kind's options, their order and their candidate files, and the fields an open item needs.

**When the work is split**, judge only the paths in `chunk-1.txt`. Record every other path that reaches this step as `pending-judgment` and write nothing else for it.

### Step 7a and 7b: Field-aware files

These are `pnpm-workspace.yaml` and the `package.json` in each of these directories:

```bash
PKG_DIRS="$(
  {
    printf '.\n'
    jq -r '.[].path' .gaia/packages.json 2>/dev/null || printf 'apps/web\n'
  } | grep -E '^(\.|[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*)$' | grep -v '\.\.' | sort -u
)"
```

Compare them key by key, `merge-package` for a `package.json` and `merge-workspace` for `pnpm-workspace.yaml`:

```bash
"$LATEST_DIR/.gaia/cli/gaia" update merge-package --baseline "<B>" --latest "$LATEST_DIR/<path>" --current "<path>" --json
```

Add `--deferred-baseline <key>=<EXTRA_DIR path>/<path>` for each deferred key of this file. The command writes nothing. It prints five lists:

- **`applied`**: write each `latest` value into A with the Edit tool, keeping the file's formatting, comments and key order. Never rewrite the file with `jq` or a YAML dump. `reason: "added"` is a new key: insert it in its section, creating the section if needed. `reason: "removed"` means delete that key's line, and the comma before it when it was the last key: the file must stay valid JSON or YAML.
- **`alreadyLatest`**, **`keptRemoved`** (the user had removed the key) and **`removedUpstream`** (GAIA dropped a key the user still has): change nothing.
- **`conflicts`**: one open item each. `versionValued: true` is kind `version-pin`, with a `higher` option only when `recommendation.option` is `higher`; every other is `field-conflict`. The item's `key` is the CLI item's `section.key`, or its `key` when it has no section, and its `id` is `<path>#<key>`. Each option carries a `value`: the user's for `keep`, the latest for `gaia`, `recommendation.value` for `higher`, whose `decision` is `gaia` when `recommendation.side` is `gaia` and `keep` when it is `adopter`. `reason` is the recommendation's.

Record the file as `field-aware`, with the first four lists in `fieldMerge` and the conflicts in `items`. When the command fails, record the whole file as `open`, kind `merge-error`.

### Step 7f: Upstream removals

For each path in the expected set that the latest manifest lacks, with `class: null`:

- **A missing**: `removed`.
- **A equals B**: back it up, delete it, `deleted`.
- **A differs from B**: `open`, kind `removal`. The answer of this call sets the options' order, and `reason` names the file it prints:

```bash
bash .gaia/scripts/update-gaia-report.sh references --tree . --path <path> --baseline-dir "$BASELINE_DIR" --latest-dir "$LATEST_DIR"
```

### Step 7e: Package settings

After the walk, regenerate each package's settings with the project's own commands, which are the new release's by now:

```bash
./.gaia/cli/gaia packages sync-settings && bash .gaia/scripts/check-settings-drift.sh
```

`settings.state` in the report is `pending-resolution` when the entry of `.claude/settings.json` is `open` or `pending-judgment`, `regenerated` when both commands succeeded, and else `stale`, with the output in `detail`. On `regenerated`, `detail` holds each line of the sync's output, stderr included, that starts with `warning:`, unchanged, and is left out when there is none. Do not retry, and do not edit an overlay.

### Step 8c: GitHub labels

After the walk, which brings the new label list:

```bash
labels_sync_err="$(mktemp)"
labels_sync_json="$(.gaia/cli/gaia labels sync --json 2>"$labels_sync_err")" || labels_sync_json=''

count_kind() {
  printf '%s' "$labels_sync_json" \
    | jq "[.actions[]? | select(.kind == \"$1\")] | length" 2>/dev/null \
    || printf '0'
}

if [ -z "$labels_sync_json" ]; then
  LABELS_STATE=nonzero
elif grep -q '^labels-sync: degraded' "$labels_sync_err"; then
  LABELS_STATE=degraded
  LABELS_MANUAL_CMDS=$(printf '%s' "$labels_sync_json" | jq -r '.actions[]? | select(.kind == "manual-command") | .command' 2>/dev/null)
  LABELS_MANUAL=$(count_kind manual-command)
  LABELS_DEGRADED_AT=$(printf '%s' "$labels_sync_json" | jq -r '.degradedAt // "unknown"' 2>/dev/null || printf 'unknown')
else
  LABELS_STATE=applied
  LABELS_CREATED=$(count_kind create)
  LABELS_RENAMED=$(count_kind rename)
  LABELS_DESC=$(count_kind drift-description)
  LABELS_DRIFT=$(count_kind drift-color)
fi
rm -f "$labels_sync_err"

printf 'state=%s created=%s renamed=%s descriptions=%s drift=%s manual=%s degradedAt=%s\n' \
  "$LABELS_STATE" "$LABELS_CREATED" "$LABELS_RENAMED" "$LABELS_DESC" "$LABELS_DRIFT" \
  "$LABELS_MANUAL" "$LABELS_DEGRADED_AT"
printf '%s\n' "$LABELS_MANUAL_CMDS"
```

Record the report's `labels` from these values. A failure here never fails the update.

## Step 9: The report

**Adopter actions from the saved CHANGELOG range.** Read it:

```bash
if [ -f "$CHANGELOG_RANGE" ]; then
  cat "$CHANGELOG_RANGE"
else
  echo "CHANGELOG_RANGE_UNAVAILABLE"
fi
```

On `CHANGELOG_RANGE_UNAVAILABLE`, leave `adopterActions` empty and say so in your reply. Otherwise take only bullets under `### Removed` or `### Changed` that carry an `**Action required:**` line or a `pnpm` command in backticks, and only while they still apply: the package a `pnpm remove` names is still in one of the project's `package.json` files, or the file an action names still exists. Record each as `{subject, command, changelog}`. Run none of them.

Write the report:

```bash
jq -n \
  --slurpfile files "$WORK_DIR/entries.jsonl" \
  --arg baseline "$BASELINE" --arg latest "$LATEST" --arg latestTag "$LATEST_TAG" \
  --arg backupDir "$BACKUP_DIR" \
  --argjson regions "<regions object>" \
  --argjson settings "<settings object>" \
  --argjson labels "<labels object>" \
  --argjson adopterActions "<adopterActions array>" \
  '{schemaVersion: 1, baseline: $baseline, latest: $latest, latestTag: $latestTag,
    backupDir: $backupDir, files: $files, regions: $regions, settings: $settings,
    labels: $labels, adopterActions: $adopterActions}' > "$RUN_DIR/report.json"
```

Validate it, adding `--final` when the work was not split:

```bash
bash .gaia/scripts/update-gaia-report.sh validate --report "$RUN_DIR/report.json" --run-dir "$RUN_DIR" \
  --baseline-dir "$BASELINE_DIR" --latest-dir "$LATEST_DIR" --decisions "$DECISIONS"
```

Fix what each `REPORT_INVALID` line names, write the report again and repeat until `REPORT_OK`. Then reply with the report path, the count per status and the number of open items, and stop.

## Judgment-only agent (chunk 2 and later)

Your prompt names a `chunk-<k>.txt` and a `judgment-<k>.json`. Do only the three-way merge and its judgment, only for the paths in your chunk, with `WORK_DIR="$RUN_DIR/work-<k>"`, emptied first, and B chosen as in Step 6.

- **Never write A**, and make no backup. For an `auto-merged` path, copy the merged file to `$RUN_DIR/candidates/<path>.auto` and set `autoCandidate` to `candidates/<path>.auto`. When that copy is refused, record the path as `open`, kind `write-denied`, instead.
- Build open items and their candidates as above.
- Write your entries with `jq -s '.' "$WORK_DIR/entries.jsonl" > "<judgment path>"`, and check that there is one per line of the chunk file. Reply with that path, the count per status and the number of open items.
