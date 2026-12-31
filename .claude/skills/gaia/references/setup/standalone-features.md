# Owed standalone setup features

```bash
.gaia/cli/gaia setup drift --json | jq -r --arg may "$MAY_RECORD_PROJECT" '
  .undecided[]? | select(.standalone == true)
  | if .scope == "machine" or $may == "admin"
    then "OWED_FEATURE \(.id) \(if .required then "apply" else "ask" end) \(.reference)"
    elif $may == "not-applicable-only"
    then "OWED_FEATURE \(.id) detect \(.reference)"
    else "SKIP_PROJECT \(.id)" end'
```

For each `OWED_FEATURE <id> <action> <reference>`, read the reference and do the action. Ignore drift's own `action` field.

- `apply`: apply it with no question.
- `ask`: ask its question once, its recommended answer first.
- `detect`: run only its `## Detect` and apply nothing. When that says `not-applicable`, run the block below. Any other outcome: treat the id as `SKIP_PROJECT`.

```bash
if [ "$MAY_RECORD_PROJECT" = not-applicable-only ]; then
  .gaia/cli/gaia setup record <id> not-applicable
fi
```

After `apply` or `ask`, record `applied`, `declined`, or `not-applicable` when it cannot apply here, with `.gaia/cli/gaia setup record <id> <value>`. A failure or a dismissed question records nothing.

For each `SKIP_PROJECT <id>`, say that an admin's `/setup-gaia` on the default branch still owes it, and record nothing.

## New required CI checks

Run this last, with `HOST`, `OWNER`, `REPO` and `MAY_RECORD_PROJECT` declared. A release can add a check to a feature this project already recorded. Where the GitHub plan offers no required checks there is nothing to make required:

```bash
if [ "$HOST" = github.com ] && .gaia/cli/gaia setup drift --json | jq -e '.decided["required-ci-checks"] == "applied"' >/dev/null \
  && [ "$(bash .gaia/scripts/required-ci-checks.sh offered --owner "$OWNER" --repo "$REPO" 2>/dev/null)" != no ]; then
  if ! MISSING_CHECKS="$(bash .gaia/scripts/required-ci-checks.sh missing --owner "$OWNER" --repo "$REPO")"; then
    echo CHECKS_UNREADABLE
  elif [ -n "$MISSING_CHECKS" ] && [ "$MAY_RECORD_PROJECT" = admin ]; then
    echo ASK_REQUIRED_CHECKS
  elif [ -n "$MISSING_CHECKS" ]; then
    printf 'CHECKS_OWED %s\n' "$(printf '%s' "$MISSING_CHECKS" | paste -sd, -)"
  fi
fi
```

- No output: say nothing.
- Only a line that the workflow does not run for pull requests into the default branch: tell the user that line, and continue.
- `ASK_REQUIRED_CHECKS`: read `required-ci-checks.md` and follow its `## A listed check that is not required yet`.
- `CHECKS_OWED <checks>`: say that these CI checks run but do not block a merge, and that an admin's `/setup-gaia` on the default branch can make them required.
- `CHECKS_UNREADABLE`: show the error, say that the required CI checks could not be compared, and continue.
