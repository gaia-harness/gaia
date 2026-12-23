# /gaia-cleanse apply (Stage 2)

Carry out the report's actions, check that they landed, file the out-of-scope findings and close the report. When a check fails, skip the action and report it: never look for the "right" target, and never invent a replacement.

Contents: Set up; Step 5, Apply; File the out-of-scope findings; Close the report.

## Set up

```bash
TREE_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-$(pwd)}")"
PROJECT_ROOT="$(bash "$TREE_ROOT/.gaia/scripts/main-root-lib.sh" "$TREE_ROOT" 2>/dev/null || printf %s "$TREE_ROOT")"
MEMORY_DIR="$HOME/.claude/projects/$(echo "$PROJECT_ROOT" | sed 's/[^A-Za-z0-9-]/-/g')/memory"
AGENT_MEMORY_DIR="$HOME/.claude/agent-memory"
```

**Which copy you write.** The report names paths under `$PROJECT_ROOT`, the main checkout. You write `$TREE_ROOT`, which may be a worktree: read, check and write every repository path at the same relative place under `$TREE_ROOT`, and run `git` there. Paths under `$MEMORY_DIR` are used as written. The report and everything else under `.gaia/local/` stays under `$PROJECT_ROOT`.

1. Run `bash .gaia/scripts/knowledge-inventory.sh relocate-reports`, then take the newest `$PROJECT_ROOT/.gaia/local/cleanse/KNOWLEDGE-*.md` whose `status:` is `draft`, `applied-partial` or `scoped-partial`. None: print `no fresh report, run /gaia-cleanse first` and stop. By its modification time:
   - over 72 hours old: print `draft too old (>72h), re-run /gaia-cleanse` and stop
   - over 24 hours old: print a warning with its age, and go on
2. Its `project_root`, `memory_dir` and `agent_memory_dir` must equal the values above. If one differs, print which and stop.
3. When `git rev-parse HEAD` differs from its `git_head`, print a warning and go on. On a retry, actions marked `[~]` or `[!]` count as unchecked: set them back to `[ ]` and drop the old reason, but leave `[!]` `unverified` as it is. Then mark every `[ ]` action on a file that `git status --short` lists `[~]`, reason `dirty`.

## Step 5, Apply

Take the unchecked actions in this order: shrink (`type: replace`), promote, delete, delete-entry. For each one, first run the checks. The first that fails decides the mark, and nothing is written:

| Check | When it fails |
|---|---|
| The action named by `depends_on` is marked `[x]` | `[~]` `paired action <id> not applied` |
| **Owner:** `bash .gaia/scripts/knowledge-inventory.sh classify --root "$PROJECT_ROOT" <files as the report names them>` answers `project-memory` or `adopter` for each file the action writes, and agrees with `owner:` | `[~]` `owner drift` |
| Each `adopter` file is on the `Owner-approved files:` line | `[~]` `owner declined` |
| The action does not edit a CLAUDE.md file, rule, skill, command or agent because of a conflict | `[~]` `conflict` |
| The file at `owner_path` exists, for `grounds: cross-file-duplicate` | `[~]` `owner missing` |
| The file the action changes exists (a `create_new` page does not yet) | `[!]` `target missing` |
| The sha256 of `path` equals `expect_sha256`, that of `source_path` equals `source_expect_sha256` | `[~]` `sha drift` |
| `expect` and `before` are in `path` word for word, `target_expect` in `target_page`, `source_before` in `source_path` | `[~]` `snippet drift` |
| The `reason` of a memory `delete`, or of a `delete-entry` with no `depends_on`, names the wiki page that holds the fact or, for a stale entry, what is gone | `[~]` `no reason` |
| A promote's `source_action` is `delete`, `replace` or `keep`, and `replace` has `source_before` and `source_after` | `[!]` `unknown source_action` |

A field the block does not have is not checked. The files an action writes are its `path`, or a promote's `target_page` and, unless `source_action` is `keep`, its `source_path`.
<!-- gaia:maintainer-only:start -->

