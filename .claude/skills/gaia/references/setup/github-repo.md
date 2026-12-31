# GitHub repository

`/setup-gaia` Phase 3 runs `## Connect the repository`, and Phase 3.5 runs `## A plan without required checks` and `## Owed and recorded settings`. The `## Detect` of `required-ci-checks.md` also runs `## A plan without required checks`.

Contents: Connect the repository; CODEOWNERS placeholder; Push protection; First CI run; Remaining defaults; A plan without required checks; Owed and recorded settings.

## Connect the repository

Always ask this, with `AskUserQuestion` (header `GitHub repo`), and never answer it for the user:

> How do you want to connect this project to GitHub?
>
> - **Create the repo on GitHub** (Recommended): I'll create it private, push your default branch, and set the recommended defaults.
> - **Adopt an existing repo**: you already have a github `origin`; I'll skip creation and apply the recommended defaults.
> - **Set one up manually**: I'll print guidance and leave GitHub untouched.

Cache the answer as `REPO_CHOICE`: `create`, `adopt` or `manual`. On `create` and `adopt`, run `## CODEOWNERS placeholder` first.

**Leave Phase 3** below means: change nothing more on GitHub and go to Phase 3.5 in `/setup-gaia`.

### Option 1: Create the repo on GitHub

1. Check the sign-in:

   ```bash
   gh auth status
   ```

   Not signed in, or the token lacks the `repo` scope: print this and leave Phase 3.

   ```
   Creating a GitHub repo needs an authenticated gh with repo-creation rights. Run `gh auth login` (grant the `repo` scope), then re-run /setup-gaia and pick "Create the repo on GitHub". Or choose "Adopt an existing repo" / "Set one up manually".
   ```

2. Check the working tree:

   ```bash
   git status --porcelain
   ```

   If it prints anything, print those paths and this, and leave Phase 3.

   ```
   These changes are not committed, and creating the repo pushes only what is committed. Review them with `git status`, commit them on your default branch from your terminal, then re-run /setup-gaia and pick "Create the repo on GitHub".
   ```

3. Choose the owner. Read the login and the organizations; a missing organization is not an error:

   ```bash
   gh api user --jq .login                       # personal login
   gh api --paginate /user/orgs --jq '.[].login' # org memberships (best-effort; may need the read:org scope)
   ```

   With no organization, use the personal account and ask nothing. Otherwise rank them by the user's commits. When this fails, keep the order above; one it leaves out goes last:

   ```bash
   gh api graphql -f query='
   { viewer { contributionsCollection { commitContributionsByRepository(maxRepositories: 100) {
     repository { owner { login } } contributions { totalCount } } } } }' --jq '
     [.data.viewer.contributionsCollection.commitContributionsByRepository[]
      | {owner: .repository.owner.login, n: .contributions.totalCount}]
     | group_by(.owner) | map({owner: .[0].owner, n: (map(.n) | add)})
     | sort_by(-.n) | .[].owner'
   ```

   Ask (header `Repo owner`) "Where should this repository live?" with `Personal account (@<login>) (Recommended)` first, then the top 3 organizations by name. With more than three, print the whole ranked list first and add: "If the org you want isn't a button, choose Other and type its exact login from the list above."

4. Create it, always private:

   ```bash
   # Personal account:
   gh repo create --source=. --push --private
   # Organization <owner>:
   gh repo create "<owner>/$(basename "$PWD")" --source=. --push --private
   ```

   Make it public or internal only when the user asks for that, and only after a second question: "Create this repository **public or internal** instead of private? Its full pushed git history becomes visible to everyone who can see the repo.", with `Keep it private (Recommended)`, `Make it public` and `Make it internal`.

5. Remember `OWNER` and `REPO` from the new remote and run `## Push protection` below, before any change to public or internal. Then run `## First CI run` below, and continue at `### Recommended defaults` in `/setup-gaia`.

### Option 2: Adopt an existing repo

It needs an `origin` that is a GitHub repository, with its default branch pushed. When either is missing, never push it yourself. Give the user what is missing to type here, and wait until they say it ran:

- The origin: `! git remote set-url origin <url>` when `detect-remote` printed a `url`, and say that it replaces the current origin. `! git remote add origin <url>` when its `url` is `null`.
- The push: `! git push -u origin <default-branch>`.

