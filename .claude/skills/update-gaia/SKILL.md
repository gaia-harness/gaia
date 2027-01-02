---
name: update-gaia
description: Pulls the latest GAIA release into this project without clobbering customizations, with a three-way merge per file using .gaia/manifest.json classes. Trigger when the user clicks the statusline `🚀 /update-gaia` indicator or asks "update GAIA", "pull the latest GAIA", "apply the new GAIA release".
---

# Update GAIA

Merge the latest GAIA release into this project, file by file: the project's copy, the release it came from (the baseline) and the latest release. You run every step here and ask every question. One agent does the merge itself (`references/conflict-flow.md`) and writes a report; it asks nothing.

Contents: Pre-flight checks; Steps 1 to 4b; Conflict flow; Steps 9b to 9d; Quality gate; Review point; Cost record.

- **Nothing in the project changes before `Proceed`** (Step 4) except the update cache and, for the user's own claim, a fetched branch or, on a yes, a closed claim pull request. A tool below the floor is installed only on a yes. A stop before it creates no worktree.
- **The main checkout keeps its branch and files.** From Step 4 on, everything happens in the update worktree, the **acting tree**. The merge's report lives in the **run directory**, `<main checkout path>/.gaia/local/cache/shared/update-gaia/run`.
- **Type every value as a literal.** Inside a worktree session a command with `$(...)`, a shell variable in a path, or a heredoc is refused. `<NAME>` below stands for the value to type.
- **Keep following the text you have read.** The merge can overwrite these files, and the scripts in the acting tree. Read `references/conflict-flow.md` before the merge starts, and once the worktree exists call GAIA's scripts by their `<main checkout path>/.gaia/scripts/` path where a step shows it.
- **Every run that ends, at any step, records its cost** just before its last printed line: `## Cost record (run end)`.

## Pre-flight: Worktree check

Run this first:

```bash
. .gaia/scripts/main-only-lib.sh
. .gaia/scripts/update-state-line-lib.sh
gaia_refuse_if_worktree "/update-gaia" gaia_update_gaia_state_line "update/" || exit 1
```

It refuses any linked worktree except one on an `update/` branch.

## Pre-flight: Branch check

```bash
git branch --show-current
```

1. **Update worktree.** The branch starts `update/` and `bash .gaia/scripts/main-root-lib.sh --is-worktree` exits 0. Read `<worktree path>` with `git rev-parse --show-toplevel` and `<main checkout path>` with `bash .gaia/scripts/main-root-lib.sh`. Set `CREATED_WORKTREE=false`. Then run `### Provisioning wait`.
2. **Main checkout.** On `main`, `master` or any other branch: read `<main checkout path>` with `git rev-parse --show-toplevel`. Create nothing before Step 4, which makes the update worktree.

The steps below call these mode 1 and mode 2.

## Step 1: Read baseline version

```bash
cat .gaia/VERSION 2>/dev/null || echo MISSING
```

Missing: stop and say "No `.gaia/VERSION` found, this project was not scaffolded from GAIA, or the marker was deleted. Run `/gaia-init` on a fresh `create-gaia` scaffold first." Otherwise this is `BASELINE` (such as `2.0.0`), and `BASELINE_TAG` is `v<BASELINE>`.

**Local builds.** When the command carries `--local <tarball>`, or `.gaia/VERSION-dev` exists here, read `references/local-bundle.md` now. It replaces or adds to several steps below: at each step, apply the section it has for that step. Every other run ignores that file.

## Step 2: Resolve latest release

```bash
gh release list --repo gaia-harness/gaia --limit 1 --json tagName --jq '.[0].tagName'
```

This is `LATEST_TAG` (such as `v2.0.1`); `LATEST` is the same without the `v`. Without `gh`:

```bash
curl -fsSL https://api.github.com/repos/gaia-harness/gaia/releases/latest | jq -r .tag_name
```

If both fail, stop and ask the user for the target version.

## Step 3: Compare versions

In mode 1, go to `### Step 3, worktree run in place` first.

- **`LATEST` equals `BASELINE`.** When `git diff --quiet HEAD -- .gaia/VERSION` exits non-zero, an earlier run applied the update and never committed it: say so, tell the user to review `git diff` and commit it (or run `git checkout -- .gaia/VERSION` and re-run to start over), and exit. Otherwise print "You are up to date on GAIA v<BASELINE>." and exit.
- **`LATEST` is lower.** Warn that the project is ahead of the latest release and exit. Never downgrade.
- **`LATEST` is higher.** Look for an earlier run's branch, below.

