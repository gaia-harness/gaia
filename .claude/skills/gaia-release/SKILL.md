---
name: gaia-release
description: Maintainer-only. Cuts a new GAIA release. Bumps the version, graduates the CHANGELOG, regenerates the manifest, opens the release PR, then tags on merge.
disable-model-invocation: true
argument-hint: "patch|minor|major"
---

Contents: Required argument; Pre-flight: Worktree check; Workflow; Recovery: I tagged on the wrong commit.

Cut a new GAIA release. Thin orchestrator over the `.gaia/cli/gaia-maintainer release` CLI namespace, which owns every deterministic step (preflight checks, semver bump, CHANGELOG graduation, manifest regen, commit + tag dance). This command sequences the CLI subcommands and surfaces user-facing prompts where human judgment is required.

This command is **maintainer-only**: it and the `gaia-maintainer` binary are release-excluded.

> [!important] `main` is protected
> Direct pushes to `main` are blocked. The release commit lands on a release branch, goes through a PR, and the tag is created on the squash commit _after_ it lands on `main`. When the release PR's whole change is release bookkeeping (Steps 2 and 5 to 7, nothing else) and it was cut from main's green head, it takes the release fast path: each required job that uses `.github/actions/gaia-release-fast-path` runs `release manifest --check` in place of its suite and reports green in about a minute, `Shellcheck (tracked *.sh + *.bats)` still lints the whole tree, and the audit resolver names no member (Step 9). Any other change, including bundles Step 6b rebuilt, a base main has since moved past, or a main that is not green, runs every gate in full: expect `Vitest and Playwright`, `Run Chromatic`, and `Vitest (.gaia/cli)`, the last on its full typecheck, lint, vitest, and bundle-freshness path, since a release PR bumps root `package.json`, which that job's paths filter lists. See `wiki/concepts/Release Workflow.md` (Cutting a release).

## Required argument

Invocation: `/gaia-release patch|minor|major`. The argument is the **sole authority** for the version bump.

If the argument is missing, including when `/gaia-release` is reached as part of a larger batch of work ("ship this then release", a multi-step plan that ends in release, a chained workflow), **STOP and ask the maintainer via `AskUserQuestion`** before any preflight / branch / commit step. Do not infer the bump from commit prefixes, diff size, or the `gaia-maintainer release bump` proposal.

The conventional-commit scan proposes at least `minor` for a `feat:` commit and `major` for a breaking one, but any release can carry either.

## Pre-flight: Worktree check

This command bumps `.gaia/VERSION`, opens the release PR and tags its squash commit, all main-checkout operations that must never run from a feature worktree branch. If invoked from a linked worktree, reject hard: `gaia_refuse_if_worktree` (`.gaia/scripts/main-only-lib.sh`) asks the shared resolver which tree this is and refuses out loud, naming the main checkout, when the answer is a worktree.