Then run Phase 1's `detect-remote` and repository calls again. Still missing: leave Phase 3.

Then continue at `### Recommended defaults` in `/setup-gaia`.

### Option 3: Set one up manually

Print this and leave Phase 3:

```
Create a repo on your provider, then:
  git remote add origin <url>
  # If origin already exists, run this instead: git remote set-url origin <url>
  git push -u origin <default-branch>
When it's pushed, re-run /setup-gaia to apply the recommended defaults (branch protection and the GAIA-Audit required check need repo admin).
```

## CODEOWNERS placeholder

```bash
grep -qF REPLACE-WITH-YOUR-GITHUB-HANDLE .github/CODEOWNERS 2>/dev/null && echo PLACEHOLDER || echo CLEAR
```

On `CLEAR`, return to the option. On `PLACEHOLDER`:

```bash
gh api user --jq .login 2>/dev/null
```

Ask `.github/CODEOWNERS still has the placeholder owner. Who owns this repository?` (header `CODEOWNERS`) with `@<login> (Recommended)`, described as `your authenticated GitHub login`, and `Keep the placeholder`; another handle comes through Other. With no login, ask for the handle as plain text, since a handle is free text; `keep` keeps the placeholder. Unattended, keep it. Never guess a handle.

Kept: print `.github/CODEOWNERS keeps its placeholder owner; set it before teammates rely on code-owner reviews.` and return.

A handle, with no `@`: three separate Bash calls. The last turns the main-branch protection back on, so run it even when the second fails:

```bash
mkdir -p .gaia/local
touch .gaia/local/setup-in-progress
```

```bash
printf '* @%s\n' "<handle>" > .github/CODEOWNERS
git add .github/CODEOWNERS
git commit -m "chore: set the CODEOWNERS owner" || echo "Could not commit .github/CODEOWNERS; the clean-tree check lists it."
```

```bash
rm -f .gaia/local/setup-in-progress
```

## Push protection

```bash
read_push_protection() {
  gh api "repos/$OWNER/$REPO" --jq '.security_and_analysis.secret_scanning_push_protection.status // "absent"' 2>/dev/null
}
PUSH_STATUS="$(read_push_protection)"
PATCH_ERROR=""
if [ "$PUSH_STATUS" != enabled ]; then
  PATCH_ERROR="$(printf '%s' '{"security_and_analysis": {"secret_scanning_push_protection": {"status": "enabled"}}}' \
    | gh api -X PATCH "repos/$OWNER/$REPO" --input - 2>&1 >/dev/null)"
  PUSH_STATUS="$(read_push_protection)"
fi
if [ "$PUSH_STATUS" = enabled ]; then
  echo "Secret-scanning push protection is enabled."
  [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record push-protection applied
elif [ "$PUSH_STATUS" = absent ] || printf '%s' "$PATCH_ERROR" | grep -qiE 'secret scanning|advanced security'; then
  echo "Push protection could not be enabled: GitHub does not offer it for this repository."
  [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record push-protection not-applicable
else
  echo "Could not enable push protection on $OWNER/$REPO: ${PATCH_ERROR:-status ${PUSH_STATUS:-unreadable}}"
fi
```

Continue whatever it prints.

## First CI run

```bash
first_run_probe() {
  if [ "$(git branch --show-current)" != main ] || [ ! -f .github/workflows/tests.yml ]; then
    echo "actions-probe: skipped"
    return 0
  fi
  local pushed_sha runs attempt
  pushed_sha="$(git rev-parse HEAD)"
  for attempt in 1 2 3 4 5 6 7 8 9; do
    runs="$(gh api "repos/$OWNER/$REPO/actions/runs?head_sha=$pushed_sha" --jq .total_count 2>/dev/null)"
    if [ "${runs:-0}" -gt 0 ] 2>/dev/null; then
      echo "actions-probe: run-seen"
      return 0
    fi
    [ "$attempt" -lt 9 ] && sleep 10
  done
  echo "actions-probe: no-run"
}
first_run_probe
```

On `skipped` or `run-seen`, continue. On `no-run`, ask (header `Actions`):

