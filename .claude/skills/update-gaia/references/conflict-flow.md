# update-gaia: conflict flow

You, the orchestrator, follow this between Step 4b and Step 9b of `../SKILL.md`. Read it in full first: the merge can overwrite it. The stop rule is the one in `../SKILL.md` Step 4.

Contents: Prepare and dispatch; Questions; Apply answers; Follow-ups.

Run every command with the working directory at the acting tree. `<run dir>` is `<main checkout path>/.gaia/local/cache/shared/update-gaia/run`. Write into it only through Bash: Edit and Write refuse it from a worktree.

## Prepare and dispatch

Prepare the run directory, once per run:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh prepare --run-dir <run dir>
```

Copy the agent's instructions out of the merge's way. Every agent reads these copies:

```bash
cp <acting tree>/.claude/skills/update-gaia/references/merge-execution.md <run dir>/instructions/merge-execution.md
```

```bash
cp <acting tree>/.claude/skills/update-gaia/references/merge-generated.md <run dir>/instructions/merge-generated.md
```

```bash
cp <acting tree>/.claude/skills/update-gaia/references/merge-report.md <run dir>/instructions/merge-report.md
```

Read `<run dir>/instructions/merge-report.md` in full. When `jq -c .regions` on either release's `.gaia/manifest.json` prints anything but `null` or `[]`, read `<run dir>/instructions/merge-generated.md` too.

Get `<n>`, the number of entries the report must hold:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh expect-count --baseline-dir <BASELINE_DIR> --latest-dir <LATEST_DIR> --decisions <acting tree>/.gaia/update-decisions.json
```

Split the files both sides changed, adding one `--extra <tag>=<path>` per `EXTRA_DIR` line:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh chunk --tree <acting tree> --baseline-dir <BASELINE_DIR> --latest-dir <LATEST_DIR> --decisions <acting tree>/.gaia/update-decisions.json --run-dir <run dir> --size 25
```

It prints `CHUNKS <k> <total>`. A failure of any call above stops the run.

**The execution agent.** Dispatch one agent, on `opus` when `LATEST` has a higher major version than `BASELINE`, else on `sonnet`, with no `effort`. Its prompt holds:

- `BASELINE`, `LATEST`, `LATEST_TAG`, `BASELINE_TAG`, `BASELINE_DIR`, `LATEST_DIR` and every `EXTRA_DIR` line;
- `RUN_DIR`, and `DECISIONS`: `<acting tree>/.gaia/update-decisions.json`;
- `CHANGELOG_RANGE`: `.gaia/local/cache/shared/update-gaia/<LATEST_TAG>/changelog-range.md`;
- when `<k>` is 2 or more, `<run dir>/chunk-1.txt` as the only paths it judges;
- the acting tree as its working root, where every relative path starts, and no command against another checkout;
- "Read `<run dir>/instructions/merge-execution.md` and `<run dir>/instructions/merge-report.md` in full before you start, and follow them exactly. Write the report, a JSON object whose `files` key is an array, to `<run dir>/report.json` with Bash. Ask nothing. Return only the count per status, the number of open items and the report path."

When it has finished, classify its report:

```bash
bash <main checkout path>/.gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <run dir>/report.json --report-key files --expect-count <n>
```

Exit 1 means no usable report. Delete it with `rm -f <run dir>/report.json` and dispatch once more. After a second exit 1, do the merge yourself from the same instructions. Never reset the acting tree: the merge is safe to repeat on a half-merged one. Exit 2 is a mistake in the call.

**More chunks.** For each chunk 2 to `<k>`, run `rm -f <run dir>/judgment-<c>.json`, then dispatch an agent on the same model, all in parallel. Its prompt holds the same inputs, `<run dir>/chunk-<c>.txt` as its only paths, and: "Read the same two files in full and follow the `Judgment-only agent` section. Write `<run dir>/judgment-<c>.json` with Bash, a JSON array with one entry per path. Never write the acting tree. Ask nothing." Classify each as above, without `--report-key`, with the chunk file's line count as `--expect-count` and the same single retry. Then fold them all in, one `--judgment` followed by every file:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh merge-judgments --report <run dir>/report.json --judgment <run dir>/judgment-2.json
```

**Validate** before anything from the run directory reaches the acting tree:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh validate --final --report <run dir>/report.json --run-dir <run dir> --baseline-dir <BASELINE_DIR> --latest-dir <LATEST_DIR> --decisions <acting tree>/.gaia/update-decisions.json
```

`REPORT_OK`: continue. `REPORT_INVALID schemaVersion must be 1`: delete the report and every judgment file, do the whole merge yourself and validate again. Any other failure, or a second one: relay the lines and stop, copying nothing.

Then copy in the clean merges the chunk agents made:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-report.sh apply-auto --report <run dir>/report.json --run-dir <run dir> --tree <acting tree>
```