Detection (run this first, before anything else):

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/gaia-release" || exit 1
```

## Workflow

The CLI surface is the source of truth. The classification rules for `.gaia/manifest.json` live in code (`.gaia/cli/src/release/manifest.ts`); the on-disk manifest is the single source of truth for `/update-gaia` consumers.

### 1. Preflight

```bash
.gaia/cli/gaia-maintainer release preflight
bash .gaia/scripts/verify-required-checks.sh
bash .gaia/scripts/verify-main-green.sh
```

`verify-required-checks.sh` confirms every context in its own `REQUIRED_CONTEXTS` list is required by the default branch's live rules. Exit 1 names the contexts missing from those rules; exit 2 means it could not resolve the repository or read its rules. On non-zero, STOP and report. Report every MISSING context as printed and never register one yourself; the maintainer decides whether it is a pending ruleset step (a context the CHANGELOG or pull request names as newly required) or lost protection.

`verify-main-green.sh` refuses while main is red: an open `ci-red-main` issue, or a push-to-main run of `GAIA: Audit CI Tests` on the commit that is not `success`. A pull request runs only the bats suites its change can affect, and the full suite on main is the backstop for the rest, so a release cut from a red main can ship a defect no pull request run saw. Its header owns the exit codes. On non-zero, STOP and relay its refusal, which names the run or issue and the repair: fix main, wait for a run still in progress (`gh run watch <id>`), or rerun a flaky leg (`gh run rerun <id> --failed`). There is no bypass. Steps 10 and 11 run it again.

`release preflight` verifies: on `main`, clean working tree, and `wiki/.state.json` is current. The wiki check reads `gaia wiki state --json`: a reachable state passes on `commits_ahead === 0`; an orphaned state (`reachable:false`, the normal post-squash-merge condition, where `commits_ahead` is `0`) is judged on `drift_count`, counted from the orphaned SHA while its object is present locally and from `suggested_base` otherwise, so an un-evaluated window isn't read as a silent zero. Either way, drift that is only wiki-sync squash artifacts passes; substantive drift exits non-zero with an explanation. STOP and report; the maintainer fixes (commit, push, run bare `/gaia-wiki`, which runs sync, consolidate prompts, and lint's fix loop (which can file tech-debt issues) and lands them through its own PR, so expect it to finish before re-running `/gaia-release`).

### 2. Apply the bump

Use the maintainer's argument from "Required argument" as `<BUMP>`. The CLI's `release bump` proposal is **informational only**, print it for awareness, then proceed with `<BUMP>` regardless:

```bash
.gaia/cli/gaia-maintainer release bump            # propose only, informational
```

If the proposal disagrees with `<BUMP>`, surface the disagreement once (e.g. "CLI proposed minor from `feat(ci):` commits; you specified patch, proceeding with patch") but do not re-prompt.

Apply by path:

- **`<BUMP>` equals the proposal and is not major:** `.gaia/cli/gaia-maintainer release bump --auto` writes the proposal's version to `package.json`, `apps/web/package.json`, and `.gaia/VERSION`.
- **`<BUMP>` differs from a non-major proposal** (e.g. `patch` override of a `minor` proposal, or `minor` over a `patch` one): `--auto` would write the proposal's version, not `<BUMP>`'s. Compute NEW_VERSION = current with the requested bump applied, then write `package.json`, `apps/web/package.json`, and `.gaia/VERSION` directly (the two `package.json` versions must stay equal: a bats case fails the release PR on drift). Preserve `package.json` formatting (2-space indent, trailing newline), use `node -e "const fs=require('fs');const p=require('./package.json');p.version='<NEW>';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');"` `node -e` the same line against `apps/web/package.json`, and `printf '<NEW>\n' > .gaia/VERSION`.
- **A major proposal:** `--auto` refuses (exit 1) whatever `<BUMP>` is. Compute NEW_VERSION from `<BUMP>` (`v<CURRENT_MAJOR+1>.0.0` for `major`) and write `package.json`, `apps/web/package.json`, and `.gaia/VERSION` directly per the form above.

### 3. Quality gate

Run the quality gate per `wiki/decisions/Quality Gate.md`. On failure, STOP and report. The fix lands on `main` through its own pull request: undo Step 2's version edits first, and re-run from Step 1 once it has merged.

### 4. Switch to the release branch

Mint the branch name from GAIA's naming convention, which `.gaia/scripts/branch-name-lib.sh` owns; its output is `<RELEASE_BRANCH>` in every later step, including the create-gaia lockstep below:

```bash
bash .gaia/scripts/branch-name-lib.sh name release "<NEW_VERSION>"
```

```bash
git checkout -b "<RELEASE_BRANCH>"
```

If the branch already exists (a previous attempt aborted), STOP and ask the maintainer with `AskUserQuestion` (header `Old branch`): `Resume from the next pending step (Recommended)` or `Delete it and retry`.

### 5. Graduate the CHANGELOG

```bash
.gaia/cli/gaia-maintainer release changelog --draft   # render to stdout for human review
```

The draft is a **review aid, not the release content**: it is rendered from commit
subjects and is never written to the file. Present it to the maintainer alongside the
hand-written `## [Unreleased]` block and fold anything the block is missing into it by
hand. Then ask with `AskUserQuestion` (header `Changelog`): `Apply the block (Recommended)` or `Revise`, a
typed revision arriving through the tool's own Other. On approval, apply:

