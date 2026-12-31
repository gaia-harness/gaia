#!/usr/bin/env bash
# Assertions on what the merge gate posted for a bypass, and a fresh sandbox per
# case-table row, for the suites over the gate's bypasses. Source it from
# `setup()`, after merge-gate-fixture.sh and package-fixture.sh.
#
# `status` and `output` are set by bats' own `run`, which the linter cannot see.
# shellcheck disable=SC2154

row_fixture_used=0

# row_fixture <label>: give a case-table row its own sandbox. The first row
# takes the one setup() built; each later row builds a fresh one under its own
# directory, because a row commits to the repository and rewrites the stub.
row_fixture() {
  unset GH_STUB_FAIL_BRANCHES GH_STUB_BASE_TIP
  if [ "$row_fixture_used" -eq 1 ]; then
    mkdir -p "$BATS_TEST_TMPDIR/row-$1"
    BATS_TEST_TMPDIR="$BATS_TEST_TMPDIR/row-$1" mgf_init || return 1
    write_builtin_descriptor "$REPO"
  fi
  row_fixture_used=1
}

# assert_one_post <description>: exactly one status POST, to the pull request's
# head, carrying the bypass fields and <description>, followed by the ready flip
# as the last gh call the gate made (the allow follows with nothing on stdout).
assert_one_post() {
  local head posts
  head="$(git -C "$REPO" rev-parse HEAD)"
  posts="$(mgf_post_lines)"
  [ "$(mgf_post_count)" -eq 1 ] || { printf 'expected one POST, log:\n%s\n' "$(cat "$MGF_GH_LOG")" >&2; return 1; }
  grep -qF -- "repos/test-owner/test-repo/statuses/${head}" <<<"$posts" || return 1
  grep -qF -- '-f state=success' <<<"$posts" || return 1
  grep -qF -- '-f context=GAIA-Audit' <<<"$posts" || return 1
  grep -qxF -- "api -X POST repos/test-owner/test-repo/statuses/${head} -f state=success -f context=GAIA-Audit -f description=$1" <<<"$posts" || return 1
  # The status comes first, then the draft-state read, and the draft flip is the
  # last gh call: a reviewer is notified only after the status that justifies it.
  [ "$(tail -n 3 "$MGF_GH_LOG")" = "${posts}
pr view 12 --json isDraft --jq .isDraft
pr ready 12" ] || { printf 'the POST is not followed by the ready flip as the last gh call:\n%s\n' "$(cat "$MGF_GH_LOG")" >&2; return 1; }
}

assert_allowed_silently() {
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { printf 'expected an allow (empty stdout), got: %s\n' "$output" >&2; return 1; }
}