A failure here, or in `merge-judgments`, stops the run.

## Questions

Ask the user about every item in every entry's `items`, up to four per `AskUserQuestion` call. Never skip one or answer for the user. The user's file stays as it is until the answer.

- **Options** in the item's order, the first with ` (Recommended)`. Give the item's `reason` when the recommendation is not obvious or a write was refused, and put the combined lines in a `combine` option's `preview`.
- **Wording**: `<path>: you changed <adopterChange>. GAIA <LATEST> changed <gaiaChange> because <changelogReason, or "no CHANGELOG entry names this file">. Combine them?` When the recommended option is not `combine`, end with that option as the question: "Use 5.4.2, the higher version?", "Remove it?", "Keep yours?". Name a field item's `key` after the path, and add an item's `suggestion`.
- **An `absent-baseline` item**: `<path>: this file is yours, and GAIA <LATEST> now ships its own file at the same path, which <gaiaChange>. Keep yours?` Always give its `reason`.
- **A `write-denied` item**: `<path>: copying in GAIA <LATEST>'s change was refused, so your file is unchanged. The change: <gaiaChange>. Take GAIA's?` When `adopterChange` is not "nothing", add that taking it keeps the user's own edits. The option descriptions say what each one does: `Take GAIA's` asks for the approval again and then writes the file; `Keep mine` leaves the file as it is, and this change is not offered again; `Decide later` leaves the file as it is, and the next update tries again. With nobody to answer, it is `Decide later`, never `Keep mine`.
- **`earlierDecision`** adds a first sentence. For `keep`: "In 2.0.4 you kept yours over GAIA's; GAIA <LATEST> revised it again: <gaiaChange>." For `blend`: "In 2.0.4 you combined yours with GAIA's; GAIA <LATEST> revised it again: <gaiaChange>."
- **A dismissed question is `Decide later`.** A typed answer that names no option: discuss it, then ask again.

## Apply answers and record decisions

In the acting tree, one plain command per answer:

- **An option with a `candidate`**: `cp <run dir>/<candidate> <acting tree>/<path>`.
- **Take GAIA's without a `candidate`**, only on a `write-denied` item whose `adopterChange` is "nothing": `cp <LATEST_DIR>/<path> <acting tree>/<path>`.
- **An option with a `value`**: write it to the item's `key` with the Edit tool, keeping the file's formatting.
- **Remove**: copy the file to the same path under `<acting tree>/<backupDir>/` first, then `rm` it.
- **Keep mine and Decide later**: change nothing.

GAIA guards `.claude/settings.json`, so writing an answer there may ask the user to approve. That prompt is expected. When the write is refused, do not try it again, write the file by another route or ask the question again: the file stays as it is, the item's decision is `deferred` whatever the answer was, and the summary says that the file was not updated.

Then bring the decision log in line with the tree:

```bash
bash <main checkout path>/.gaia/scripts/update-decisions.sh reconcile --file <acting tree>/.gaia/update-decisions.json --tree <acting tree> --latest-dir <LATEST_DIR> --report <run dir>/report.json --latest-tag <LATEST_TAG>
```

and record every item asked, one call each:

```bash
bash <main checkout path>/.gaia/scripts/update-decisions.sh record --file <acting tree>/.gaia/update-decisions.json --path <path> --key <key> --decision <decision> --tag <LATEST_TAG> --baseline-tag <baselineTag>
```

`<decision>` is the chosen option's `decision`, or `deferred` for a dismissed question or a refused write. Leave out `--key` when the item has none. `<baselineTag>` is the file entry's. `RECORD_REFUSED` stops the run.

## Follow-ups

Run these in order. A failure is reported in the summary and stops nothing.

1. **Lockfile.** `<LATEST_DIR>/.gaia/cli/gaia update lockfile-command --root <acting tree>` prints `dedupe`, `install` or `none`. Run `pnpm -C <acting tree> dedupe` or `pnpm -C <acting tree> install`, once, as it says.
2. **Regions**, only when a release declares any: `## After the answers` in `merge-generated.md`.
3. **Settings.** When an answer changed `.claude/settings.json` or a file under `.claude/skills/gaia-usage/`, or the report's `settings.state` is not `regenerated`, run `./.gaia/cli/gaia packages sync-settings`, then `bash .gaia/scripts/check-settings-drift.sh`. Its summary row: `merge-report.md` `## Summary rows`, **Package settings**. Never edit a package's generated `.claude/settings.json` or its copy of `.claude/skills/gaia-usage/`.