### Step 3, main checkout: classify the update branch

```bash
bash .gaia/scripts/update-gaia-branch-state.sh classify --tag <LATEST_TAG> --latest <LATEST>
```

- **`NONE`**: a fresh run. Continue to the pull check.
- **`RESUME_IN_WORKTREE <branch> <path>`**: an earlier run stopped partway. Tell the user this run resumes in that worktree and repeats the merge and the questions. Continue to the decision log check.
- **`RESUME_ADD_WORKTREE <branch>`**: the same, in a worktree Step 4 adds for the branch. Continue to the decision log check.
- **`APPLIED_UNCOMMITTED <branch> <path>`**: say the update is applied but not committed, with the branch and path. The user re-runs `/update-gaia` inside that worktree, which runs the quality gate and the review point and then opens the PR. Exit. Never resume the merge from here.
- **`COMMITTED <branch> <path or ->`**: read the PR with `gh pr list --head <branch> --state all --json number,state,url`. Report the branch, the PR's state or that there is none, the worktree path, and the removal commands from the worktree notice (only `git branch -D <branch>` when the path is `-`). For a `MERGED` PR the next step is pulling the default branch instead. Exit.

### Step 3, worktree run in place

- **The branch's tag carries `-dev.` and the command has no `--local`** (such as `update/v2.4.0-dev.<sha>-...`): an unfinished local sync. Stop, and tell the user to re-run `/update-gaia --local <tarball>` here with the tarball it was started from. Do not suggest removing it.
- **Any other branch that does not start `update/<LATEST_TAG>-`**: the worktree updates to another release. Stop, print the worktree notice, and tell the user to remove it and re-run from the main checkout.

Otherwise:

```bash
bash .gaia/scripts/update-gaia-branch-state.sh classify --tag <LATEST_TAG> --latest <LATEST> --branch <current branch>
```

- **`RESUME_IN_WORKTREE`**: continue to the decision log check.
- **`APPLIED_UNCOMMITTED`**: go to `## Quality gate`.
- **`COMMITTED`**: go to Step 11.

## Pre-flight: Pull check

Only in mode 2 after `NONE`:

```bash
bash .gaia/scripts/update-claim.sh origin-version --tree <main checkout path>
```

When it prints `ORIGIN_VERSION <x.y.z>` above `BASELINE`, a teammate's update is already on origin: follow `references/pull-mode.md` with caller `update-gaia`, and this run ends there. Record its cost before pull mode's offer to continue. Otherwise, or on exit 3, continue.

## Pre-flight: Decision log check

`.gaia/update-decisions.json` holds the user's answers from earlier updates. Run these in the checkout the run starts in:

```bash
bash .gaia/scripts/update-decisions.sh check --file <starting checkout>/.gaia/update-decisions.json
```

Exit 1: relay both lines and stop. `DECISIONS_ABSENT`: continue to the claim check. `DECISIONS_OK`:

```bash
bash .gaia/scripts/update-decisions.sh deferred-tags --file <starting checkout>/.gaia/update-decisions.json
```

```bash
bash .gaia/scripts/update-decisions.sh deferred --file <starting checkout>/.gaia/update-decisions.json
```

The first prints the **extra baseline tags**, oldest first: releases that items put off with "Decide later" still need. The second prints those items, `DEFERRED <baselineTag> <path> [<key>]`. Keep both. From Step 4b on, use the acting tree's copy of the log.

## Pre-flight: Claim check

Read `references/claim-flow.md` `## Claim check` and follow it, in every mode. A teammate's claim stops the run.

## Step 3b: Refuse a 1.x baseline

```bash
bash .gaia/scripts/update-gaia-preflight.sh refuse-1x --baseline <BASELINE>
```

On `REFUSED`, relay the message. For a 1.x baseline, ask with `AskUserQuestion` (header `1.x baseline`) `Run it (Recommended)` or `Stop`. Only on `Run it`, run the printed command and follow the note it extracts. Either way this update ends here.

## Step 3c: Download and verify the bundles

Tell the user the extra baseline tags, if any, and add one `--extra-tag <tag>` for each:

```bash
bash .gaia/scripts/update-gaia-preflight.sh verify-bundles --baseline <BASELINE> --latest-tag <LATEST_TAG>
```

