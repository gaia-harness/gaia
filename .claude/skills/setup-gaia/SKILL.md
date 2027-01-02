---
name: setup-gaia
description: Runs the single post-init onboarding. Detects the situation and runs only the owed phases; safe to re-run. --reconfigure re-asks the sandbox (an admin's answer also sets the team sandbox-recommendation, asked on its own only when that answer cannot), isolation-policy, squash-only-merge, merge-approval, and statusline decisions.
disable-model-invocation: true
---

Set up this machine, the GitHub repository and the team settings, doing only what this clone still owes. Any developer may run it at any time.

Values in capitals (`OWNER`, `MAY_RECORD_PROJECT`) are yours to remember. Each Bash call is a new shell, so declare the ones a block uses in the same call. `<owner>`, `<repo>` and `<default-branch>` stand for the same values.

Contents: Pre-flight: Worktree check; Argument parse; Phase 0: Prerequisites (every run); Phase 1: Detect the situation; Phase 2: Per-machine setup; Phase 3: GitHub repository; Phase 3.5: Team settings (every run); Phase 3.7: Squash-only merges; Phase 4.5: Label sync (always evaluated); Phase 4.6: Statusline left side (every run); Phase 4.7: GAIA mod (every run); Phase 5: Owed setup features (every run); Phase 5.5: Land setup decisions; Phase 6: Finalize; On failure: re-run.

## Pre-flight: Worktree check

Run this first:

```bash
. .gaia/scripts/main-only-lib.sh
gaia_refuse_if_worktree "/setup-gaia" || exit 1
```

Only once it passes:

```bash
mkdir -p .gaia/local && touch .gaia/local/setup-running
```

## Argument parse

`RECONFIGURE` is `true` when `$ARGUMENTS` holds `--reconfigure`, otherwise empty. When `/gaia-init` or the setup question sent you here, it is empty.

## Phase 0: Prerequisites (every run)

### Toolchain floors

```bash
bash .gaia/scripts/toolchain-check.sh --scope user
```

Exit 0: continue, saying nothing. Exit 1: Read `.claude/skills/gaia/references/toolchain.md` now and follow its `## Below a floor` with this command. A stop there halts setup: the user re-runs `/setup-gaia` once the tool is updated. Any other exit: halt and show its stderr.

### pnpm, node_modules and Chromium

Say "Checking pnpm, node_modules and Chromium…". Follow `toolchain.md`'s `## pnpm`, run `pnpm install` when `node_modules/` does not exist, then follow its `## Chromium`. A stop in either halts setup.

### GitHub CLI

Show a warning as printed and continue:

```bash
if ! command -v gh &>/dev/null; then
  echo "Warning: GitHub CLI ('gh') is not installed. The PR merge gate and forensics workflows depend on it. Install: https://cli.github.com/" >&2
elif ! gh auth status &>/dev/null; then
  echo "Warning: GitHub CLI is not authenticated. Run: gh auth login" >&2
fi
```

### Git hooks

Read `.claude/skills/gaia/references/setup/per-machine.md` now and run its `## Git hooks`.

## Phase 1: Detect the situation

```bash
.gaia/cli/gaia setup status --json
```

When it fails and its error has the code `state_malformed`, move the file aside:

```bash
moved_aside=.gaia/local/setup-state.json.unreadable
copy_number=1
while [ -e "$moved_aside" ]; do
  copy_number=$((copy_number + 1))
  moved_aside=".gaia/local/setup-state.json.unreadable.$copy_number"
done
mv .gaia/local/setup-state.json "$moved_aside" && echo "MOVED_ASIDE $moved_aside"
```

Tell the user that GAIA could not read its record of this computer's setup, the error's message, the path the file was moved to, and that setup now starts over and may ask again what was already answered. Then run the status command again and go on. When the move or the second status fails, halt setup.

Remember `completed_at` and `completed_steps`.

```bash
.gaia/cli/gaia setup detect-remote --json
```

Remember `FOUND`, `HOST`, `OWNER` and `REPO`. When `HOST` is `github.com` and `gh` is missing or signed out, GitHub is **unreadable**: skip the rest of the GitHub reads here, and conclude nothing about the repository. Otherwise, on github.com, ask whether the repository exists and its default branch is pushed; a failure means no:

```bash
gh api "repos/<owner>/<repo>" --jq '.default_branch' 2>/dev/null                                              # repo exists + its default branch
gh api "repos/<owner>/<repo>/branches/<default-branch>" --jq '.name' 2>/dev/null                              # default branch has been pushed
```

When the repository exists, remember `ADMIN` and `AUTH_STATUS` from:

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

When `ADMIN` is `true` and `AUTH_STATUS` is `ok`:

```bash
bash .gaia/scripts/required-ci-checks.sh offered --owner <owner> --repo <repo>
```

Remember the answer, `yes` or `no`, as `CHECKS_OFFERED`. On a non-zero exit it is empty: go on as for `yes`. On `no`, this GitHub plan has no branch protection for the repository, so the registration below is not owed: skip its read.

```bash
gh api "repos/<owner>/<repo>/branches/<default-branch>/protection/required_status_checks" --jq '.contexts[]' 2>/dev/null  # GAIA-Audit registered?
```

**The registration is owed** when that fails, lacks `GAIA-Audit`, or lists `code-review-audit`. A runner who is not an admin owes nothing on GitHub.

Read `.claude/skills/gaia/references/setup/setup-decisions.md` now and run its `## Who records project decisions`, then `## The owed check`. Remember `OWED_AT_START`, `DEFAULT_BRANCH` and `MAY_RECORD_PROJECT`.

`SITUATION` is the first that matches:

- **first adopter**: `FOUND` is `false`, `HOST` is not `github.com`, or GitHub was read and the repository does not exist.
- **partial re-run**: GitHub was read, and the default branch is not pushed or the registration is owed.
- **fresh clone**: `completed_at` is null.
- **provisioned**: anything else.

When `SITUATION` is first adopter, the default branch is not pushed, or `MAY_RECORD_PROJECT` is not `none`, tell the user this now: `When setup changes the code owner or a project setting, it may commit to your default branch and push, without asking first.`

## Phase 2: Per-machine setup

**Sandbox, on every run:**

```bash
RESOLVED="$(.gaia/cli/gaia sandbox status --json 2>/dev/null | jq -r '.resolved // false')"
RECOMMENDED="$(jq -r '.sandbox_recommended // false' .gaia/project.json 2>/dev/null || echo false)"
if [ "$RECONFIGURE" = true ]; then
  echo SANDBOX=ask
elif [ "$RESOLVED" = true ]; then
  echo SANDBOX=stands
elif [ "$RECOMMENDED" = true ]; then
  echo SANDBOX=ask
else
  echo SANDBOX=default-off
fi
```

Read `.claude/skills/gaia/references/setup/sandbox.md` now and run the part the answer names:

- `SANDBOX=ask`: `## The decision`. Remember the `SANDBOX_ANSWER` and `SANDBOX_TEAM_SET` it sets.
- `SANDBOX=stands`: never ask and never change it. When `sandbox` is owed, `## Record a settled decision`.
- `SANDBOX=default-off`: `## Default off`.

**Per-machine steps**, when `completed_at` is null or any of `install-tools`, `install-plugins`, `chmod-statusline`, `bootstrap-env` is owed: run the steps in `per-machine.md`, which you have read. A failure there halts setup.

## Phase 3: GitHub repository

- **GitHub is unreadable**: print `gh can't read GitHub, so the GitHub settings are skipped. Install gh or run gh auth login, then re-run /setup-gaia.` and go to Phase 3.5.
- **Nothing is owed** (fresh clone, provisioned): print `GitHub repository already provisioned.` and go to Phase 3.5.
- **Only the registration is owed**: print `GitHub repository already provisioned; registering the GAIA-Audit required check.`, run `#### Protect the default branch` and `#### Register GAIA-Audit as the required check` below, then go to Phase 3.5.
- **No repository, an origin on another host, or a default branch that is not pushed**: Read `.claude/skills/gaia/references/setup/github-repo.md` now and run its `## Connect the repository`.

### Recommended defaults

`github-repo.md` sends you here once the repository exists. Run Phase 1's `detect-remote`, repository and `check-admin` calls again, then `offered`, and remember their values, then `## Who records project decisions` again.

Unless `ADMIN` is `true` and `AUTH_STATUS` is `ok`, print this and go to Phase 3.5:

```
GitHub provisioning needs repo-admin permission and an authenticated gh (yours: admin=<admin>, auth_status=<auth_status>). Skipping the admin-only steps (branch protection, the GAIA-Audit required-check registration, Dependabot alerts, delete-branch-on-merge, auto-merge, and squash-only merges). Per-machine setup still completes. Ask a repo admin to finish the GitHub side, or gain admin access and re-run /setup-gaia.
```

Otherwise run these three in order. When `CHECKS_OFFERED` is `no`, run only the third.

#### Protect the default branch

This keeps an existing rule. Never send the PUT over one: it replaces every setting on it.

```bash
protection_endpoint="repos/<owner>/<repo>/branches/<default-branch>/protection"
if gh api "$protection_endpoint" >/dev/null 2>&1; then
  echo "<default-branch> already has a protection rule; keeping it and registering GAIA-Audit only."
else
  gh api -X PUT "$protection_endpoint" --input - <<'JSON'
{
  "required_status_checks": {"strict": true, "contexts": []},
  "enforce_admins": false,
  "required_pull_request_reviews": {"required_approving_review_count": 0},
  "restrictions": null
}
JSON
fi
```

#### Register GAIA-Audit as the required check

```bash
required_checks_endpoint="repos/<owner>/<repo>/branches/<default-branch>/protection/required_status_checks"
# A failed GET sends no PUT: replacing contexts that could not be read would drop the siblings.
if ! current_contexts=$(gh api "$required_checks_endpoint" --jq '.contexts'); then
  echo "Could not read the required status checks on <default-branch>." >&2
elif printf '%s' "$current_contexts" | jq -e 'any(.[]; . == "GAIA-Audit") and all(.[]; . != "code-review-audit")' >/dev/null; then
  echo "GAIA-Audit is already the required check on <default-branch>."
else
  jq -n --argjson current "$current_contexts" \
    '{contexts: ($current | map(select(. != "code-review-audit" and . != "GAIA-Audit")) + ["GAIA-Audit"])}' \
    | gh api -X PUT "$required_checks_endpoint/contexts" --input -
fi
```

When the GET or the PUT fails, show the error as printed, tell the user this, and continue:

```
Could not register the GAIA-Audit required check (admin permission and a branch-protection rule with required status checks on the default branch are required). Run it yourself once you have admin access, listing every other required context you keep in the JSON body (leave out code-review-audit):
  printf '%s' '{"contexts":["GAIA-Audit"]}' | gh api -X PUT "repos/<owner>/<repo>/branches/<default-branch>/protection/required_status_checks/contexts" --input -
Until GAIA-Audit is registered, GitHub does not require the audit: a pull request merged from the github.com button skips it. While code-review-audit stays a required context, every pull request on <default-branch> stays blocked, because nothing posts it.
```

#### Remaining defaults

Run `github-repo.md`'s `## Remaining defaults`.

## Phase 3.5: Team settings (every run)

### A plan without required checks

When `CHECKS_OFFERED` is `no`, read `github-repo.md` unless you have, and run its `## A plan without required checks`.

### Owed GitHub settings

When `MAY_RECORD_PROJECT` is not `none` and any of `github-repository`, `push-protection`, `branch-protection`, `gaia-audit-check`, `delete-branch-on-merge`, `dependabot-posture`, `squash-only` or `label-sync` is owed, read `github-repo.md` unless you have, and run its `## Owed and recorded settings`.

### The isolation policy

```bash
if [ "$RECONFIGURE" = true ]; then
  echo ISOLATION=ask
elif .gaia/cli/gaia setup drift --json | jq -e --arg id isolation-policy 'any(.undecided[]?; .id == $id)' >/dev/null; then
  [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record isolation-policy applied >/dev/null
fi
```

On `ISOLATION=ask`, when `MAY_RECORD_PROJECT` is `admin`, Read `.claude/skills/gaia/references/setup/isolation-question.md` now and follow it. When `ADMIN` is `true` but `MAY_RECORD_PROJECT` is not `admin`, print `The isolation policy question was skipped: the answer is committed to <default-branch>. Run /setup-gaia --reconfigure there to change it.` In every other case the policy stands: ask nothing and say nothing.

### The sandbox recommendation

Only when `MAY_RECORD_PROJECT` is `admin`:

```bash
TEAM_RECOMMENDATION="$(jq -r 'if has("sandbox_recommended") then .sandbox_recommended else "absent" end' .gaia/project.json 2>/dev/null || echo absent)"
if [ "$RECONFIGURE" = true ] && [ "$SANDBOX_TEAM_SET" != true ]; then
  echo RECOMMENDATION=ask
elif .gaia/cli/gaia setup drift --json | jq -e --arg id sandbox-recommendation 'any(.undecided[]?; .id == $id)' >/dev/null; then
  if [ "$TEAM_RECOMMENDATION" = true ]; then
    .gaia/cli/gaia setup record sandbox-recommendation applied >/dev/null
  else
    .gaia/cli/gaia setup record sandbox-recommendation declined >/dev/null
  fi
fi
```

On `RECOMMENDATION=ask`, Read `.claude/skills/gaia/references/setup/sandbox-recommendation.md` now and follow it.

## Phase 3.7: Squash-only merges

When `squash-only` is owed or `RECONFIGURE` is `true`, and `HOST` is `github.com`, `ADMIN` is `true` and `AUTH_STATUS` is `ok`: Read `.claude/skills/gaia/references/setup/squash-only.md` now and follow it. Otherwise skip it silently.

## Phase 4.5: Label sync (always evaluated)

`LABEL_SYNC_OWED` is `true` when `label-sync` is owed:

```bash
SYNC_OUTPUT="$(.gaia/cli/gaia labels sync)"; SYNC_STATUS=$?
printf '%s\n' "$SYNC_OUTPUT"
if [ "$SYNC_STATUS" -eq 0 ] && ! printf '%s\n' "$SYNC_OUTPUT" | grep -qxF 'labels-sync: degraded, manual commands follow'; then
  echo LABELS_APPLIED
  [ "$LABEL_SYNC_OWED" != true ] || [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record label-sync applied
fi
```

Show the report as printed, with any manual commands in it. Never pass `--adopt`: a color the project changed stays. It never halts setup.

## Phase 4.6: Statusline left side (every run)

Read `.claude/skills/gaia/references/setup/statusline-left.md` now and run its `## The routing warning`. Then:

```bash
GLOBAL_STATUSLINE="$(jq -r '.statusLine.command // empty' "$HOME/.claude/settings.json" 2>/dev/null)"
case "$GLOBAL_STATUSLINE" in *gaia-statusline.sh*) GLOBAL_STATUSLINE="" ;; esac
LEFT_CHOICE="$(jq -r 'if type == "object" and .version == 1 and (.statusline | type) == "object" then (.statusline.left // empty) else empty end' .gaia/local/settings.json 2>/dev/null)"
printf 'global=%s\nchoice=%s\n' "$GLOBAL_STATUSLINE" "$LEFT_CHOICE"
```

The first that matches:

- `global` is empty: ask nothing and write no choice. When `statusline-left` is owed, run `## Record a settled choice`.
- `RECONFIGURE` is `true`: ask `## The question`.
- `choice` is `gaia` or `user`: it stands. When `statusline-left` is owed, run `## Record a settled choice`.
- `statusline-left` passes the declined check: skip silently.
- Anything else: ask `## The question`.

## Phase 4.7: GAIA mod (every run)

The mod in `.claude/skills/gaia-mod/` shows a message near the account's 5-hour and 7-day usage limits, pauses Claude before one is reached, shows the progress of a running audit, and shows GAIA's nudges as buttons outside the terminal. Claude Code loads it from that folder, with no install. Check that it does:

```bash
MOD_FOLDER="$(git rev-parse --show-toplevel)/.claude/skills/gaia-mod"
if [ -d "$MOD_FOLDER" ]; then
  claude plugin list --json | jq -r --arg folder "$MOD_FOLDER" \
    'map(select(.installPath == $folder)) | if length == 0 then "missing" elif any(.[]; .enabled) then "on" else "off" end'
else
  echo absent
fi
```

- `on`: say nothing.
- `absent`: show the warning with the reason "this project does not have the mod's folder, `.claude/skills/gaia-mod/`. To restore it, take the folder from git history and run `./.gaia/cli/gaia packages sync-settings`".
- `off`: show the warning with the reason "the mod is turned off. To turn it on, run `/plugin`".
- `missing`: show it with the reason "Claude Code does not see the mod. Either this folder is not trusted yet (start `claude` here and accept the trust question), or Claude Code is older than GAIA needs (run `claude update`), or your organization's policy blocks it".
- Anything else, an error included: show it with the reason "the check failed", and the error.

> Warning: GAIA will not watch your usage limits, because <reason>. Claude does not save its work and pause before a limit, an unattended run does not stop before one, and `/gaia-next` does not pause. Claude Desktop and VS Code do not show GAIA's nudges either. Everything else works.

It never halts setup.

## Phase 5: Owed setup features (every run)

Read `.claude/skills/gaia/references/setup/standalone-features.md` now and follow it. It names the reference to read for each owed feature.

When `RECONFIGURE` is `true` and that did not just run `merge-approval`: when `MAY_RECORD_PROJECT` is `admin`, Read `.claude/skills/gaia/references/setup/merge-approval.md` now and follow it. When `ADMIN` is `true` but `MAY_RECORD_PROJECT` is not `admin`, print `The approval question was skipped: the answer is committed to <default-branch>. Run /setup-gaia --reconfigure there to change it.`

## Phase 5.5: Land setup decisions

When `MAY_RECORD_PROJECT` is not `none`, Read `.claude/skills/gaia/references/setup/land-decisions.md` now and run its `## Land the decisions`.

## Phase 6: Finalize

```bash
rm -f .gaia/local/setup-in-progress
[ -n "$(.gaia/cli/gaia setup status --json | jq -r '.completed_at // empty')" ] || .gaia/cli/gaia setup finalize --force
FINALIZE_STATUS=$?
rm -f .gaia/local/setup-running
[ "$FINALIZE_STATUS" -eq 0 ]
```

A failure here halts setup.

**Adoption ping.** `SETUP_TYPE` is `reconfigure` when `RECONFIGURE` is `true`. Otherwise it follows `SITUATION`: first adopter `init`; fresh clone and partial re-run `clone`; provisioned empty. `REPO_CHOICE` is empty when the connect question was not asked. Read `land-decisions.md` if Phase 5.5 skipped it, and run its `## The setup ping`.

**Closing.** In this order:

1. Run the check in `land-decisions.md`'s `## The closing message`.
2. When `SANDBOX_ANSWER` is `enable`, run `sandbox.md`'s `## Turn it on`. It is the last Bash call of the run, because every call after it runs inside the sandbox.
3. Print the closing message.

## On failure: re-run

On any halt, run `rm -f .gaia/local/setup-running`, say what failed and how to fix it, and tell the user to re-run `/setup-gaia`, which resumes at the first owed step. When auto mode denied a step, stop, name that step, and ask them to approve it on the re-run. Never send them to `gaia init resume`. When `SANDBOX_ANSWER` is `enable` and `## Turn it on` has not run, also say that the sandbox was not turned on and that `/setup-gaia --reconfigure` asks again.
