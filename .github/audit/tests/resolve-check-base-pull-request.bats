#!/usr/bin/env bats

# Tests for the --pull-request form of .github/audit/resolve-check-base.sh: which
# earlier run of a check may stand in for testing the whole pull request again.
# resolve-check-base.bats covers the form without flags.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/resolve-check-base-sandbox.sh"
  make_check_base_sandbox
  export GH_TOKEN="fake-token"
  export GITHUB_REPOSITORY="gaia-react/gaia"
}

# The --pull-request form. The mock answers with a pull request holding two
# commits, runs the caller's own --jq filter over it with real jq, and fails the
# call when $GH_FAILS is set, or on a page past the newest when
# $GH_FAILS_OLDER_PAGE is. It logs each GraphQL call to graphql-calls. $1 and $2 are the older and the newer commit's run:
# a conclusion, `<conclusion>+recorded` when the run also recorded the commit it
# tested, or `missing`. Both runs came from this repository.
install_pull_request_mock() {
  local older_commit newer_commit
  older_commit="$(sha_of HEAD~1)"
  newer_commit="$(sha_of HEAD)"
  GH_BIN="$BATS_TEST_TMPDIR/pull-request-bin"
  mkdir -p "$GH_BIN"
  jq -n --arg older "$older_commit" --arg newer "$newer_commit" --arg older_run "$1" --arg newer_run "$2" \
    --arg check "$CHECK" --arg older_tested "$OLDER_TESTED" --arg newer_tested "$NEWER_TESTED" '
    def run_of(run; tested; run_id): if run == "missing" then [] else [{workflowRun: {databaseId: run_id}, checkRuns: {nodes: [{
        name: $check, conclusion: (run | split("+")[0]),
        annotations: {nodes: ([{title: "Another notice", message: tested}]
          + (if (run | endswith("+recorded")) then [{title: "Tested commit", message: tested}] else [] end))}}]}}] end;
    {data: {repository: {pullRequest: {commits: {nodes: [
      {commit: {oid: $older, checkSuites: {nodes: run_of($older_run; $older_tested; 101)}}},
      {commit: {oid: $newer, checkSuites: {nodes: run_of($newer_run; $newer_tested; 102)}}}]}}}}}' \
    > "$BATS_TEST_TMPDIR/pull-request.json"
  printf '{"head_repository": {"full_name": "%s"}}\n' "$GITHUB_REPOSITORY" \
    | tee "$BATS_TEST_TMPDIR/run-101.json" >"$BATS_TEST_TMPDIR/run-102.json"
  cat > "$GH_BIN/gh" <<EOF
#!/usr/bin/env bash
[ -z "\${GH_FAILS:-}" ] || exit 1
case "\$2" in
  "repos/$GITHUB_REPOSITORY/actions/runs/"*) jq -r "\$4" "$BATS_TEST_TMPDIR/run-\${2##*/}.json"; exit ;;
esac
# GitHub answers a suite filter by check name with no suite for a GitHub Actions
# check, so a query using one finds no run here either.
grep -qE 'checkSuites\([^)]*checkName' <<<"\$*" && exit 0
# A page holds the newest commits before the cursor, here a commit's index, and
# each commit its newest suites alone, as GitHub's \`last:\` does.
commits=100 before=null suites=100
for argument in "\$@"; do
  case "\$argument" in
    commits=*) commits="\${argument#commits=}" ;;
    before=*) before="\${argument#before=}" ;;
    suites=*) suites="\${argument#suites=}" ;;
  esac
done
echo call >>"$BATS_TEST_TMPDIR/graphql-calls"
[ "\$before" = null ] || [ -z "\${GH_FAILS_OLDER_PAGE:-}" ] || exit 1
jq --argjson commits "\$commits" --argjson before "\$before" --argjson suites "\$suites" '
  .data.repository.pullRequest.commits |= (.nodes as \$all
    | (\$before // (\$all | length)) as \$end
    | ([\$end - \$commits, 0] | max) as \$start
    | {pageInfo: {hasPreviousPage: (\$start > 0), startCursor: (\$start | tostring)},
       nodes: [\$all[\$start:\$end][] | .commit.checkSuites.nodes |= .[-\$suites:]]})' \\
  "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/page.json"
while [ "\$1" != --jq ]; do shift; done
jq -r "\$2" "$BATS_TEST_TMPDIR/page.json"
EOF
  chmod +x "$GH_BIN/gh"
  export PATH="$GH_BIN:$PATH"
}

# HEAD_COMMIT is the head commit under test: by default one newer than both of
# the pull request's recorded commits.
resolve_for_pull_request() {
  run bash -c 'cd "$1" && shift && "$@" 2>/dev/null' _ "$SANDBOX" "$SCRIPT" \
    --head-commit "${HEAD_COMMIT-$(printf 'c%.0s' {1..40})}" "$@"
  [ "$status" -eq 0 ]
}

