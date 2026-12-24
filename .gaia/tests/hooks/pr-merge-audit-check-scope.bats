#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check.sh: which changes merge without an
# audit record. An out-of-scope diff, a manifest-only chore(deps) bump and an
# empty range do; an instruction file, a member-owned path or anything the gate
# cannot classify needs one. pr-merge-audit-check.bats covers the record itself
# and says how every case drives the hook.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-scope.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  merge_gate_cases_setup
}

@test "out-of-scope diffs allow with no record (case table)" {
  local row
  for row in docs-metadata root-markdown docs-folder; do
    echo "case: $row"
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    case "$row" in
      docs-metadata) mgf_commit "wiki/concepts/PR Merge Workflow.md" "updated" ".gaia/templates/README.md" "updated" ;;
      root-markdown) mgf_commit "README.md" "# changed" ;;
      docs-folder) mgf_commit "docs/guide.md" "guide" ;;
    esac
    mgf_record 12 false "docs: x"
    mgf_run_merge
    assert_allowed || return 1
  done
}

# Claude's instruction files are harness: the protected set the classifier
# reads labels them `audited`, so a change to them alone never takes the
# out-of-scope bypass the docs-only rows above take.
# bats test_tags=protected
@test "instruction-only diffs need an audit record (case table)" {
  local row
  for row in rule skill claude-md; do
    echo "case: $row"
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    case "$row" in
      rule) mgf_commit ".claude/rules/fixture-rule.md" "# rule" ;;
      skill) mgf_commit ".claude/skills/fixture-skill/SKILL.md" "# skill" ;;
      claude-md) mgf_commit "CLAUDE.md" "# changed" ;;
    esac
    mgf_record 12 false "docs: x"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an instruction-only change" >&2; return 1; }
  done
}