Keep `BASELINE_DIR`, `LATEST_DIR` and each `EXTRA_DIR=<tag>:<path>` as printed. Any failure stops the run, and a re-run starts clean:

- **`FETCH_FAILED` or `CHECKSUM_MISSING`** names the tag. The latest release: re-run once it is reachable. The baseline: no merge is possible without it, so the user compares and copies changes by hand.
- **`VERIFY_FAILED <tag>`**: the download does not match its checksum. Never use it. A second mismatch means a damaged or tampered release, which the user reports to GAIA.
- **Any of them for an extra baseline tag**: name the deferred paths with that tag. The user re-runs later, or merges those paths by hand, deletes their entries from `.gaia/update-decisions.json`, commits and re-runs.

## Step 3c2: Check the toolchain

```bash
bash <LATEST_DIR>/.gaia/scripts/toolchain-check.sh
```

Exit 0: continue, saying nothing. Exit 1: follow `## Below a floor` in `.claude/skills/gaia/references/toolchain.md` with this command. If that stops, or on any other exit, stop: the user re-runs once the tool is updated.

## Step 3d: Select migration notes

```bash
bash .gaia/scripts/update-gaia-preflight.sh select-notes --latest-dir <LATEST_DIR> --baseline <BASELINE> --latest <LATEST>
```

- **`NOTES_FAILED`**: relay the lines and stop.
- **`AFTER_MERGE <version> <path>`** lines, or none: keep them for Step 9b and continue.
- **`BLOCKING <version> <path>`**: this note replaces the update up to its version. Name it, and list the `AFTER_MERGE` notes, which are followed after its merge step and before its version write. Ask with `AskUserQuestion` (header `Blocking`) `Follow it now (Recommended)` or `Stop`. On yes, follow the note from that path; it does its own merge and version write, and the user re-runs `/update-gaia` afterwards. Either way this update ends here.

## Step 4: Show the release notes and confirm

With extra baseline tags, add `--save-from <the oldest one, without its v>`:

```bash
bash .gaia/scripts/update-gaia-preflight.sh changelog --baseline <BASELINE> --latest <LATEST> --latest-tag <LATEST_TAG>
```

Print all of it to the user, and name each `AFTER_MERGE` note as one this run follows after the merge. Then ask with `AskUserQuestion`:

- **Header**: `Update`
- **Question**: "Update GAIA from v<BASELINE> to <LATEST_TAG>?"
- **Options**: `Proceed (Recommended)` / `Abort`

On `Abort`, exit.

### Step 4, on Proceed: the update worktree

In mode 1, the worktree exists: go to the claim, below.

- **Fresh run.** Mint `<branch-name>` in the main checkout with `bash .gaia/scripts/branch-name-lib.sh name update <LATEST_TAG>`. Call `EnterWorktree({name: "<branch-name>"})`, then rename its branch by `.claude/skills/gaia/references/isolation.md` `## Worktree creation`, whose `RESOLVED_ROOT` is `<worktree path>`. Set `CREATED_WORKTREE=true`.
- **`RESUME_IN_WORKTREE`.** Enter that worktree by `isolation.md` `### Resume`: never check the branch out, and never create another worktree. Set `CREATED_WORKTREE=false`.
- **`RESUME_ADD_WORKTREE`.** Run the call below from the main checkout, then `EnterWorktree({path: "<the path after ADDED>"})`. When the main checkout holds a `.gaia-backup/`, tell the user it has that run's backups, and leave it. Set `CREATED_WORKTREE=false`.

```bash
bash .gaia/scripts/update-gaia-branch-state.sh add-worktree --branch <branch>
```

**The worktree notice.** Print it now, and again at every later stop:

```text
Update worktree: <worktree path>
Branch: <branch>
To discard it, run from the main checkout (<main checkout path>):
  git worktree remove --force <worktree path>
  git branch -D <branch>
Warning: --force discards any uncommitted changes in the worktree.
```

When `CLAIM_PR` is set, add `gh pr close <CLAIM_PR> --delete-branch` before the removal commands.

**The stop rule.** Any stop from here until Step 11 pushes keeps the worktree, the run directory and the claim PR, and prints the notice. Remove nothing yourself, except what a lost claim race releases. After Step 9d wrote the version, the next step for the user is re-running `/update-gaia` inside the worktree.