# The rule: only a success that recorded what it tested is a base, the newest
# such run wins, and anything else is the whole pull request.
# bats test_tags=protected
@test "the pull request form rests only on a green run that recorded its commit (case table: green, unrecorded, failed, cancelled, skipped, missing; with and without main merged in)" {
  local merged newer older expected_commit expected_tested checked=0
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  for merged in no yes; do
    if [ "$merged" = yes ]; then
      git -C "$SANDBOX" checkout --quiet main
      add_commit moved
      git -C "$SANDBOX" checkout --quiet feature
      git -C "$SANDBOX" merge --quiet --no-edit main
    fi
    add_commit "older-$merged"
    add_commit "newer-$merged"
    for newer in SUCCESS+recorded SUCCESS FAILURE+recorded FAILURE CANCELLED SKIPPED missing; do
      for older in SUCCESS+recorded SUCCESS FAILURE CANCELLED SKIPPED missing; do
        install_pull_request_mock "$older" "$newer"
        expected_commit=main
        expected_tested=""
        if [ "$newer" = SUCCESS+recorded ]; then
          expected_commit="$(sha_of HEAD)"
          expected_tested="$NEWER_TESTED"
        elif [ "$older" = SUCCESS+recorded ]; then
          expected_commit="$(sha_of HEAD~1)"
          expected_tested="$OLDER_TESTED"
        fi
        resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
        [ "$output" = "$expected_commit" ] || { echo "merged=$merged older=$older newer=$newer: commit $output, expected $expected_commit"; return 1; }
        resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
        [ "$output" = "$expected_tested" ] || { echo "merged=$merged older=$older newer=$newer: tested '$output', expected '$expected_tested'"; return 1; }
        checked=$((checked + 1))
      done
    done
  done
  [ "$checked" -eq 84 ]
}

@test "the pull request form compares the whole pull request when it cannot look an earlier run up (case table)" {
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  add_commit older
  add_commit newer
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  # The lookup works, so each case below fails on its own condition.
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ "$output" = "$NEWER_TESTED" ]

  echo "case: a run no pull request started"
  resolve_for_pull_request --pull-request "" --print commit "$CHECK"
  [ "$output" = main ]
  resolve_for_pull_request --pull-request "" --print tested "$CHECK"
  [ -z "$output" ]

  echo "case: GitHub does not answer"
  GH_FAILS=1 resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
  [ "$output" = main ]
  GH_FAILS=1 resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ]

  echo "case: a green commit the branch no longer holds is no diff base"
  git -C "$SANDBOX" checkout --quiet -B feature main
  add_commit rewritten
  resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
  [ "$output" = main ]

  echo "case: a record that is no commit"
  add_commit newest
  NEWER_TESTED="not a commit"
  OLDER_TESTED="not a commit"
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ]

  echo "case: no token"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  unset GH_TOKEN
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ]
}

# set_run_origin <older|newer> <repository, `deleted`, or `none`>: which
# repository's commit started that commit's workflow run; `none` is a check no
# workflow run made.
set_run_origin() {
  local index=0 run_id=101
  [ "$1" = older ] || { index=1; run_id=102; }
  case "$2" in
    none)
      jq --argjson index "$index" '.data.repository.pullRequest.commits.nodes[$index].commit.checkSuites.nodes[0].workflowRun = null' \
        "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
      mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
      ;;
    deleted) printf '{"head_repository": null}\n' >"$BATS_TEST_TMPDIR/run-$run_id.json" ;;
    *) printf '{"head_repository": {"full_name": "%s"}}\n' "$2" >"$BATS_TEST_TMPDIR/run-$run_id.json" ;;
  esac
}

# Another repository's workflow writes its own records, so they can name any
# commit, the head holding the code under test included.
# bats test_tags=protected
@test "the pull request form counts a record only when its run came from this repository (case table: origin of the older and the newer run)" {
  local older newer expected expected_commit expected_tested checked=0
  add_commit older
  add_commit newer
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(sha_of HEAD)"
  while IFS='|' read -r older newer expected; do
    install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
    set_run_origin older "$older"
    set_run_origin newer "$newer"
    case "$expected" in
      newer) expected_commit="$(sha_of HEAD)" expected_tested="$NEWER_TESTED" ;;
      older) expected_commit="$(sha_of HEAD~1)" expected_tested="$OLDER_TESTED" ;;
      whole) expected_commit=main expected_tested="" ;;
    esac
    resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
    [ "$output" = "$expected_commit" ] || { echo "$older|$newer: commit $output"; return 1; }
    resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
    [ "$output" = "$expected_tested" ] || { echo "$older|$newer: tested '$output'"; return 1; }
    checked=$((checked + 1))
  done <<'EOF'
gaia-react/gaia|gaia-react/gaia|newer
gaia-react/gaia|someone/gaia|older
gaia-react/gaia|deleted|older
gaia-react/gaia|none|older
someone/gaia|someone/gaia|whole
none|deleted|whole
EOF
  [ "$checked" -eq 6 ]

  echo "case: GitHub does not say where the newest run came from"
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  rm "$BATS_TEST_TMPDIR/run-102.json"
  resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
  [ "$output" = main ] || return 1
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ] || return 1

  echo "case: one commit holds a record from each repository"
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  jq '.data.repository.pullRequest.commits.nodes |= [.[1] | .commit.checkSuites.nodes += [.commit.checkSuites.nodes[0]
      | .workflowRun.databaseId = 103 | .checkRuns.nodes[0].annotations.nodes[].message = ("f" * 40)]]' \
    "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
  mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
  printf '{"head_repository": {"full_name": "someone/gaia"}}\n' >"$BATS_TEST_TMPDIR/run-103.json"
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ "$output" = "$NEWER_TESTED" ]
}

