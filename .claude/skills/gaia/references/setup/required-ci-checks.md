# Required CI checks

`/setup-gaia` Phase 5 runs this for the `required-ci-checks` feature. It makes the jobs of `.github/workflows/tests.yml` that the feature's `checks` list in `.gaia/setup-features.json` names required on the default branch, beside `GAIA-Audit`. Never add `Run Chromatic` to that list: it is optional, and a project out of snapshots could merge nothing.

Contents: Detect; Register; A listed check that is not required yet; Record.

## Detect

```bash
.gaia/cli/gaia setup detect-remote --json
```

`found: false`, or a `host` other than `github.com`: record `not-applicable` and stop.

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

`admin` is not `true`, or `auth_status` is not `"ok"`: record nothing, say `Making the CI checks required needs a repository admin: ask one to run /setup-gaia.`, and stop.

```bash
bash .gaia/scripts/required-ci-checks.sh offered --owner <owner> --repo <repo>
```

`no`: this GitHub plan has no required checks. Run the block in `github-repo.md`'s `## A plan without required checks`, which records this feature with the branch protection ones, tell the user its message unless this run already did, and stop. A non-zero exit: show the error, record nothing and stop.

List the jobs the default branch still has. Never require one it lacks: that would block every pull request.

```bash
bash .gaia/scripts/required-ci-checks.sh jobs --owner <owner> --repo <repo>
```

A non-zero exit: show the error, record nothing and stop. A line that the workflow does not run for pull requests into the default branch: tell the user that line, and to run `/setup-gaia` again once the change is on the default branch, record nothing and stop. No output: record `not-applicable` and stop. Otherwise the lines are `<contexts>`. See whether any of them is not required yet, through branch protection or a ruleset:

```bash
bash .gaia/scripts/required-ci-checks.sh missing --owner <owner> --repo <repo>
```

A non-zero exit: show the error, record nothing and stop. No line: every check is already required, so record `applied` and stop.

```bash
gh api "repos/<owner>/<repo>" --jq '.default_branch'
```

## Register

```bash
required_checks_endpoint="repos/<owner>/<repo>/branches/<default-branch>/protection/required_status_checks"
wanted_contexts='<contexts as a JSON array>'
# A failed GET sends no PUT: replacing contexts that could not be read would drop the siblings.
if ! current_contexts=$(gh api "$required_checks_endpoint" --jq '.contexts'); then
  echo "Could not read the required status checks on <default-branch>." >&2
  exit 1
fi
if jq -en --argjson current "$current_contexts" --argjson wanted "$wanted_contexts" '$wanted - $current | length == 0' >/dev/null; then
  echo "The CI checks are already required on <default-branch>."
else
  jq -n --argjson current "$current_contexts" --argjson wanted "$wanted_contexts" \
    '{contexts: ($current + ($wanted - $current))}' \
    | gh api -X PUT "$required_checks_endpoint/contexts" --input - >/dev/null || exit 1
  echo "Now required on <default-branch>: <contexts, comma-separated>."
fi
```

On a non-zero exit, show the error, record nothing, and tell the user:

```
Could not register the CI required checks. Once the default branch has a protection rule, a repository admin can re-run /setup-gaia, or add <contexts, comma-separated> to its required status checks in the repository settings.
```

On success, tell the user:

```
<contexts, comma-separated> now required on <default-branch>: a pull request can no longer merge while one of them is red.
```

## A listed check that is not required yet

```bash
bash .gaia/scripts/required-ci-checks.sh missing --owner <owner> --repo <repo>
```

A non-zero exit: show the error, record nothing and stop. No line: nothing is missing, so stop. Otherwise the lines are `<contexts>`. Read the required checks as `## Register` reads them:

```bash
gh api "repos/<owner>/<repo>/branches/<default-branch>/protection/required_status_checks" --jq '.contexts'
```

A non-zero exit: `## Register` would fail too, as when the branch protection rule has no required status checks, or there is no rule because Phase 3 could not create one. Ask nothing, record nothing, tell the user this and stop:

```
The CI checks <contexts, comma-separated> run on this project, but a pull request can merge while they are red. GAIA could not read a branch protection rule with required status checks on <default-branch>, so a repository admin needs to add them in the repository settings, to the ruleset or the branch protection rule.
```

Otherwise ask with `AskUserQuestion` (header `CI checks`):

> The CI checks <contexts, comma-separated> run on this project, but a pull request can merge while they are red. Make them required on the default branch? A pull request opened before a check existed has to merge the default branch in before it can merge.
>
> - **Make them required** (Recommended)
> - **Skip**: GAIA stops offering required CI checks for this project, later ones included. Checks already required stay required.

- **Make them required**: run `## Register` with these `<contexts>`.
- **Skip**: `.gaia/cli/gaia setup record required-ci-checks declined`.
- A dismissed question changes and records nothing, so the next run asks again.

## Record

`.gaia/cli/gaia setup record required-ci-checks not-applicable` where `## Detect` says so, `.gaia/cli/gaia setup record required-ci-checks applied` where `## Detect` finds nothing missing, or after a successful `## Register`.
