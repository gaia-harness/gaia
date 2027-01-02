#!/usr/bin/env bats
# The merge gate's decision over a golden table of path sets. Each case drives
# the real merge-gate hook end to end (a sandbox on a `feature` branch off
# `main`, mirroring the pr-merge-audit-check.bats fixture) and asserts
# allow/deny.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/helpers/audit-scope-fixture.sh"
  audit_scope_fixture_setup
}

golden_setup() {
  GREPO=$(mktemp -d -t audit-scope-golden-XXXXXX)
  git -C "$GREPO" init --quiet --initial-branch=main
  git -C "$GREPO" config user.email "test@example.com"
  git -C "$GREPO" config user.name "Test"
  git -C "$GREPO" config commit.gpgsign false

  mkdir -p "$GREPO/.gaia"
  printf '1.4.0\n' > "$GREPO/.gaia/VERSION"
  echo "# readme" > "$GREPO/README.md"
  # Seed a bundled workflow template on the base (main), so a feature commit
  # can re-render it verbatim: the shape of pull request the removed
  # self-modification bypass used to clear, which the table pins as a deny.
  mkdir -p "$GREPO/.gaia/cli/templates/workflows"
  printf 'name: Code Review Audit\n' \
    > "$GREPO/.gaia/cli/templates/workflows/fixture-audit.yml.tmpl"
  seed_audit_path_classes "$GREPO"
  git -C "$GREPO" add .gaia/VERSION .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh README.md \
    .gaia/cli/templates/workflows/fixture-audit.yml.tmpl
  git -C "$GREPO" commit --quiet -m "init"
  git -C "$GREPO" checkout --quiet -b feature

  # The real hook (run by absolute path via $HOOK, never copied) delegates
  # dispatch to .gaia/scripts/resolve-audit-members.sh CWD-relatively, so the
  # golden table needs a real copy here too, mirroring the sibling
  # pr-merge-audit-check.bats fixture. That copy resolves its own libs
  # relative to ITSELF ($GREPO/.claude/hooks/lib/), so the sandbox needs its
  # own copy of the shared path classifier alongside it.
  mkdir -p "$GREPO/.gaia/scripts" "$GREPO/.claude/hooks/lib"
  cp "$RESOLVER" "$GREPO/.gaia/scripts/resolve-audit-members.sh"
  chmod +x "$GREPO/.gaia/scripts/resolve-audit-members.sh"
  cp "$SCOPE_LIBRARY" "$GREPO/.claude/hooks/lib/audit-scope.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-scope-wiki.sh" "$GREPO/.claude/hooks/lib/audit-scope-wiki.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-scope-owners.sh" "$GREPO/.claude/hooks/lib/audit-scope-owners.sh"
  cp "$MACHINERY_LIBRARY" "$GREPO/.claude/hooks/lib/audit-machinery.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh" "$GREPO/.claude/hooks/lib/audit-base-provenance.sh"

  # A gh that answers the gate's fork query (`--json isCrossRepository`) with
  # `false`, and the pull-request record read with a record naming the
  # sandbox's head and carrying a complete PR review section (the gate denies
  # an allow that has none), answers the wait script's two reads as an open pull
  # request into a branch with no rules, answers that the default branch has no
  # .gaia/project.json, and fails everything else, so the table never reaches the
  # developer's own gh.
  GOLDEN_GH_BIN="$GREPO.bin"
  PLANT_REVIEW_HELPER="$REPO_ROOT/.gaia/tests/helpers/plant-review-record.sh"
  export PLANT_REVIEW_HELPER
  mkdir -p "$GOLDEN_GH_BIN"
  cat > "$GOLDEN_GH_BIN/gh" <<EOF
#!/usr/bin/env bash
golden_repository="$GREPO"
EOF
  cat >> "$GOLDEN_GH_BIN/gh" <<'EOF'
case "$*" in *isCrossRepository*) printf 'false\n'; exit 0 ;; esac
case "$*" in
  *"--json state,mergeable,baseRefName"*) printf 'OPEN\tMERGEABLE\tmain\n'; exit 0 ;;
  *"/rules/branches/"*) exit 0 ;;
  "api graphql "*) printf '{"data":{"repository":{"defaultBranchRef":{"name":"main"},"object":null}}}\n'; exit 0 ;;
esac
if [ "$1 ${2-}" = "pr view" ]; then
  . "$PLANT_REVIEW_HELPER"; plant_review_record feature 30 "$(git -C "$golden_repository" rev-parse HEAD)" "$golden_repository"
  jq -n --arg head "$(git -C "$golden_repository" rev-parse HEAD)" \
    '{title:"", baseRefName:"main", number:30, headRefOid:$head, headRefName:"feature", body:("<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `" + $head[0:9] + "`.\n\nNo findings.\n<!-- gaia:pr-review:end -->")}'
  exit 0
fi
exit 1
EOF
  chmod +x "$GOLDEN_GH_BIN/gh"
}

golden_teardown() {
  [ -n "${GREPO:-}" ] && rm -rf "$GREPO" "$GREPO.bin"
  true
}

golden_commit() {
  while [ "$#" -gt 0 ]; do
    local path="$1" content="$2"; shift 2
    mkdir -p "$GREPO/$(dirname "$path")"
    printf '%s\n' "$content" > "$GREPO/$path"
    git -C "$GREPO" add "$path"
  done
  git -C "$GREPO" commit --quiet -m "change"
}

