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