**Baseline check.** On a fresh run, `cat .gaia/VERSION` in the worktree must print `<BASELINE>`. If not, the local default branch and origin differ: stop, print what each holds, and tell the user to pull or push the default branch and re-run.

Then run the provisioning wait. Unless the claim check was skipped, follow `references/claim-flow.md` `## Claim after Proceed`.

### Provisioning wait

```bash
bash <main checkout path>/.gaia/scripts/provision-wait.sh --tree <worktree path>
```

- `FINISHED`: continue. `STILL_RUNNING`: call it again.
- `INSTALL_FAILED`: stop when `CREATED_WORKTREE=true`; otherwise report it and continue.
- Anything else: stop.

A stop also gives the `Log:` path and the next step: read the log, then re-run `/update-gaia` inside the worktree.

## Step 4b: Prune prior-run artifacts

In the acting tree. Add one `--keep-tag <tag>` per extra baseline tag, and `--resume` in mode 1 and on every resumed run: it keeps `.gaia-backup/`, the only copy of what the stopped merge overwrote.

```bash
bash .gaia/scripts/update-gaia-preflight.sh prune --baseline <BASELINE> --latest-tag <LATEST_TAG>
```

## Conflict flow: dispatch, questions, decisions, follow-ups

Read `references/conflict-flow.md` in full and follow it. It returns here with every answer applied and recorded.

## Step 9b: Follow the after-merge notes

Read each `AFTER_MERGE` note from its path, in order, and follow it. A note may ask the user, and repeating one is safe. One that cannot be completed stops the run.

## Step 9c: Carry new setup features

With the working directory at the acting tree:

```bash
bash <main checkout path>/.gaia/scripts/update-gaia-drift.sh --features <LATEST_DIR>/.gaia/setup-features.json
```

```bash
jq -r '.features[] | select(.scope == "machine") | .id' <LATEST_DIR>/.gaia/setup-features.json
```

The second lists the release's machine-scope ids. A machine-scope feature is never applied, asked or recorded inside the update worktree: for each `APPLY` or `ASK` line of the first call whose id is in that list, only keep the id for the summary, and the cleanup after the merge runs it in the main checkout (`.claude/skills/gaia/references/work-lifecycle.md`, `### Leftover-file cleanup after an update merge`). Take every other line the first call printed, in order:

- **`APPLY <id> <reference>`**: follow the reference with no question, then `.gaia/cli/gaia setup record <id> applied`.
- **`ASK <id> <reference>`**: ask once with `AskUserQuestion`, the reference's recommended answer first, then `.gaia/cli/gaia setup record <id> <applied|declined|not-applicable>`. Record nothing for a dismissed question.
- **`OWED_ADMIN <id>`**: needs a repository admin. Only report it.
- **`SETUP <id>`**: report it as "run /setup-gaia". For `required-ci-checks`, report instead that the default branch may not require every CI check GAIA lists, and that a repository admin runs `/setup-gaia` once this update is merged. For `merge-approval`, report instead that Claude can wait for a person's approval before each merge, that this is off, and that a repository admin decides it with `/setup-gaia` on the default branch once this update is merged.
- **`DRIFT_FAILED <reason>`**: report it and continue.

A feature that fails to apply or record is reported as failed, and the next run tries it again.

## Step 9d: Record the update

Run these in the acting tree, in this order, as separate calls:

```bash
GAIA_MANIFEST_WRITE=release cp <LATEST_DIR>/.gaia/manifest.json .gaia/manifest.json
```

```bash
.gaia/cli/gaia ping --event update --from <BASELINE> --to <LATEST> || true
```

```bash
bash <main checkout path>/.gaia/scripts/fitness-blend-record.sh record --main-root <main checkout path> --tree <acting tree> --report <run dir>/report.json --decisions <acting tree>/.gaia/update-decisions.json --tag <LATEST_TAG>
```

```bash
echo <LATEST> > .gaia/VERSION
```

A failed `cp` stops the run before the others. A failed third call, or a missing script, is only reported. The version is written last, because it is what marks the update as applied: a run that stops earlier resumes. Items still deferred never hold it back.

Then clear the statusline's update notice. Report a failure and continue:

```bash
bash <main checkout path>/.gaia/scripts/update-check-bust.sh --cache <main checkout path>/.gaia/local/cache/shared/update-check.json --mode gaia --version <LATEST>
```