# The command deliberately names NO pull request. Every arm that clears a merge
# off the current-branch record binds to the pull request the command names, and
# an absent positional is gh's current-branch default, so the binding holds by
# construction and this table keeps varying only the thing it is named for: the
# path set. Adding a number here would make each case turn on whether the
# sandbox can resolve a pull-request record, which it cannot and which is the
# sibling suite's subject, not this one's.
golden_run_hook() {
  local json
  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "gh pr merge --squash"}}')
  PATH="$GOLDEN_GH_BIN:$PATH" invoke_hook_in "$GREPO" "$json" "$HOOK"
}

# Rows are decision | path | content [| path | content]. One sandbox serves
# every row: each row resets `feature` to `main` and empties the local store,
# so no row's commit or gate state reaches the next.
#
# The Makefile row's witness is a root file no class names, so it pins the
# unknown-is-audited rule. public/ is in no out-of-scope class, and its row is
# what keeps it that way: the tree carries executed JavaScript under it. The
# workflow row's template on the base and the installed workflow carry
# identical bytes, which is exactly what the removed self-modification bypass
# cleared on; the workflow is in scope, so with no record it denies.
@test "golden table: each path set routes the merge to its stated decision" {
  local row expected first_path first_content second_path second_content
  local rows=(
    'allow|wiki/x.md|doc||'
    'deny|app/x.ts|export const x = 1;||'
    'deny|app/x.ts|export const x = 1;|wiki/x.md|doc'
    'deny|.gaia/scripts/probe.sh|#!/bin/bash||'
    'deny|Makefile|all:||'
    'deny|public/logo.svg|<svg></svg>||'
    'deny|.github/workflows/fixture-audit.yml|name: Code Review Audit||'
  )
  golden_setup
  for row in "${rows[@]}"; do
    IFS='|' read -r expected first_path first_content second_path second_content <<<"$row"
    echo "case: $expected $first_path ${second_path}"
    git -C "$GREPO" checkout --quiet -B feature main
    rm -rf "$GREPO/.gaia/local"
    if [ -n "$second_path" ]; then
      golden_commit "$first_path" "$first_content" "$second_path" "$second_content"
    else
      golden_commit "$first_path" "$first_content"
    fi
    golden_run_hook
    [ "$status" -eq 0 ]
    if [ "$expected" = allow ]; then
      grep -qF -- '"permissionDecision": "deny"' <<<"$output" && return 1
    else
      grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
    fi
  done
  golden_teardown
}

# The out-of-scope bypass reads the owners from the merge base as it reads the
# classes: a branch that deletes the protected set cannot move a path the base
# protects out of scope. Without the base read the change below is out of
# scope and the merge clears with no record. The classes here name no `audited`
# glob, so only the base's protected set labels the guarded page; the deleted
# owner itself is out of scope under `.gaia/**`.
# bats test_tags=protected
@test "golden: the out-of-scope bypass reads the protected set from the merge base, not the branch" {
  golden_setup
  git -C "$GREPO" checkout --quiet main
  write_fixture_classes "$GREPO" '{"schema": 1, "outOfScope": ["wiki/**", ".gaia/**"]}'
  write_fixture_owners "$GREPO" 'wiki/guarded.md' '.gaia/scripts/fixture-enforced.sh'
  git -C "$GREPO" add .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh
  git -C "$GREPO" commit --quiet -m "owners"
  git -C "$GREPO" checkout --quiet -B feature main
  git -C "$GREPO" rm --quiet .gaia/autonomy-protected-paths.json
  golden_commit wiki/guarded.md doc
  golden_run_hook
  golden_teardown
  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output"
}

# The bypass derives the named wiki pages from the merge base, as it reads the
# classes and owners there: a branch that deletes the line naming a page and
# edits the page in the same change still needs an audit record. The control
# row first shows an unnamed page alone still clears, so the deny comes from
# the derived set and nothing else.
# bats test_tags=protected
@test "golden: the out-of-scope bypass derives the named wiki pages from the merge base, not the branch" {
  golden_setup
  git -C "$GREPO" checkout --quiet main
  write_fixture_classes "$GREPO" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**", ".gaia/**"],
    "instruction": [".claude/**"]}'
  write_fixture_owners "$GREPO" 'nothing/**' '.gaia/scripts/fixture-enforced.sh'
  mkdir -p "$GREPO/.claude/rules" "$GREPO/wiki/concepts"
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$GREPO/.claude/rules/x.md"
  printf 'doc\n' > "$GREPO/wiki/concepts/A Page.md"
  git -C "$GREPO" add .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh .claude/rules/x.md "wiki/concepts/A Page.md"
  git -C "$GREPO" commit --quiet -m "named page"

  git -C "$GREPO" checkout --quiet -B feature main
  golden_commit wiki/concepts/B.md doc
  golden_run_hook
  [ "$status" -eq 0 ] || { golden_teardown; return 1; }
  if grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
    echo "control: an unnamed page alone was denied"
    golden_teardown
    return 1
  fi

  git -C "$GREPO" checkout --quiet -B feature main
  rm -rf "$GREPO/.gaia/local"
  golden_commit .claude/rules/x.md 'Nothing here.' "wiki/concepts/A Page.md" 'changed'
  golden_run_hook
  golden_teardown
  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output"
}