```bash
.gaia/cli/gaia-maintainer release changelog            # graduate Unreleased → vX.Y.Z
```

That renames `## [Unreleased]` to the dated heading, leaving the hand-written entries
beneath it, and opens a fresh empty `## [Unreleased]` above. It refuses (exit 1,
`empty_unreleased_section`) rather than date a section with nothing under it. The
graduation is idempotent, re-running with the same version is a no-op.

### 6. Regenerate the manifest

```bash
.gaia/cli/gaia-maintainer release manifest --allow-undecided
```

Writes `.gaia/manifest.json`, sorted alphabetically. Walks `git ls-files`, subtracts `.gaia/release-exclude` patterns, adopter-owned sentinels, scaffold-only files and generated package settings, classifies the remainder as `owned` / `shared` / `wiki-owned`. Adopters use this manifest in `/update-gaia` to decide which files to overwrite, three-way merge, or leave alone.

`--allow-undecided` is deliberate: without it the CLI refuses to produce a manifest while a shipping file has no explicit ship-or-withhold answer. That decision is made in `/distribution-vet`, which never carries this token, not during a release.

### 6b. Rebuild the bundled CLIs

```bash
pnpm --filter @gaia-harness/cli bundle
```

Rebuilds both `.gaia/cli/gaia` (adopter binary) and `.gaia/cli/gaia-maintainer` (maintainer binary, excluded from the tarball). Skip only when no `.gaia/cli/src/` files changed since the last release; when in doubt, rebuild, the script is fast and idempotent. The release tarball ships the committed `gaia` binary as-is, and the release workflow refuses to publish when it is stale, so a stale bundle fails the release.

### 7. Commit on the release branch

```bash
.gaia/cli/gaia-maintainer release commit-and-tag --commit
```