The cleared outdated count and update notice stay cleared for up to 6 hours while the update is not on the main checkout, though a release newer than `<LATEST>` still shows. The other cached values wait for a later refresh, which the update reaching the main checkout forces (header of `.gaia/scripts/check-updates.sh`).

Keep for the summary:

- each migration note followed, by version and path;
- the setup features applied, asked (with the answer), owed by an admin, failed, and handed to `/setup-gaia`, and any `DRIFT_FAILED` reason;
- the machine-scope features deferred to the main checkout, each by id.

## Quality gate

Run every step of `wiki/decisions/Quality Gate.md` in the acting tree, with its auto-fixes, leaving none to the commit hook or the audit: the review point shows the results. Stop before its step 10: `## Review point` asks the one commit question.

Red: ask with `AskUserQuestion` (header `Gate red`), the failing output in the question, `Fix it now (Recommended)` or `Stop here`. Fix it, then run again what the page says to after a fix, twice at most. Still red after that: show the failing output and stop. The update stays uncommitted in the worktree.

## Review point

Run the provisioning wait again. Then show the summary, from `<run dir>/report.json` and this run's steps (from the diff alone when the report is gone; say so):

- the number of files per status, and the backup directory;
- every `auto-merged` file by name: the user changed it, GAIA changed it, and both changes were combined with no question;
- every key `applied`, `keptRemoved` and `removedUpstream` in each `field-aware` entry;
- every answer, and every item still deferred, from this run or an earlier one;
- the follow-ups run, and any that failed with its command;
- the rows of `## Summary rows` in `references/merge-report.md`, which a run that skipped the merge reads now;
- the notes and setup features kept in Step 9d, the quality gate's result, with a dev smoke step that skipped named as skipped, and the provisioning `Log:` path.

Show the change, untracked files included:

```bash
git -C <acting tree> diff HEAD --stat
```

```bash
git -C <acting tree> status --short
```

```bash
git -C <acting tree> diff HEAD
```

Then ask once with `AskUserQuestion`:

- **Header**: `Commit`
- **Question**: "Commit this update?"
- **Options**: `Commit (Recommended)` / `Not yet`

Never commit without the answer `Commit`. On `Not yet`, or a commit a hook refuses, stop. On `Commit`:

```bash
git -C <acting tree> add -A
```

```bash
git -C <acting tree> commit -m "chore(gaia): update to <LATEST_TAG>"
```

### Step 11: Open a pull request

`<default branch>` comes from `git -C <acting tree> symbolic-ref --quiet --short refs/remotes/origin/HEAD`, which prints `origin/<name>`. When it prints nothing, use `main` or `master`, whichever origin has. Run these one at a time and stop at a failure:

1. `git -C <acting tree> fetch origin <default branch>`
2. `git -C <acting tree> show <branch>:.gaia/VERSION` must print `<LATEST>`; if not, the update is not committed on this branch.
3. `bash <main checkout path>/.gaia/scripts/update-claim.sh list --tree <main checkout path>`, read by `references/claim-flow.md` `## Step 11: the claim-aware pull request`. A teammate's claim on another branch stops the run before the push.
4. `git -C <acting tree> push -u origin <branch>`. Never force it.
5. With `CLAIM_PR` set, that section updates its PR. Otherwise look for an open one with `gh pr list --head <branch> --state open --json number,url`; the push has updated it. With none, run `gh pr create --draft --base <default branch> --head <branch> --title "chore(gaia): update to <LATEST_TAG>" --body "Pulls GAIA <LATEST_TAG> into the project. Per-file outcomes are in the update summary above."`.
6. Print the worktree notice. The PR Merge Workflow merges the PR and cleans up later.

If the push or `gh` fails, give the user git's error and the branch and base to open the PR by hand. Once the PR is open, remove the run directory:

```bash
rm -rf <main checkout path>/.gaia/local/cache/shared/update-gaia/run
```

### Step 12: The leftover-file cleanup

Run no cleanup here: the main checkout still holds the old release. Tell the user that merging the PR through Claude also offers to delete the leftover `.gaia/local` state of retired features and carries the machine-scope setup features Step 9c deferred (`.claude/skills/gaia/references/work-lifecycle.md`, `### Leftover-file cleanup after an update merge`). After a merge made elsewhere, `/setup-gaia` from the main checkout carries those features.

## Cost record (run end)

Apply `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `update-gaia`, once per run: when it finishes, and at every earlier stop, exit, refusal or `Abort`.