> GitHub started no workflow run for the push to <owner>/<repo>, so CI is not running there. GitHub sometimes leaves Actions off on a new repository. Open https://github.com/<owner>/<repo>/actions and click **Enable Actions**.
>
> - **I enabled it** (Recommended)
> - **Skip for now**

On `I enabled it`:

```bash
first_run_dispatch() {
  local pushed_sha runs attempt
  pushed_sha="$(git rev-parse HEAD)"
  if ! gh workflow run tests.yml --repo "$OWNER/$REPO" --ref main >/dev/null 2>&1; then
    echo "actions-probe: dispatch-failed"
    return 0
  fi
  for attempt in 1 2 3 4 5 6 7 8 9; do
    runs="$(gh api "repos/$OWNER/$REPO/actions/runs?head_sha=$pushed_sha" --jq .total_count 2>/dev/null)"
    if [ "${runs:-0}" -gt 0 ] 2>/dev/null; then
      echo "actions-probe: run-seen"
      return 0
    fi
    [ "$attempt" -lt 9 ] && sleep 10
  done
  echo "actions-probe: no-run"
}
first_run_dispatch
```

On `run-seen`, print `GitHub Actions is running on <owner>/<repo>.` On `dispatch-failed`, `no-run` or `Skip for now`, print the following, record nothing and do not try again:

```
CI is not running on <owner>/<repo> yet. Open https://github.com/<owner>/<repo>/actions, click Enable Actions if it shows, then start the first run:
```

```
! gh workflow run tests.yml --ref main
```

## Remaining defaults

From `## Owed and recorded settings`, run only the owed items.

**delete_branch_on_merge.**

```bash
DELETE_BRANCH="$(gh api "repos/$OWNER/$REPO" --jq .delete_branch_on_merge)"
if [ "$DELETE_BRANCH" = true ]; then
  echo "delete_branch_on_merge is already enabled."
  [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record delete-branch-on-merge applied
else
  printf 'delete_branch_on_merge=%s\n' "$DELETE_BRANCH"
fi
```

If `false` and this run created the repo (`REPO_CHOICE` is `create`) with `RECONFIGURE` not set, run the Enable block below with no question. When `delete-branch-on-merge` passes the declined check, skip it silently. Otherwise AskUserQuestion (header `Auto-delete`):

> GitHub is set to NOT delete branches when PRs merge, so a merged branch can stay on the remote until someone deletes it by hand. GAIA's own merges usually delete their branch, but not every time, and a pull request merged on github.com leaves its branch behind. Enabling `delete_branch_on_merge` has GitHub delete each pull request's branch as it merges, however it was merged.
>
> - **Enable delete_branch_on_merge** (Recommended)
> - **Skip** (merged branches stay on the remote)

Enable:

```bash
.gaia/cli/gaia setup enable-delete-branch --owner "$OWNER" --repo "$REPO" \
  && { [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record delete-branch-on-merge applied; }
```

Skip: `[ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record delete-branch-on-merge declined`.

**Squash-only merges.** Phase 3.7 owns them.

**Dependabot posture.** Warn about an existing setup, and never edit its files:

```bash
.gaia/cli/gaia setup warn-existing-tools --json
```

`found` holds `dependabot` and `dependabot_unparseable` is not true:

```
.github/dependabot.yml has an npm entry. GAIA's /update-deps covers npm and pnpm, and running both opens duplicate dependency PRs.

To remove it: delete the `package-ecosystem: npm` entry from .github/dependabot.yml (other ecosystems can stay). /setup-gaia leaves the file untouched.
```

`dependabot_unparseable` is true:

```
.github/dependabot.yml could not be read. Check it for an npm entry: GAIA's /update-deps covers npm and pnpm, and running both opens duplicate dependency PRs.

To remove one: delete the `package-ecosystem: npm` entry from .github/dependabot.yml (other ecosystems can stay). /setup-gaia leaves the file untouched.
```

`found` holds `renovate`:

```
A Renovate configuration was detected in this repo. GAIA's /update-deps covers npm and pnpm, and running both opens duplicate dependency PRs.

To remove the overlap: disable Renovate's npm and pnpm package management. /setup-gaia will NOT change the Renovate configuration.
```

Then turn alerts on and Dependabot's own security pull requests off:

