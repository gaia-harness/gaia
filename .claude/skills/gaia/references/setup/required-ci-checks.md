# Required CI checks

`/setup-gaia` Phase 5 and `/update-gaia` Step 9c run this for the `required-ci-checks` feature. It makes the jobs of `.github/workflows/tests.yml` required on the default branch, beside `GAIA-Audit`: `Vitest and Playwright`, `Shellcheck and bats` and `Value sets`. Never add `Run Chromatic`: it is optional, and a project out of snapshots could merge nothing.

## Detect

```bash
.gaia/cli/gaia setup detect-remote --json
```

`found: false`, or a `host` other than `github.com`: record `not-applicable` and stop.

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

`admin` is not `true`, or `auth_status` is not `"ok"`: record nothing, say `Registering the Vitest and Playwright, Shellcheck and bats, and Value sets required checks needs a repository admin: ask one to run /setup-gaia.`, and stop.

List the jobs this project still has. Never require one it lacks: that would block every pull request.

```bash
for context in 'Vitest and Playwright' 'Shellcheck and bats' 'Value sets'; do
  grep -qxF "    name: $context" .github/workflows/tests.yml 2>/dev/null && printf '%s\n' "$context"
done
```

No line: record `not-applicable` and stop. Otherwise the lines are `<contexts>`.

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
<contexts, comma-separated> now required on <default-branch>: a pull request with red lint, typecheck, tests, shellcheck or a duplicate value set can no longer merge. Vitest and Playwright and Shellcheck and bats report green when nothing they cover changed.
```

## Record

`.gaia/cli/gaia setup record required-ci-checks not-applicable` where `## Detect` says so, `.gaia/cli/gaia setup record required-ci-checks applied` after a successful `## Register`.
