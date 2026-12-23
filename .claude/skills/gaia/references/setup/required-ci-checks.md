# Required CI checks

`/setup-gaia` Phase 5 and `/update-gaia` Step 9c run this for the `required-ci-checks` feature. It makes the jobs of `.github/workflows/tests.yml` that the feature's `checks` list in `.gaia/setup-features.json` names required on the default branch, beside `GAIA-Audit`. Never add `Run Chromatic` to that list: it is optional, and a project out of snapshots could merge nothing.

When the feature is already recorded as `applied`, skip to `## A listed check that is not required yet`.

## Detect

```bash
.gaia/cli/gaia setup detect-remote --json
```

`found: false`, or a `host` other than `github.com`: record `not-applicable` and stop.

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

`admin` is not `true`, or `auth_status` is not `"ok"`: record nothing, say `Making the CI checks required needs a repository admin: ask one to run /setup-gaia.`, and stop.

List the jobs this project still has. Never require one it lacks: that would block every pull request.

```bash
bash .gaia/scripts/required-ci-checks.sh jobs
```

A non-zero exit: show the error, record nothing and stop. No line: record `not-applicable` and stop. Otherwise the lines are `<contexts>`.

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
    | gh api -X PUT "$required_checks_endpoint/contexts" --input - >/dev/null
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

`<owner>` and `<repo>` come from the `detect-remote` call in `## Detect`. A non-zero exit: show the error, record nothing and stop. No line: nothing is missing, so stop. Otherwise the lines are `<contexts>`. Ask with `AskUserQuestion` (header `CI checks`):

> The CI checks <contexts, comma-separated> run on this project, but a pull request can merge while they are red. Make them required on the default branch? A pull request opened before a check existed has to merge the default branch in before it can merge.
>
> - **Make them required** (Recommended)
> - **Skip**: GAIA stops offering required CI checks for this project, later ones included. Checks already required stay required.

- **Make them required**: read the default branch with the last call of `## Detect`, then run `## Register` with these `<contexts>`.
- **Skip**: `.gaia/cli/gaia setup record required-ci-checks declined`.
- A dismissed question changes and records nothing, so the next run asks again.

## Record

`.gaia/cli/gaia setup record required-ci-checks not-applicable` where `## Detect` says so, `.gaia/cli/gaia setup record required-ci-checks applied` after a successful `## Register`.