# Each title or body edit of a pull request can add a workflow run, and so a
# suite, to its head commit.
@test "the pull request form still finds a record behind many later workflow runs on the same commit" {
  add_commit older
  add_commit newer
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  install_pull_request_mock FAILURE SUCCESS+recorded
  jq '.data.repository.pullRequest.commits.nodes[1].commit.checkSuites.nodes
      += [range(30) | {workflowRun: {databaseId: (200 + .)}, checkRuns: {nodes: []}}]' \
    "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
  mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ "$output" = "$NEWER_TESTED" ]
}

# Each page costs rate limit, so the lookup reads no more of them than it needs.
@test "the pull request form reads older commits a page at a time and stops at the first usable record (case table: newest page, older page, older page unanswered, past the bound)" {
  local newer_count expected calls checked=0
  add_commit older
  add_commit newer
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  while IFS='|' read -r newer_count expected calls; do
    install_pull_request_mock SUCCESS+recorded missing
    jq --argjson count "$newer_count" '.data.repository.pullRequest.commits.nodes
        |= [.[0]] + [range($count) | {commit: {oid: ("d" * 40), checkSuites: {nodes: []}}}]' \
      "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
    mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
    rm -f "$BATS_TEST_TMPDIR/graphql-calls"
    [ "$expected" != older ] || expected="$OLDER_TESTED"
    resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
    [ "$output" = "$expected" ] || { echo "newer=$newer_count: tested '$output', expected '$expected'"; return 1; }
    [ "$(grep -c call "$BATS_TEST_TMPDIR/graphql-calls")" -eq "$calls" ] \
      || { echo "newer=$newer_count: $(grep -c call "$BATS_TEST_TMPDIR/graphql-calls") calls, expected $calls"; return 1; }
    checked=$((checked + 1))
  done <<'EOF'
4|older|1
5|older|2
12|older|3
20||4
EOF
  [ "$checked" -eq 4 ]

  echo "case: the log tells a cut-off lookup from a finished one"
  for newer_count in 20 12; do
    install_pull_request_mock missing missing
    jq --argjson count "$newer_count" '.data.repository.pullRequest.commits.nodes
        |= [.[0]] + [range($count) | {commit: {oid: ("d" * 40), checkSuites: {nodes: []}}}]' \
      "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
    mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
    run bash -c 'cd "$1" && shift && "$@" 2>&1 >/dev/null' _ "$SANDBOX" "$SCRIPT" \
      --head-commit "$(printf 'c%.0s' {1..40})" --pull-request 7 --print tested "$CHECK"
    [ "$status" -eq 0 ] || return 1
    if [ "$newer_count" -eq 20 ]; then
      grep -qF "the lookup was cut off after the pull request's newest 20 commits" <<<"$output" \
        || { echo "cut off, logged: $output"; return 1; }
      grep -qF "no earlier commit passed" <<<"$output" && { echo "cut off, logged: $output"; return 1; }
    else
      grep -qF "no earlier commit passed" <<<"$output" || { echo "finished, logged: $output"; return 1; }
    fi
  done

  echo "case: GitHub does not answer for an older page"
  install_pull_request_mock SUCCESS+recorded missing
  jq '.data.repository.pullRequest.commits.nodes
      |= [.[0]] + [range(5) | {commit: {oid: ("d" * 40), checkSuites: {nodes: []}}}]' \
    "$BATS_TEST_TMPDIR/pull-request.json" >"$BATS_TEST_TMPDIR/edited.json"
  mv "$BATS_TEST_TMPDIR/edited.json" "$BATS_TEST_TMPDIR/pull-request.json"
  GH_FAILS_OLDER_PAGE=1 resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ]
}

# bats test_tags=protected
@test "the pull request form never rests on a record made on the head commit under test (case table: earlier green commit, none, no head given)" {
  add_commit older
  add_commit newer
  OLDER_TESTED="$(printf 'a%.0s' {1..40})"
  NEWER_TESTED="$(printf 'b%.0s' {1..40})"
  HEAD_COMMIT="$(sha_of HEAD)"
  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
  [ "$output" = "$(sha_of HEAD~1)" ] || return 1
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ "$output" = "$OLDER_TESTED" ] || return 1

  install_pull_request_mock FAILURE SUCCESS+recorded
  resolve_for_pull_request --pull-request 7 --print commit "$CHECK"
  [ "$output" = main ] || return 1
  resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
  [ -z "$output" ] || return 1

  install_pull_request_mock SUCCESS+recorded SUCCESS+recorded
  for HEAD_COMMIT in "" HEAD; do
    resolve_for_pull_request --pull-request 7 --print tested "$CHECK"
    [ -z "$output" ] || return 1
  done
}
