#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check.sh: how it reads
# .gaia/audit/path-classes.json, whose copy it reads, and that it agrees with the
# label resolver on every glob. pr-merge-audit-check.bats says how every case
# drives the hook.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-path-classes.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  merge_gate_cases_setup
}

# A misspelled class key turns the out-of-scope and chore(deps) bypasses off; the deny that follows names
# the key, not only the missing record.
@test "a misspelled path-class key is named in the merge deny" {
  local misspelled
  misspelled="$(jq -c '. + {specalist: ["wiki/**"]}' "$REPO/.gaia/audit/path-classes.json")"
  mgf_commit ".gaia/audit/path-classes.json" "$misspelled" "wiki/x.md" "x"
  mgf_record 12 false "docs: x" ".gaia/audit/path-classes.json" "wiki/x.md"
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  reason | grep -qF -- "hold a key that is not a class (specalist)" || { printf 'the deny does not name the key: %s\n' "$(reason)" >&2; return 1; }
}

# A clean record does not carry a misspelled key onto the base branch: the copy
# read is the pull request's head, even from a checkout on another branch.
# bats test_tags=protected
@test "path classes that do not read at the pull request's head deny a clean-record merge, naming the key" {
  local classes="$REPO/.gaia/audit/path-classes.json" readable
  readable="$(cat "$classes")"
  mgf_commit ".gaia/audit/path-classes.json" "$(jq -c '. + {specalist: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "hold a key that is not a class (specalist)" || { printf 'the deny does not name the key: %s\n' "$(reason)" >&2; return 1; }

  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "(specalist)" || { printf 'from main: %s\n' "$(reason)" >&2; return 1; }
  git -C "$REPO" checkout -q feature

  git -C "$REPO" rm -q .gaia/audit/path-classes.json
  git -C "$REPO" commit -q -m "remove"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "the branch removes" || { printf 'removed: %s\n' "$(reason)" >&2; return 1; }

  mkdir -p "${classes%/*}"
  mgf_commit ".gaia/audit/path-classes.json" "$readable" "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "chore: x" "apps/web/app/x.ts"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_allowed
}

# The gate's own reader is the acting checkout's, which can be older than the
# one the pull request brings, as when a GAIA update is merged from main.
# bats test_tags=protected
@test "path classes are held to the reader their own pull request carries, not to the acting checkout's" {
  local classes="$REPO/.gaia/audit/path-classes.json" reader=.claude/hooks/lib/audit-scope.sh new_reader
  new_reader="$(sed 's/^_AUDIT_SCOPE_CLASS_KEYS=(/&brandNew /' "$MGF_REPO_ROOT/$reader")"
  [[ $new_reader == *'_AUDIT_SCOPE_CLASS_KEYS=(brandNew '* ]]
  mgf_commit "$reader" "$new_reader" .gaia/audit/path-classes.json "$(jq -c '. + {brandNew: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_allowed || return 1

  git -C "$REPO" checkout -q feature
  mgf_commit .gaia/audit/path-classes.json "$(jq -c '. + {brandOld: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "(brandOld)" || { printf 'the deny does not name only the unknown key: %s\n' "$(reason)" >&2; return 1; }

  git -C "$REPO" checkout -q feature
  mgf_commit "$reader" "${new_reader//.schema != 1/.schema != 2}" .gaia/audit/path-classes.json '{"schema": 2}'
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_allowed
}

# class_sample <glob>: one path the glob matches, derived from the glob itself
# so no class is retyped here: `**/` drops, `**` and `*` become a name.
class_sample() {
  printf '%s\n' "$1" | sed -e 's#\*\*/##g' -e 's#\*\*#agreement-sample.txt#g' -e 's#\*#agreement-sample#g'
}

# The resolver and the gate's out-of-scope bypass read the same classes, and
# must agree on every path: the bypass fires on a one-path diff exactly when
# the resolver prints no label for it. Every outOfScope glob in the committed
# path-classes.json contributes a sample that must be unlabeled and bypass, and
# every app glob one that must be labeled and deny, so the table cannot pass by
# both sides answering the same way everywhere.
@test "the label resolver and the out-of-scope bypass agree on every outOfScope and app glob of the path classes" {
  local classes="$MGF_REPO_ROOT/.gaia/audit/path-classes.json" class glob sample labels rows=0 unlabeled=0 labeled=0
  [ -f "$classes" ]
  while IFS="$(printf '\t')" read -r class glob; do
    sample="$(class_sample "$glob")"
    echo "case: $class $glob -> $sample"
    rows=$((rows + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    mgf_commit "$sample" "agreement"
    mgf_record 12 false "chore: agreement" "$sample"
    labels="$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" || { echo "resolver failed on $sample" >&2; return 1; }
    mgf_run_merge
    if [ -z "$labels" ]; then
      unlabeled=$((unlabeled + 1))
      [ "$class" = outOfScope ] || { echo "app sample $sample is unlabeled" >&2; return 1; }
      assert_allowed || { echo "resolver prints no label for $sample, but the bypass did not fire" >&2; return 1; }
    else
      labeled=$((labeled + 1))
      [ "$class" = app ] || { echo "outOfScope sample $sample is labeled $labels" >&2; return 1; }
      assert_denied || { echo "resolver labels $sample $labels, but the bypass fired" >&2; return 1; }
    fi
  done < <(jq -r '(.outOfScope[] | ["outOfScope", .]), (.app[] | ["app", .]) | @tsv' "$classes")
  [ "$rows" -eq "$(jq '(.outOfScope | length) + (.app | length)' "$classes")" ]
  [ "$unlabeled" -gt 0 ] && [ "$labeled" -gt 0 ]
}
