# Setup decisions

`.gaia/setup-features.json` lists each setup feature by id. Its decision is `applied`, `declined` or `not-applicable`, and only `.gaia/cli/gaia setup record <id> <value>` writes one: a project-scope id to the committed `.gaia/project.json`, a machine-scope id to `.gaia/local/setup-state.json`. Only the block in `## Who records project decisions` removes one.

## The owed check

Once, at the start of the run:

```bash
if DRIFT_JSON="$(.gaia/cli/gaia setup drift --json)"; then
  printf 'OWED_AT_START=%s\n' "$(printf '%s' "$DRIFT_JSON" | jq -r '[.undecided[]?.id] | join(" ")')"
else
  echo DRIFT_FAILED
fi
```

On `DRIFT_FAILED`, show the error and continue with `OWED_AT_START` empty: nothing counts as owed.

**The owed check** exits 0 when the id has no decision yet. Run it when a phase asks whether an id is owed, and do not use `OWED_AT_START` for that, so a decision made earlier in this run counts:

```bash
.gaia/cli/gaia setup drift --json | jq -e --arg id <id> 'any(.undecided[]?; .id == $id)' >/dev/null
```

**The declined check** exits 0 when the id is `declined`:

```bash
.gaia/cli/gaia setup drift --json | jq -e --arg id <id> '.decided[$id] == "declined"' >/dev/null
```

## Who records project decisions

`FOUND`, `HOST`, `ADMIN`, `AUTH_STATUS`, `DEFAULT_BRANCH` and `CHECKS_OFFERED` hold what Phase 1 read, empty when it did not ask:

```bash
if [ "$FOUND" = true ] && [ "$HOST" != "github.com" ]; then
  DEFAULT_BRANCH="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
  DEFAULT_BRANCH="${DEFAULT_BRANCH#origin/}"
fi
[ "$FOUND" = true ] || DEFAULT_BRANCH=""
CURRENT_BRANCH="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
MAY_RECORD_PROJECT=none
if [ -n "$DEFAULT_BRANCH" ] && [ "$CURRENT_BRANCH" = "$DEFAULT_BRANCH" ]; then
  if [ "$HOST" != "github.com" ]; then
    MAY_RECORD_PROJECT=not-applicable-only
  elif [ "$ADMIN" = true ] && [ "$AUTH_STATUS" = ok ]; then
    MAY_RECORD_PROJECT=admin
  fi
fi
# `github-repository` is recorded `not-applicable` only for an origin read as
# another host. On GitHub that record is stale, so drop every `not-applicable`
# one: each id is then owed and decided again.
if [ "$MAY_RECORD_PROJECT" = admin ] && jq -e '.setup_decisions["github-repository"] == "not-applicable"' .gaia/project.json >/dev/null 2>&1; then
  jq '.setup_decisions |= with_entries(select(.value != "not-applicable"))' .gaia/project.json >.gaia/project.json.tmp \
    && mv .gaia/project.json.tmp .gaia/project.json
fi
# On GitHub, `branch-protection` is recorded `not-applicable` only for a plan
# without required checks. Once the plan offers them, that record, the two
# made with it and the one of `merge-approval` are stale too.
if [ "$MAY_RECORD_PROJECT" = admin ] && [ "$CHECKS_OFFERED" = yes ] && jq -e '.setup_decisions["branch-protection"] == "not-applicable"' .gaia/project.json >/dev/null 2>&1; then
  jq '.setup_decisions |= with_entries(select(.value != "not-applicable" or (.key | IN("branch-protection", "gaia-audit-check", "required-ci-checks", "merge-approval") | not)))' .gaia/project.json >.gaia/project.json.tmp \
    && mv .gaia/project.json.tmp .gaia/project.json
fi
printf 'DEFAULT_BRANCH=%s\nMAY_RECORD_PROJECT=%s\n' "$DEFAULT_BRANCH" "$MAY_RECORD_PROJECT"
```

- `admin`: records every project-scope id.
- `not-applicable-only`: the origin is on another host. Records only `not-applicable`, for the GitHub ids.
- `none`: records no project-scope id. It stays owed for the next admin run on the default branch.

The blocks check this value before a project-scope record, so declare it. A machine-scope record needs no check.

## What a record means

- A question that is dismissed, and a step that fails, record nothing, so the next run asks or tries again.
- A plain run never asks a `declined` feature again. The exception is `sandbox`: with no sandbox marker, `declined` is the default nobody chose, so a team recommendation still asks.
- `applied` and `not-applicable` never stop a phase whose own check says there is something to do. The new answer replaces the record.