```bash
.gaia/cli/gaia setup configure-dependabot-alerts --owner <owner> --repo <repo> --json
```

On success, print `Dependabot security alerts are on. GAIA updates vulnerable packages for you and tests the result before anything changes, so Dependabot's own security fix pull requests are turned off.` and each entry of `changed`, and record it: `[ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record dependabot-posture applied`.

On failure, record nothing, print `GAIA couldn't change the security settings on <owner>/<repo>. Someone with admin access can finish it with:`, each `manual_commands` entry, then `If your organization manages these settings, an organization admin needs to make this change.`, and continue.

## A plan without required checks

`CHECKS_OFFERED` is `no`: GitHub refuses branch protection and rulesets here because of the plan, whoever asks.

```bash
PLAN_NEWS=no
if [ "$MAY_RECORD_PROJECT" = admin ]; then
  for id in branch-protection gaia-audit-check required-ci-checks; do
    # A `declined` stands: it also ends the offers after a change of plan.
    jq -e --arg id "$id" '.setup_decisions[$id] | . == "not-applicable" or . == "declined"' .gaia/project.json >/dev/null 2>&1 && continue
    .gaia/cli/gaia setup record "$id" not-applicable && PLAN_NEWS=yes
  done
else
  PLAN_NEWS=yes
fi
printf 'PLAN_NEWS=%s\n' "$PLAN_NEWS"
```

On `yes`, tell the user this once. On `no`, an earlier run did:

```
This GitHub plan has no branch protection for private repositories, so GitHub cannot require the GAIA audit or the CI checks. When you merge through Claude, GAIA still runs the audit or review a pull request needs, and waits for its own CI jobs where the project has them. A pull request merged with the button on github.com skips them. After you move to a paid plan or make the repository public, run /setup-gaia again to turn the protection on.
```

## Owed and recorded settings

Run both blocks. The first acts only when the origin is on another host, the second only for an admin on github.com:

```bash
owed() { .gaia/cli/gaia setup drift --json | jq -e --arg id "$1" 'any(.undecided[]?; .id == $id)' >/dev/null; }
if [ "$MAY_RECORD_PROJECT" = not-applicable-only ]; then
  owed github-repository && .gaia/cli/gaia setup record github-repository not-applicable
  owed push-protection && .gaia/cli/gaia setup record push-protection not-applicable
  owed branch-protection && .gaia/cli/gaia setup record branch-protection not-applicable
  owed gaia-audit-check && .gaia/cli/gaia setup record gaia-audit-check not-applicable
  owed delete-branch-on-merge && .gaia/cli/gaia setup record delete-branch-on-merge not-applicable
  owed dependabot-posture && .gaia/cli/gaia setup record dependabot-posture not-applicable
  owed squash-only && .gaia/cli/gaia setup record squash-only not-applicable
  owed label-sync && .gaia/cli/gaia setup record label-sync not-applicable
fi
true
```

```bash
owed() { .gaia/cli/gaia setup drift --json | jq -e --arg id "$1" 'any(.undecided[]?; .id == $id)' >/dev/null; }
if [ "$MAY_RECORD_PROJECT" = admin ] && [ "$HOST" = github.com ]; then
  branch_path="repos/$OWNER/$REPO/branches/$DEFAULT_BRANCH"
  if owed github-repository && gh api "$branch_path" --jq .name >/dev/null 2>&1; then
    .gaia/cli/gaia setup record github-repository applied
  fi
  if owed branch-protection && gh api "$branch_path/protection" >/dev/null 2>&1; then
    .gaia/cli/gaia setup record branch-protection applied
  fi
  if owed gaia-audit-check && gh api "$branch_path/protection/required_status_checks" --jq '.contexts' 2>/dev/null \
    | jq -e 'any(.[]; . == "GAIA-Audit") and all(.[]; . != "code-review-audit")' >/dev/null 2>&1; then
    .gaia/cli/gaia setup record gaia-audit-check applied
  fi
fi
true
```

A missing protection rule or check is not recorded here: the next run repairs it in Phase 3.

Then, when `MAY_RECORD_PROJECT` is `admin`: run `## Push protection` when `push-protection` is owed, and the owed items of `## Remaining defaults`.