Stages `package.json`, `apps/web/package.json`, `.gaia/VERSION`, `.gaia/manifest.json`, `CHANGELOG.md` (and `wiki/.state.json` after the amend). The maintainer adds `.gaia/cli/gaia` and `.gaia/cli/gaia-maintainer` manually if Step 6b rebuilt them. Commits as `chore(release): vX.Y.Z`, captures the new SHA, records it in `wiki/.state.json`, then amends the commit so the tree contains the state file (the recorded SHA is the pre-amend commit's: a commit cannot contain its own hash).

If the pre-commit hook fails, STOP and report, fix the issue and create a **new** commit; do not `--amend`.

### 8. Push the release branch and open the PR

```bash
git push -u origin "<RELEASE_BRANCH>"
gh pr create --draft --base main --head "<RELEASE_BRANCH>" \
  --title "chore(release): v<NEW_VERSION>" \
  --body "<release summary, link CHANGELOG entry, list highlights>"
```

### 9. Audit

Resolve the audit labels first (`bash .gaia/scripts/resolve-audit-members.sh`). Empty output on a bookkeeping-only release is the fast path: the audit scope reads the same predicate as CI, every changed path is out of audit scope, and the merge gate's out-of-scope bypass clears Step 10's merge and posts the stamp itself, so no audit runs. Go to Step 10.

Otherwise the release PR is **not** exempt from the merge gate, `.claude/hooks/pr-merge-audit-check.sh` denies `gh pr merge` until the audit's `clean` verdict record covers the PR's head. Run the audit per `wiki/concepts/PR Merge Workflow.md` `## Run the audit`, and before starting it write the resume point `#### Run it` describes there (**Checkpoint before the wait**): it fixes what it confirms, pushes (the tree changes), and posts the `GAIA-Audit` status on the head it ends on. Knip / react-doctor advisories never block it.

### 10. Merge the PR

A bookkeeping-only release (the fast path Step 9 names) needs no PR review. Any other release PR is reviewed only inside a specialist audit on its specialist route; the default audit runs no PR review.

Main must be green at the release pull request's base first; on non-zero, STOP and relay the refusal as in Step 1:

```bash
bash .gaia/scripts/verify-main-green.sh
```

```bash
gh pr merge <N> --squash --auto --delete-branch --match-head-commit <HEAD>
# --squash: the repository allows squash merges only. --auto is mandatory:
# base-branch protection rejects a merge without it, and the Vitest/Playwright
# + Chromatic checks take a few minutes. --auto queues the merge; GitHub
# completes it once checks pass. <HEAD> is the release PR's full head sha;
# the merge hook denies --auto without it. See wiki/concepts/PR Merge Workflow.md,
# ## Post-merge verification before cleanup.
```

Then run the merge wait, with a 20-attempt bound in place of its default 5, since the release checks run longer:

```bash
bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20
```

The merge above is already queued, and this script issues no `gh pr merge` of its own, so nothing here re-merges. Do not run any local cleanup or tagging until it prints `MERGED` (exit 0). On `CONFLICTING` (exit 3), repair per `wiki/concepts/PR Merge Workflow.md`'s `### Conflict found mid-wait` and run the wait again; on `CHECK_FAILED` (exit 4), inspect the failing check; on `TIMEOUT` (exit 5), inspect `gh pr view <N>` for a stuck merge queue; on `CLOSED` (exit 6), the release pull request was closed without merging, so stop and do not tag; on `STALE_CHECK` (exit 7), do what that page's `## Post-merge verification before cleanup` says; on `AWAITING_REVIEW` (exit 9), do what that page's `## Post-merge verification before cleanup` says, and do not tag until a wait prints `MERGED`. Exit 2 is a refusal rather than a verdict and says nothing about the pull request: read the message, which names what could not be read. The script's `--help` is the authority on that set.

### 11. Tag the squash commit

When this step stops and the tag is not pushed, run `git checkout main` before you report.

```bash
git checkout main || exit 1
git pull --ff-only origin main || exit 1
git checkout --detach "$(gh pr view <N> --json mergeCommit --jq .mergeCommit.oid)" || exit 1
bash .gaia/scripts/verify-main-green.sh --sha "$(git rev-parse HEAD)"
```

Run the tag only when the check exits 0. The squash commit's own push run starts at merge, so the check usually exits 3 here: wait with the `gh run watch <id> --exit-status` it names, then run the block above again. Any other non-zero, STOP and relay the refusal as in Step 1; never tag a red main.

```bash
[ "$(git rev-parse HEAD)" = "$(gh pr view <N> --json mergeCommit --jq .mergeCommit.oid)" ] \
  || { echo "could not confirm that HEAD is the release PR's squash commit, so nothing was tagged"; exit 1; }
.gaia/cli/gaia-maintainer release commit-and-tag --tag || exit 1
git checkout main && git pull --ff-only origin main
```

On a non-zero exit, STOP and report the reason. When only the last line failed, the tag is already pushed: do not tag again.

`commit-and-tag --tag` prints `REFUSED:` for a tag below the major-version floor (see `wiki/concepts/Release Workflow.md`, Cutting a release), and also when it cannot read origin's tags or parse the `package.json` major; the message names which. Fix the network or the version string for the latter two instead of re-bumping.

`--tag` also pushes the tag to origin, which kicks the GitHub Release workflow (`release.yml`) to build the scrubbed tarball.

### 12. Lockstep `create-gaia`

`create-gaia` (the `npx create-gaia` scaffolder) must stay in **version lockstep** with the GAIA release: its `package.json` `version` and its offline `FALLBACK_VERSION` (`bin/index.js`) both track the release just cut. Its `publish.yml` triggers on a `v*.*.*` tag and refuses to publish unless the tag equals `package.json` version.

It lives in a sibling checkout (`../create-gaia` relative to the GAIA repo root). If the sibling is absent on this machine, STOP and report, do not silently skip; lockstep is mandatory and a maintainer with the checkout must complete it.

```bash
CG="$(git rev-parse --show-toplevel)/../create-gaia"
[ -d "$CG/.git" ] || { echo "create-gaia checkout not found at $CG, lockstep cannot complete here"; exit 1; }
CG="$(git -C "$CG" rev-parse --show-toplevel)"   # canonical absolute path
echo "create-gaia resolved to: $CG"              # ← note this literal path; inline it (NOT $CG) into every later command below
[ -z "$(git -C "$CG" status --porcelain --untracked-files=no)" ] || { echo "the create-gaia checkout at $CG has uncommitted changes, lockstep cannot complete here"; exit 1; }
git -C "$CG" fetch origin --quiet && git -C "$CG" checkout main --quiet && git -C "$CG" pull --ff-only origin main --quiet || exit 1
[ "$(git -C "$CG" rev-list --count origin/main..main)" = "0" ] || { echo "main in the create-gaia checkout at $CG has unpushed commits, lockstep cannot complete here"; exit 1; }
```

On a non-zero exit, STOP and report the reason.

Set both version sites to `<NEW_VERSION>` (no `v` in `package.json`, `v`-prefixed in `FALLBACK_VERSION`):

- `$CG/package.json` → `"version": "<NEW_VERSION>"`
- `$CG/bin/index.js` → `const FALLBACK_VERSION = 'v<NEW_VERSION>';`

Commit on a branch, open + merge a PR, then tag. The PR-merge and main-push guards are repo-scoped (`.claude/hooks/lib/repo-scope.sh`), but the two surfaces resolve the sibling differently. `gh pr merge -R gaia-harness/create-gaia` is recognized as foreign by repo-**name** (basename) comparison, so this repo's audit gate does **not** fire, no manual-UI detour needed. Raw-git commits and pushes follow the sibling-repo commit and push protocol below. `create-gaia` has no audit infrastructure or branch protection of its own; a plain `--merge` (not `--auto`) is correct there.

> [!important] Sibling-repo commit and push protocol
> The main-branch commit and push guard (`.claude/hooks/block-main-destructive-git.sh`, with `.claude/hooks/lib/repo-scope.sh`) reads the raw command string and never expands it. It stands down for a sibling only when every git command in the Bash call resolves to the sibling; otherwise it reads the call as this repository and judges each `git commit` and `git push` in it against the branch of the checkout it names, which for this checkout, and for website and docs, is `main`. So a Bash call that commits or pushes in a sibling:
>
> 1. **Names the sibling by its literal absolute path on every git command**, the path the discovery step printed (e.g. `git -C "/abs/path/to/create-gaia" commit …`), never `$CG`, `$WEB` or `$DOCS`. An unexpanded variable resolves nowhere and is read as this checkout.
> 2. **Holds no other git command**: none with a variable path, and none on this repository (a bare `git …`, or `git rev-parse --show-toplevel`). Either one turns the whole call home.
> 3. **Gives each git command one `-C`.** Several literal-path git commands may chain in one call; a second `-C` on one command is read as ambiguous, which turns the whole call home, and the command is then judged against the branch of its last `-C` checkout.
>
> A shell variable does not carry from one Bash call to the next, and `git -C ""` runs in the current directory, so every block after the discovery block writes the literal path, whether or not it commits or pushes.

```bash
git -C "/abs/path/to/create-gaia" checkout -b "<RELEASE_BRANCH>" || exit 1
# (edit package.json + bin/index.js as above)
node --check "/abs/path/to/create-gaia/bin/index.js"   # smoke: no syntax error
```

On a non-zero exit, STOP and report the reason.

Commit, per the commit and push protocol:

```bash
git -C "/abs/path/to/create-gaia" add package.json bin/index.js && git -C "/abs/path/to/create-gaia" commit -m "chore: release v<NEW_VERSION>"
```

Branch push, per the commit and push protocol:

```bash
git -C "/abs/path/to/create-gaia" push -u origin "<RELEASE_BRANCH>"
```

```bash
gh pr create -R gaia-harness/create-gaia --base main --head "<RELEASE_BRANCH>" \
  --title "chore: release v<NEW_VERSION>" --body "Lockstep with GAIA v<NEW_VERSION>."
gh pr merge -R gaia-harness/create-gaia <CG_N> --merge --delete-branch
bash .gaia/scripts/pr-wait-merge.sh --pr <CG_N> --repo gaia-harness/create-gaia \
  --attempts 10 --interval 15 \
  || { echo "create-gaia PR did not confirm as MERGED (read the wait's own message above, which names the verdict or the refusal), investigate before tagging"; exit 1; }
git -C "/abs/path/to/create-gaia" fetch origin --quiet && git -C "/abs/path/to/create-gaia" checkout main --quiet && git -C "/abs/path/to/create-gaia" pull --ff-only origin main --quiet || exit 1
git -C "/abs/path/to/create-gaia" tag "v<NEW_VERSION>"
```

On a non-zero exit, STOP and report the reason; push no tag.

Tag push, per the commit and push protocol:

```bash
git -C "/abs/path/to/create-gaia" push origin "v<NEW_VERSION>"
```

The tag push triggers `create-gaia`'s `publish.yml` (npm publish with `--provenance`). Confirm it before considering the release complete, with the two blocks below in order. Never request the version's tarball any other way before they pass, an install of it included: npm caches a 404 for about 5 minutes, so an early request breaks fresh installs for that long. Both blocks can outlast a foreground command's time limit, so run each in the background with a `timeout` of 7200000, the maximum.

Wait for the tag's own publish run to succeed:

```bash
attempt=1
run_id=""
while [ -z "$run_id" ]; do
  run_id="$(gh run list -R gaia-harness/create-gaia --workflow=publish.yml --branch "v<NEW_VERSION>" --limit 1 --json databaseId --jq '.[0].databaseId // empty')"
  [ -n "$run_id" ] && break
  [ "$attempt" -lt 12 ] || { echo "no publish.yml run for v<NEW_VERSION> appeared"; exit 1; }
  attempt=$((attempt + 1))
  sleep 10
done
gh run watch "$run_id" -R gaia-harness/create-gaia --exit-status \
  || { echo "publish.yml run $run_id did not succeed"; exit 1; }
```

Then wait until the registry lists the version and its tarball downloads. The attempts span longer than the cached 404:

```bash
attempt=1
until tarball_url="$(npm view create-gaia@<NEW_VERSION> dist.tarball)" && [ -n "$tarball_url" ]; do
  [ "$attempt" -lt 10 ] || { echo "the registry does not list create-gaia@<NEW_VERSION>"; exit 1; }
  attempt=$((attempt + 1))
  sleep 60
done
attempt=1
until curl -sfL --max-time 60 -o /dev/null "$tarball_url"; do
  [ "$attempt" -lt 10 ] || { echo "the tarball does not download: $tarball_url"; exit 1; }
  attempt=$((attempt + 1))
  sleep 60
done
echo "create-gaia@<NEW_VERSION> installs from $tarball_url"
```

On a non-zero exit, STOP and report the reason.

### 13. Lockstep website

The marketing site (`../website` relative to this repo) carries the released version in its structured data and a public changelog entry for it. Update both before considering the release complete.

```bash
WEB="$(git rev-parse --show-toplevel)/../website"
[ -d "$WEB" ] || { echo "website checkout not found at $WEB, lockstep cannot complete here"; exit 1; }
WEB="$(git -C "$WEB" rev-parse --show-toplevel)"   # canonical absolute path
echo "website resolved to: $WEB"                   # ← note this literal path; inline it (NOT $WEB) into every later command below
[ -z "$(git -C "$WEB" status --porcelain --untracked-files=no)" ] || { echo "the website checkout at $WEB has uncommitted changes, lockstep cannot complete here"; exit 1; }
git -C "$WEB" fetch origin --quiet && git -C "$WEB" checkout main --quiet && git -C "$WEB" pull --ff-only origin main --quiet || exit 1
[ "$(git -C "$WEB" rev-list --count origin/main..main)" = "0" ] || { echo "main in the website checkout at $WEB has unpushed commits, lockstep cannot complete here"; exit 1; }
```

On a non-zero exit, STOP and report the reason.

**Structured data (JSON-LD)**, the `SoftwareApplication` schema in the site's root `index.html` carries a `softwareVersion` field. Always set it to `<NEW_VERSION>` (the latest released version; no `v` prefix, matching the existing string form):

- `$WEB/index.html` → `"softwareVersion": "<NEW_VERSION>",`

**Public changelog page (release notes).** The `release-notes` skill owns the human-readable "what's new" entry on the site's changelog page. Generate it for the version just cut:

- Invoke the `release-notes` skill with `<NEW_VERSION>` (no leading `v`). It reads the released `## [<NEW_VERSION>]` block from `CHANGELOG.md`, rewrites it as adopter-facing notes, writes `$WEB/src/pages/changelog/releases/<NEW_VERSION>.ts` (the page auto-discovers the file via `import.meta.glob`; there is no index to update), and prints an editorial-decisions report.
- The report is a human gate. The skill has already asked the maintainer every **Needs a human ruling** item and applied the answers: do not ask those again. Show the maintainer the **Dropped** and **Consolidated** lists, then ask with `AskUserQuestion` (header `Notes`) `Accept the notes (Recommended)` or `Adjust`.
- The skill only reads `CHANGELOG.md`; never edit the changelog here.

Stage the generated `<NEW_VERSION>.ts` alongside the version edit so they land in one website commit.

Commit and push directly to `main` in the website repo (no branch protection on `website`). Both follow Step 12's sibling-repo commit and push protocol.

```bash
git -C "/abs/path/to/website" add index.html src/pages/changelog/releases/<NEW_VERSION>.ts && git -C "/abs/path/to/website" commit -m "chore: lockstep GAIA v<NEW_VERSION>"
```

Push, per the commit and push protocol:

```bash
git -C "/abs/path/to/website" push origin main
```

**GitHub release body (adopter notes).** Step 11's tag fired `release.yml`, which created the GitHub release with a fallback body taken from the CHANGELOG. The CHANGELOG is contributor-facing (terse, internal, issue-numbered); overwrite the body with the same adopter notes just generated. `render-release-md.mjs` derives markdown from the committed `<NEW_VERSION>.ts`, so the GitHub release and the website changelog never drift:

```bash
node "/abs/path/to/website/scripts/render-release-md.mjs" <NEW_VERSION> > "/tmp/gh-notes-v<NEW_VERSION>.md" &&
gh release edit "v<NEW_VERSION>" -R gaia-harness/gaia --notes-file "/tmp/gh-notes-v<NEW_VERSION>.md"
```

On a non-zero exit, STOP and report the reason.

### 14. Lockstep docs

The documentation site (`../docs` relative to this repo, docs.gaiaharness.com) shows the current GAIA version in its sidebar colophon. Update it to match the release just cut.

```bash
DOCS="$(git rev-parse --show-toplevel)/../docs"
[ -d "$DOCS/.git" ] || { echo "docs checkout not found at $DOCS, lockstep cannot complete here"; exit 1; }
DOCS="$(git -C "$DOCS" rev-parse --show-toplevel)"   # canonical absolute path
echo "docs resolved to: $DOCS"                       # ← note this literal path; inline it (NOT $DOCS) into the commit and push below
[ -z "$(git -C "$DOCS" status --porcelain --untracked-files=no)" ] || { echo "the docs checkout at $DOCS has uncommitted changes, lockstep cannot complete here"; exit 1; }
git -C "$DOCS" fetch origin --quiet && git -C "$DOCS" checkout main --quiet && git -C "$DOCS" pull --ff-only origin main --quiet || exit 1
[ "$(git -C "$DOCS" rev-list --count origin/main..main)" = "0" ] || { echo "main in the docs checkout at $DOCS has unpushed commits, lockstep cannot complete here"; exit 1; }
```

On a non-zero exit, STOP and report the reason.

- `$DOCS/src/version.ts` → `export const GAIA_VERSION = '<NEW_VERSION>';` (imported by `src/overrides/PageSidebar.astro`'s colophon)

Commit and push directly to `main` in the docs repo (mirror Step 13's website push; if docs enforces branch protection, route through a PR as in Step 10). Both follow Step 12's sibling-repo commit and push protocol.

```bash
git -C "/abs/path/to/docs" add src/version.ts && git -C "/abs/path/to/docs" commit -m "chore: lockstep GAIA v<NEW_VERSION>"
```

Push, per the commit and push protocol:

```bash
git -C "/abs/path/to/docs" push origin main
```

## Recovery: I tagged on the wrong commit

```bash
git tag -d "v<NEW_VERSION>"           # delete locally
git push origin :"v<NEW_VERSION>"     # only if already pushed
```

Then tag again by Step 11, from its first block, so its checks apply to the squash commit.

Re-tagging after deleting a wrong tag passes the same major guard, since the deleted tag no longer counts.