In the GAIA source repo, `owner: maintainer` passes both owner checks, with no entry on the `Owner-approved files:` line, only when the action has `grounds: cross-file-duplicate`, every file it writes is `gaia-shipped`, and `.claude/rules/maintainers/harness-triage-threshold.md` exists.
<!-- gaia:maintainer-only:end -->

An action still marked `[!]` `unverified` may be written already, whole or in part. See which of its parts are in place, and do only the missing ones. A `body` or `index_entry` that its page holds reworded or in part is not missing: write nothing and leave the mark. First run the table's checks, except those on a file whose part is in place, and check that the `git status --short` of Set up step 3 did not list a file a missing part writes or removes. When one fails, leave the mark.

Then apply it:

- **`delete`**: remove the file.
- **`delete-entry`**: remove the `expect` block.
- **`replace`**: swap `before` for `after`. When `before` appears more than once, add text around it until it is unique.
- **`promote`**: do the `target_action`, add `index_entry` to its section of `wiki/index.md`, and touch the source last: remove it, swap `source_before` for `source_after`, or leave it.

Mark the checkbox in the report: `[x]` done, `[~]` skipped, `[!]` failed, with the reason on the same line.

### Check that it landed

For each `[x]`; one that fails becomes `[!]` `unverified`:

- **`promote`**: the `body` is in `target_page`. Its source is gone (`delete`), or holds `source_after` and has a new sha256 (`replace`). `source_before` may still be elsewhere in it.
- **`delete`, `delete-entry`**: the file or the block is gone.

After a shrink of the root `CLAUDE.md`, run `.gaia/cli/gaia fitness check --json --scope all --only claudemd.budget`, and say so when it is still over budget. That changes no mark.

## File the out-of-scope findings

File every entry of the report's `## Out-of-scope findings` as an issue. Never fix one. `None.` means there is nothing to do.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before filing a finding on a harness path, Read `.claude/maintainers/harness-triage-threshold.md`; file none it waives, and name each waived one in your summary so the PR body lists it under `## Waived below triage threshold (not filed)`.
<!-- gaia:maintainer-only:end -->

Write each finding as JSON to `.gaia/local/cleanse/finding-<unique>.json`, with one outcome file for the run:

```bash
bash .gaia/scripts/file-tech-debt.sh file --finding .gaia/local/cleanse/finding-<unique>.json --outcome-file .gaia/local/cleanse/filing-outcomes-<unique>.jsonl
```

`.claude/skills/file-tech-debt/SKILL.md` has the fields, what each answer means and when to delete the finding file. `member` is `gaia-cleanse`. `difficulty` goes in as `grade`, `security_sensitive` as `security`, unchanged whatever the class, and `severity` as `issue_severity`, capitalized. Add a `title`. The other fields keep their names.

`matched <n>` counts as deduped, not as filed. For `refused-authored`, follow `wiki/concepts/Audit Disposition and Debt Fix.md` (`## Findings on lines the branch wrote`). List `absent`, `transient` and `failed` as not filed, and go on. Of a diverted finding, report only the count and the record's path.

## Close the report

Set its `status:`: `applied` when every action is `[x]`, else `applied-partial`. When its `scope:` is not `full`, write `scoped-applied` or `scoped-partial`.

Then clear the statusline nudge:

```bash
CACHE="$PROJECT_ROOT/.gaia/local/cache/shared/update-check.json"
if [ -f "$CACHE" ]; then
  if command -v jq >/dev/null 2>&1; then
    tmp="$(mktemp)"
    jq '.cleanseNudge = false | .cleanseNudgeReason = "" | .checkedAt = 0' "$CACHE" > "$tmp" && mv "$tmp" "$CACHE"
  else
    rm -f "$CACHE"
  fi
fi
```

End with this summary, and the report's `Report-only` list:

```
applied: {n} shrink · {n} delete-entry · {n} promote · {n} delete | skipped: {n} | failed: {n}
out-of-scope: filed {n} · diverted {n} · deduped {n} · not filed {n}
diff footprint:
{git status --short}
```