# A branch that rewrites its own path classes so its app change reads as out of
# scope must not clear itself: the gate classifies by the merge base's copy.
# The branch's copy is proven to unlabel the app path, so the deny comes from
# the base's classes alone. The base carries neither owner the classifier reads
# `audited` globs from, so only the classes can label the change.
# bats test_tags=protected
@test "a branch that widens its own outOfScope classes still needs an audit record" {
  local widened
  git -C "$REPO" checkout -q main
  git -C "$REPO" rm -q .gaia/autonomy-protected-paths.json .gaia/scripts/audit-fix-verify-state-lib.sh
  git -C "$REPO" commit -q -m "no owners"
  git -C "$REPO" push -q origin main
  git -C "$REPO" checkout -q -B feature main
  widened="$(jq -c '.outOfScope += ["apps/**"] | .audited -= [".gaia/audit/path-classes.json"] | .maintainerAudited = ((.maintainerAudited // []) - [".gaia/audit/**", ".gaia/*.json"])' "$REPO/.gaia/audit/path-classes.json")"
  mgf_commit ".gaia/audit/path-classes.json" "$widened" "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json" "apps/web/app/x.ts"
  [ -z "$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" ] || { echo "the widened branch copy still labels the change; the case proves nothing" >&2; return 1; }
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for a self-widened change" >&2; return 1; }
}

# A misspelled class key turns both bypasses off; the deny that follows names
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
  local classes="$MGF_REPO_ROOT/.gaia/audit/path-classes.json" row class glob sample labels rows=0 unlabeled=0 labeled=0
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

# outOfScope takes all of .claude/ and .gaia/, so a hook, settings, path-class
# or protected-path change sits inside it; only the audited class that claims
# the file keeps the bypass shut. A `stripped` row runs on a base whose path
# classes carry no maintainer key, so no maintainer glob can claim the file.
# The path-classes row rewrites the file in compact form, so the branch's copy
# still classifies and the deny cannot come from a resolver that failed.
# bats test_tags=protected
@test "a member-owned change under an allowlisted folder needs an audit record (case table)" {
  local row path copy content classes cases=0
  for row in '.claude/settings.json full' '.claude/hooks/probe-hook.sh full' \
    '.gaia/audit/path-classes.json full' '.gaia/audit/path-classes.json stripped' \
    '.gaia/autonomy-protected-paths.json full' '.gaia/autonomy-protected-paths.json stripped'; do
    echo "case: $row"
    path="${row% *}"
    copy="${row#* }"
    cases=$((cases + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    classes="$REPO/.gaia/audit/path-classes.json"
    if [ "$copy" = stripped ]; then
      git -C "$REPO" checkout -q main
      jq 'with_entries(select(.key | startswith("maintainer") | not))' "$classes" > "$BATS_TEST_TMPDIR/stripped.json"
      cp "$BATS_TEST_TMPDIR/stripped.json" "$classes"
      git -C "$REPO" commit -q -m "strip maintainer keys" .gaia/audit/path-classes.json
      git -C "$REPO" push -q origin main
      git -C "$REPO" checkout -q -B feature main
      jq -e '[keys[] | select(startswith("maintainer"))] == []' "$classes" >/dev/null || { echo "fixture: maintainer keys survive" >&2; return 1; }
    fi
    content="{}"
    [ "$path" != .gaia/audit/path-classes.json ] || content="$(jq -c . "$classes")"
    mgf_commit "$path" "$content"
    mgf_record 12 false "chore: x" "$path"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an audited change" >&2; return 1; }
    mgf_audit_record 12 clean >/dev/null
    mgf_run_merge
    assert_allowed || return 1
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted on the audited allow" >&2; return 1; }
  done
  [ "$cases" -eq 6 ]
}

# The base's protected set is the only owner that labels this change: its path
# classes carry no maintainer key. Its blob is deleted, so the base lists the
# file but cannot read it. Reading that as "the base has no copy" would unlabel
# the change and fire the bypass.
# bats test_tags=protected
@test "a base owner copy git cannot read fires no bypass: the record check denies" {
  local classes="$REPO/.gaia/audit/path-classes.json" protected="$REPO/.gaia/autonomy-protected-paths.json" blob unlisted
  git -C "$REPO" checkout -q main
  jq 'with_entries(select(.key | startswith("maintainer") | not))' "$classes" > "$BATS_TEST_TMPDIR/stripped.json"
  cp "$BATS_TEST_TMPDIR/stripped.json" "$classes"
  git -C "$REPO" commit -q -m "strip maintainer keys" .gaia/audit/path-classes.json
  git -C "$REPO" push -q origin main
  git -C "$REPO" checkout -q -B feature main
  unlisted="$(jq -c '.root -= [".gaia/autonomy-*.json"]' "$protected")"
  mgf_commit ".gaia/autonomy-protected-paths.json" "$unlisted"
  mgf_record 12 false "chore: x" ".gaia/autonomy-protected-paths.json"
  [ -z "$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" ] || { echo "the branch copy still labels the change; the case proves nothing" >&2; return 1; }
  blob="$(git -C "$REPO" rev-parse main:.gaia/autonomy-protected-paths.json)"
  rm "$REPO/.git/objects/${blob:0:2}/${blob:2}" || { echo "fixture: the base copy is not a loose object" >&2; return 1; }
  ! git -C "$REPO" cat-file -e "$blob" 2>/dev/null || { echo "fixture: the base copy is still readable" >&2; return 1; }
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an unreadable base owner" >&2; return 1; }
}

# The diff is docs-only, so the out-of-scope bypass would allow it with a
# working resolver: here only the record check can decide.
# bats test_tags=protected
@test "a member resolver that cannot answer fires no bypass: the record check denies, and a clean record allows" {
  printf '#!/usr/bin/env bash\nexit 2\n' > "$REPO/.gaia/scripts/resolve-audit-members.sh"
  mgf_commit "docs/guide.md" "guide"
  mgf_record 12 false "docs: guide" "docs/guide.md"
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "has no audit record for its head" || return 1
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_allowed || return 1
  [ "$(mgf_post_count)" -eq 0 ]
}

# The resolver is replaced by one that answers an empty label set, exit 0, so
# only the gate's own classification of a changed path can keep the bypass shut.
# Each case first proves that resolver lets a docs-only diff bypass (allow, a
# stamp POST), so the later deny comes from the owned path alone.
# bats test_tags=protected
@test "an empty member set never fires the out-of-scope bypass on a roster-owned path (case table)" {
  local row posts_before label cases=0
  for row in .claude/hooks/probe-hook.sh .claude/settings.json; do
    echo "case: $row"
    cases=$((cases + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$REPO/.gaia/scripts/resolve-audit-members.sh"
    chmod +x "$REPO/.gaia/scripts/resolve-audit-members.sh"

    mgf_commit "docs/guide.md" "guide"
    mgf_record 12 false "docs: guide" "docs/guide.md"
    mgf_run_merge
    assert_allowed || return 1
    posts_before="$(mgf_post_count)"
    [ "$posts_before" -ge 1 ] || { echo "control allow posted no bypass stamp" >&2; return 1; }

    mgf_commit "$row" "{}"
    label="$(bash -c '. "$1/.claude/hooks/lib/audit-scope.sh" && audit_scope_init "$1" && audit_label_for_path "$2"' _ "$REPO" "$row")"
    [ "$label" = audited ] || { echo "fixture: $row is not labeled audited" >&2; return 1; }
    mgf_record 12 false "docs: guide" "docs/guide.md" "$row"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq "$posts_before" ] || { echo "a bypass stamp was posted for an audited change" >&2; return 1; }
  done
  [ "$cases" -eq 2 ]
}

# Each case first proves the out-of-scope bypass fires (allow, one stamp POST)
# with the resolver intact, so the later deny can only come from the resolver
# being gone or unrunnable, and the POST count staying put proves no bypass
# fired on the unknown label set.
# bats test_tags=protected
@test "a missing or non-executable member resolver fires no bypass on an out-of-scope diff (case table)" {
  local row resolver posts_before cases=0
  resolver="$REPO/.gaia/scripts/resolve-audit-members.sh"
  mgf_commit "docs/guide.md" "guide"
  mgf_record 12 false "docs: guide" "docs/guide.md"
  for row in missing not-executable; do
    echo "case: $row"
    cases=$((cases + 1))
    cp "$MGF_REPO_ROOT/.gaia/scripts/resolve-audit-members.sh" "$resolver"
    chmod +x "$resolver"
    mgf_run_merge
    assert_allowed || return 1
    posts_before="$(mgf_post_count)"
    [ "$posts_before" -ge 1 ] || { echo "control allow posted no bypass stamp" >&2; return 1; }
    case "$row" in
      missing) rm -f "$resolver" ;;
      not-executable) chmod -x "$resolver" ;;
    esac
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq "$posts_before" ] || { echo "a bypass stamp was posted on the deny" >&2; return 1; }
  done
  [ "$cases" -eq 2 ]
}

@test "chore(deps) bypass allows only a manifest-only record bound to the named pull request (case table)" {
  echo "case: manifest-only dep bump allows"
  chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
  mgf_run_merge
  assert_allowed || return 1

  echo "case: a merge naming another number denies"
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_denied || return 1

  echo "case: a dep-bump title whose PR changes app/ needs a record"
  chore_deps_row "chore(deps): bump the github-actions group" apps/web/app/x.ts package.json apps/web/app/x.ts
  mgf_run_merge
  assert_denied || return 1

  echo "case: a record with no files needs a record"
  chore_deps_row "chore(deps): bump the github-actions group" apps/web/app/x.ts
  mgf_run_merge
  assert_denied || return 1

  echo "case: an ordinary title needs a record"
  chore_deps_row "feat: add a thing" package.json package.json
  mgf_run_merge
  assert_denied
}

@test "an empty range permits on a remote-verified base at the recorded head, and denies once HEAD leaves it" {
  # feature carries nothing main lacks: the range is empty.
  git -C "$REPO" reset --quiet --hard main
  mgf_record 12 false "chore: nothing"
  mgf_run_merge
  assert_allowed || return 1
  grep -qF -- 'the base-to-HEAD range is empty' <<<"$stderr" || return 1

  echo "case: a record head other than local HEAD keeps the range from deciding"
  jq -c '.headRefOid = "0123456789abcdef0123456789abcdef01234567"' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
  mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
  mgf_run_merge
  assert_denied
}

# On an empty range this gate scopes to local HEAD, so on a checkout synced to
# its base every merge would see an empty change set. Each row breaks one
# conjunct of gate_empty_is_decisive and must deny with no stamp: the merge
# names another pull request (the command binding), and the record's base
# branch is not fetched so the base falls to the default branch (the pr-record
# anchor). With no remote-tracking ref at all the base is local, which the
# anchor and the trust level both refuse; a pr-record anchor is only ever
# reached through a verified remote ref, so no row isolates the trust level.
@test "an empty range permits only when every conjunct holds (case table)" {
  local row command_line cases=0
  git -C "$REPO" reset --quiet --hard main
  mgf_record 12 false "chore: nothing"
  cp "$MGF_STUB_DIRECTORY/record.json" "$BATS_TEST_TMPDIR/original-record.json"
  echo "case: control"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  for row in other-pr unfetched-base local-base; do
    echo "case: $row"
    cases=$((cases + 1))
    cp "$BATS_TEST_TMPDIR/original-record.json" "$MGF_STUB_DIRECTORY/record.json"
    command_line='gh pr merge 12 --squash'
    case "$row" in
      other-pr) command_line='gh pr merge 31 --squash' ;;
      unfetched-base)
        jq -c '.baseRefName = "release"' "$BATS_TEST_TMPDIR/original-record.json" > "$MGF_STUB_DIRECTORY/record.json"
        ;;
      local-base)
        git -C "$REPO" symbolic-ref --delete refs/remotes/origin/HEAD
        git -C "$REPO" update-ref -d refs/remotes/origin/main
        ;;
    esac
    : > "$MGF_GH_LOG"
    mgf_run_merge "$command_line"
    assert_denied || return 1
    grep -qF -- 'the base-to-HEAD range is empty' <<<"$stderr" && { printf 'the empty range decided row %s\n' "$row" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted on row $row" >&2; return 1; }
  done
  [ "$cases" -eq 3 ]
}
