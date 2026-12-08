#!/usr/bin/env bats

# Tests for .claude/hooks/post-audit-status.sh.
#
# Handed an EARNED marker, the hook posts the GAIA-Audit success commit status
# on the PUSHED PR head (head_sha, resolved via `gh pr view --json headRefOid,title,files`,
# falling back to the upstream tracking tip and then local HEAD) once every
# dispatched Code Audit Team member has cleared. Handed a REFUSAL it posts
# state=failure and skips that member-aware gate entirely (case 9 below).
# Fail-safe asymmetry is its governing invariant on both arms: every
# precondition that fails DECLINES with a marker line on stdout and exit 0, so
# an absent status can never invert into a cleared gate.
#
# Covered here:
#   1. no marker-path argument              -> exit 2, usage on stderr
#   2. marker absent                        -> decline "marker absent"
#   3. present non-writer-produced marker   -> decline "marker not a valid clearance"
#   4. un-pushed tree-changing work         -> decline "audited tree not on pushed head"
#   5. un-pushed content-preserving commit  -> decline "stamp not pushed", in both
#      shapes (empty commit on the pushed path, message amend of a pushed
#      commit), neither of which the tree guard can see
#   6. local HEAD == pushed PR head         -> posts, targeting the pushed head
#   7. no PR and no upstream                -> head_sha falls back to local HEAD, so
#      the sha guard does not fire and the run reaches the POST
#   8. detached HEAD at the PR head sha (the CI checkout shape) -> posts
#   9. a writer-shaped REFUSAL               -> posts state=failure on the pushed
#      head, including when the same digest's earned marker sits beside it, with
#      a description that carries neither the cleared shape nor a version in
#      field 1; a refusal naming another member declines on the same
#      well-formedness key the success arm uses, and the pushed-head guards
#      apply to the failure state too
#  10. a base tip GitHub reports that is not present locally -> the success arm
#      declines naming `git fetch origin` while the refusal arm still posts;
#      the full set of base states lives in the sibling suite
#
# Case 5 is the regression this suite exists to pin. A content-preserving
# commit that exists only locally leaves local HEAD's tree byte-identical to
# the pushed head's tree and the tree guard is blind to it. Posting there lands
# the success status on the older head; pushing the commit afterwards advances
# the PR head and strands
# the status on a sha no reader checks, so a required GAIA-Audit check waits
# forever. The sha guard is the deterministic backstop under the audit members'
# push-then-post ordering.
#
# Harness: `gh` is stubbed on a prepended PATH (mirroring
# pr-merge-audit-check.bats). The stub answers `auth`, `pr view` (the head sha
# the test chooses, or a non-zero exit for "no PR"), and `repo view`, and
# records every `gh api` invocation to a file so a test can assert whether a
# POST happened and which sha it targeted. Every fixture digest comes from the
# real digest engine, never a hardcoded value.
#
# Ownership. Two suites guard this one hook, each run by its own shard leg of
# .github/workflows/audit-ci-tests.yml's matrix (this file lands in one of the
# hooks shards; .github/audit/tests/ runs whole as the `audit`
# shard), both armed by that job's shared `code` path filter. This suite owns
# the usage and marker-shape preconditions, the
# divergence guards as enumerated decline lines, and the head_sha fallback
# paths. Its sibling .github/audit/tests/post-audit-status.bats owns the
# member-aware gate arms and the status-target arms; it installs the real
# resolver and its gh mock rejects a status posted to a sha its bare remote
# does not carry. Add a new arm to whichever suite already owns its family
# instead of duplicating it in both.
#
# Scope limit to read the two posting arms honestly. REPO stages only
# .gaia/VERSION and README.md, so .gaia/scripts/resolve-audit-members.sh is not
# executable inside the fixture and the hook's member-aware gate is SKIPPED in
# every test here (the hook's `[ -x "$resolver" ]` branch falls through to the
# single-marker POST). The posting arms therefore clear less of the precondition
# chain than a green line suggests: they prove the sha guard lets a matching head
# through, not that a full dispatched roster cleared. The member-aware gate is
# deliberately covered by the sibling suite instead, and no resolver stub belongs
# here.


setup() {
  PLANT_REVIEW_HELPER="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/plant-review-record.sh"
  export PLANT_REVIEW_HELPER
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-roster.sh"
  HOOK_ABSOLUTE_PATH=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)/post-audit-status.sh
  DIGEST_LIBRARY=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks/lib" && pwd)/audit-digest.sh
  REPO=$(mktemp -d -t post-audit-status-test-XXXXXX)
  REMOTE=$(mktemp -d -t post-audit-status-remote-XXXXXX)

  # Bare upstream so a test can simulate a "pushed" head.
  git -C "$REMOTE" init --bare --quiet --initial-branch=main

  git -C "$REPO" init --quiet --initial-branch=main
  git -C "$REPO" config user.email "test@example.com"
  git -C "$REPO" config user.name "Test"
  git -C "$REPO" config commit.gpgsign false

  mkdir -p "$REPO/.gaia"
  printf '1.2.3\n' > "$REPO/.gaia/VERSION"
  echo "# readme" > "$REPO/README.md"
  seed_audit_roster "$REPO"
  git -C "$REPO" add .gaia/audit-ci.yml .gaia/VERSION README.md
  git -C "$REPO" commit --quiet -m "init"
  # The base tip the gh stub reports for the PR's base branch: the commit the
  # branch forked from, present locally, so the merge base is the init commit.
  BASE_TIP=$(git -C "$REPO" rev-parse HEAD)

  API_CALLS="$BATS_TEST_TMPDIR/api-calls"
  CASE_STARTED=""
}

teardown() {
  [ -n "${REPO:-}" ] && rm -rf "$REPO" || true
  [ -n "${REMOTE:-}" ] && rm -rf "$REMOTE" || true
  return 0
}

# Helper: start one row of a case table. The first row uses the fixture setup
# already built; every later row tears it down and builds a fresh repo, remote
# and stub state, because each row needs its own repo shape.
next_case() {
  echo "row: $1"
  if [ -n "${CASE_STARTED:-}" ]; then
    cd "$BATS_TEST_TMPDIR" || return 1
    teardown
    rm -rf "$BATS_TEST_TMPDIR/pr-body" "$BATS_TEST_TMPDIR/is-draft" \
      "$BATS_TEST_TMPDIR/ready-rc" "$BATS_TEST_TMPDIR/ready-stderr" \
      "$BATS_TEST_TMPDIR/base-branch-fails" "$BATS_TEST_TMPDIR/call-order" \
      "$BATS_TEST_TMPDIR/gate-owed-calls" "$BATS_TEST_TMPDIR/mirror" \
      "$BATS_TEST_TMPDIR/hook-tree" "$API_CALLS"
    setup
  fi
  CASE_STARTED=1
}

# Helper: copy the notebook library (with its own loads) from tree $1 into
# tree $2, so a scratch hook copy finds the plan run the real checkout would.
copy_notebook_libraries() {
  local from_scripts="$1/.gaia/scripts" to_scripts="$2/.gaia/scripts"
  mkdir -p "$to_scripts"
  cp -R "$from_scripts/notebook" "$to_scripts/notebook"
  cp "$from_scripts/with-ledger-lock.sh" "$to_scripts/"
  cp "$from_scripts/exclusive-lock-lib.sh" "$from_scripts/main-root-lib.sh" "$to_scripts/"
}

# Helper: run the hook from a scratch copy of its tree, so a stub owed-gate
# script sits at the path the hook calls. The other cases here reach the real
# script, which reads no record in this checkout and reports clear.
use_hook_copy() {
  local real_root
  real_root=$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)
  HOOK_TREE="$BATS_TEST_TMPDIR/hook-tree"
  mkdir -p "$HOOK_TREE/.claude/hooks" "$HOOK_TREE/.gaia/scripts"
  cp "$real_root/.claude/hooks/post-audit-status.sh" "$HOOK_TREE/.claude/hooks/"
  cp -R "$real_root/.claude/hooks/lib" "$HOOK_TREE/.claude/hooks/lib"
  cp "$real_root/.gaia/scripts/main-root-lib.sh" "$real_root/.gaia/scripts/audit-key-lib.sh" "$HOOK_TREE/.gaia/scripts/"
  cp "$real_root/.gaia/scripts/audit-loop-state-lib.sh" "$real_root/.gaia/scripts/branch-name-lib.sh" \
    "$real_root/.gaia/scripts/exclusive-lock-lib.sh" "$real_root/.gaia/scripts/branch-authorship-lib.sh" \
    "$real_root/.gaia/scripts/filing-outcomes-lib.sh" "$real_root/.gaia/scripts/pr-body-sections-lib.sh" "$HOOK_TREE/.gaia/scripts/"
  copy_notebook_libraries "$real_root" "$HOOK_TREE"
  HOOK_ABSOLUTE_PATH="$HOOK_TREE/.claude/hooks/post-audit-status.sh"
  set_gate_owed_status "${1:-0}"
}

# Helper: the stub owed-gate script exits with $1 on `status` and logs its call.
set_gate_owed_status() {
  {
    printf '#!/usr/bin/env bash\n'
    printf 'printf "%%s\\n" "$*" >> "%s/gate-owed-calls"\n' "$BATS_TEST_TMPDIR"
    printf 'exit %s\n' "$1"
  } > "$HOOK_TREE/.gaia/scripts/audit-gate-owed.sh"
  chmod +x "$HOOK_TREE/.gaia/scripts/audit-gate-owed.sh"
}

# Helper: link the local repo to the bare upstream and push HEAD.
push_head_to_upstream() {
  git -C "$REPO" remote add origin "$REMOTE"
  git -C "$REPO" push --quiet --set-upstream origin main
}

# Helper: the real branch-own digest, sourced fresh in a subshell (mirroring
# the other hook suites), so a fixture marker carries the SAME digest the
# hook itself derives rather than a hardcoded one. The merge base is the one the
# hook derives from the stub's base tip.
digest_of() {
  local root="$1" member="$2" target="${3:-HEAD}"
  bash -c '. "$1"; merge_base=$(audit_branch_patch_merge_base "$2" "$3" HEAD) || exit 1; audit_branch_member_digest "$2" "$4" "$merge_base" "$5"' \
    _ "$DIGEST_LIBRARY" "$root" "$BASE_TIP" "$member" "$target"
}

# Write a writer-shaped schema-3 EARNED clearance for MEMBER, keyed to MEMBER's
# OWN content digest at REPO's current HEAD, and print the marker path. Only
# such a marker passes the hook's clearance_acceptable precondition.
write_marker() {
  local member="${1:-code-audit-frontend}" digest tree sha path sidecar
  digest=$(digest_of "$REPO" "$member")
  tree=$(git -C "$REPO" rev-parse "HEAD^{tree}")
  sha=$(git -C "$REPO" rev-parse HEAD)
  if [ "$member" = "code-audit-frontend" ]; then
    path="$REPO/.gaia/local/audit/${digest}.ok"
    sidecar="true"
  else
    path="$REPO/.gaia/local/audit/${digest}.${member}.ok"
    sidecar="false"
  fi
  mkdir -p "$(dirname "$path")"
  printf '{"version":"1.2.3","schema":3,"member":"%s","provenance":"earned","digest":"%s","tree":"%s","sha":"%s","audited_at":"2026-01-01T00:00:00Z","sidecar":%s}\n' \
    "$member" "$digest" "$tree" "$sha" "$sidecar" > "$path"
  printf '%s\n' "$path"
}

# Write a writer-shaped schema-3 REFUSAL for MEMBER, keyed to MEMBER's OWN
# content digest at REPO's current HEAD, and print its path. The refusal twin of
# write_marker above; only such an artifact reaches the hook's failure arm.
write_refusal() {
  local member="${1:-code-audit-frontend}" digest tree sha path
  digest=$(digest_of "$REPO" "$member")
  tree=$(git -C "$REPO" rev-parse "HEAD^{tree}")
  sha=$(git -C "$REPO" rev-parse HEAD)
  if [ "$member" = "code-audit-frontend" ]; then
    path="$REPO/.gaia/local/audit/${digest}.refused"
  else
    path="$REPO/.gaia/local/audit/${digest}.${member}.refused"
  fi
  mkdir -p "$(dirname "$path")"
  printf '{"version":"1.2.3","schema":3,"member":"%s","provenance":"refused","digest":"%s","tree":"%s","sha":"%s","audited_at":"2026-01-01T00:00:00Z","sidecar":true}\n' \
    "$member" "$digest" "$tree" "$sha" > "$path"
  printf '%s\n' "$path"
}

# Install a gh stub on a prepended PATH.
#   $1  the sha `gh pr view --json headRefOid,title,files` reports; empty means "no PR
#       resolvable" for that read (the stub exits non-zero, as gh does off a PR
#       branch). The reply carries no title line, which the hook reads as an
#       unreadable title. The base-branch read answers `main` regardless, so a
#       case about the head fallback still reaches the success arm's base check.
#   $2  the exit status the statuses POST returns (default 0, a successful POST).
# The stub answers the base branch lookup (`main`) and the base tip lookup
# ($BASE_TIP) without recording them: only the statuses POST is appended to
# $API_CALLS, so a test can assert a POST happened on the expected sha, or that
# none happened at all.
install_gh_stub() {
  local pr_head="${1:-}" api_exit_status="${2:-0}"
  STUB_BINARY_DIRECTORY="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$STUB_BINARY_DIRECTORY"
  printf '%s' "$pr_head" > "$BATS_TEST_TMPDIR/pr-head"
  printf '%s' "$api_exit_status" > "$BATS_TEST_TMPDIR/api-rc"
  printf '%s' "$BASE_TIP" > "$BATS_TEST_TMPDIR/base-tip"
  : > "$API_CALLS"
  cat > "$STUB_BINARY_DIRECTORY/gh" <<EOF
#!/usr/bin/env bash
stub_directory="$BATS_TEST_TMPDIR"
EOF
  cat >> "$STUB_BINARY_DIRECTORY/gh" <<'EOF'
case "$1" in
  auth) exit 0 ;;
  pr)
    if [ "$2" = ready ]; then
      printf '%s\n' "$*" >> "$stub_directory/call-order"
      [ ! -f "$stub_directory/ready-stderr" ] || cat "$stub_directory/ready-stderr" >&2
      exit "$(cat "$stub_directory/ready-rc" 2>/dev/null || printf 0)"
    fi
    case " $* " in
      *" baseRefName "*)
        [ ! -f "$stub_directory/base-branch-fails" ] || exit 1
        printf 'main\n'
        exit 0
        ;;
    esac
    # The draft-state read before a success flip: true unless a case plants
    # false, kept out of call-order so the flip order stays readable.
    case " $* " in
      *" isDraft "*)
        cat "$stub_directory/is-draft" 2>/dev/null || printf 'true\n'
        exit 0
        ;;
    esac
    # The body read: the PR number and head branch on two lines, then the body a
    # case plants, else one stamped for the PR head and carrying a complete PR
    # review section.
    case " $* " in
      *" number,headRefName,body "*)
        printf '7\nfeat/review-fixture\n'
        if [ -f "$stub_directory/pr-body" ]; then
          cat "$stub_directory/pr-body"
        else
          . "$PLANT_REVIEW_HELPER"; plant_review_record feat/review-fixture 7 "$(cat "$stub_directory/pr-head")"
          printf '<!-- gaia-pr-body-head: %s -->\n' "$(cat "$stub_directory/pr-head")"
          printf '<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `%.9s`.\n\nNo findings.\n<!-- gaia:pr-review:end -->\n' "$(cat "$stub_directory/pr-head")"
        fi
        exit 0
        ;;
    esac
    pr_head="$(cat "$stub_directory/pr-head")"
    [ -n "$pr_head" ] || exit 1
    printf '%s\n' "$pr_head"
    [ ! -f "$stub_directory/pr-title" ] || printf '%s\n' "$(cat "$stub_directory/pr-title")"
    exit 0
    ;;
  repo) printf 'gaia-react/gaia\n'; exit 0 ;;
  api)
    case "$2" in
      repos/*/branches/*)
        cat "$stub_directory/base-tip"
        exit 0
        ;;
    esac
    printf '%s\n' "$*" >> "$stub_directory/api-calls"
    printf '%s\n' "$*" >> "$stub_directory/call-order"
    exit "$(cat "$stub_directory/api-rc")"
    ;;
  *) exit 0 ;;
esac
EOF
  chmod +x "$STUB_BINARY_DIRECTORY/gh"
  export PATH="$STUB_BINARY_DIRECTORY:$PATH"
}

# An empty commit: HEAD advances, every blob stays
# byte-identical, so the audited tree is still the pushed head's tree.
empty_commit() {
  git -C "$REPO" commit --quiet --allow-empty -m "chore: code review audit passed"
}

# A message amend of an already-pushed commit: HEAD's sha rotates, the tree is
# untouched.
amend_message() {
  local message
  message="$(git -C "$REPO" log -1 --format='%B')"
  git -C "$REPO" commit --quiet --amend -m "${message}
amended locally"
}

# Assert no POST reached the API (the fail-safe half of every decline arm).
assert_no_post() {
  [ -f "$API_CALLS" ] || return 0
  [ ! -s "$API_CALLS" ] || return 1
  return 0
}

# -----------------------------------------------------------------------------
# Usage + marker preconditions
# -----------------------------------------------------------------------------

@test "no marker-path argument: exits 2 with the usage line on stderr" {
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"

  cd "$REPO"
  run bash -c "'$HOOK_ABSOLUTE_PATH' 2>/dev/null"
  [ "$status" -eq 2 ]
  [ -z "$output" ]

  run bash -c "'$HOOK_ABSOLUTE_PATH' 2>&1"
  [ "$status" -eq 2 ]
  grep -qF -- "usage: post-audit-status.sh <marker-path>" <<<"$output" || return 1
  assert_no_post
}

@test "marker preconditions: an absent marker and another member's refusal each decline with a named marker line and post nothing" {
  next_case "marker absent: declines"
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  digest=$(digest_of "$REPO" code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$REPO/.gaia/local/audit/${digest}.ok"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: marker absent" ]
  assert_no_post

  next_case "refusal whose body names another member: declines as not a valid clearance"
  # The failure arm reuses the same well-formedness key the success arm does,
  # so a refusal that is not this member's own for this digest posts nothing.
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"

  digest=$(digest_of "$REPO" code-audit-frontend)
  path="$REPO/.gaia/local/audit/${digest}.refused"
  mkdir -p "$(dirname "$path")"
  printf '{"version":"1.2.3","schema":3,"member":"code-audit-maintainer-shell","provenance":"refused","digest":"%s","tree":"t","sha":"s"}\n' \
    "$digest" > "$path"

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$path"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: marker not a valid clearance" ]
  assert_no_post || return 1
}

# bats test_tags=protected
@test "marker present but not writer-produced: declines as not a valid clearance" {
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  digest=$(digest_of "$REPO" code-audit-frontend)
  marker="$REPO/.gaia/local/audit/${digest}.ok"
  mkdir -p "$(dirname "$marker")"
  # A hand-written, non-JSON body at the right path: present, but nothing the
  # shared clearance writer would ever produce.
  printf 'audited, trust me\n' > "$marker"

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: marker not a valid clearance" ]
  assert_no_post
}

# -----------------------------------------------------------------------------
# Divergence guards
# -----------------------------------------------------------------------------

@test "divergence guards: tree-changing, empty-commit and amend un-pushed work decline on both success and refusal arms" {
  next_case "un-pushed tree-changing work: declines audited tree not on pushed head"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  # Real content divergence: a tracked change committed locally and never
  # pushed, so the audited tree is not the tree the PR head carries.
  echo "export const x = 1;" > "$REPO/x.ts"
  git -C "$REPO" add x.ts
  git -C "$REPO" commit --quiet -m "local work"

  # The marker is written AFTER the divergent commit: the change rotates the
  # frontend digest, so a marker keyed to the earlier digest would decline one
  # guard earlier and this test would pass for the wrong reason.
  marker=$(write_marker code-audit-frontend)

  # The fixture's discriminating property: the trees genuinely differ here.
  [ "$(git -C "$REPO" rev-parse 'HEAD^{tree}')" != "$(git -C "$REPO" rev-parse "${pushed_sha}^{tree}")" ]

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: audited tree not on pushed head" ]
  assert_no_post

  next_case "un-pushed empty commit: declines stamp not pushed (tree guard is blind to it)"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  marker=$(write_marker code-audit-frontend)
  empty_commit

  # The fixture's discriminating property: the tree guard passes (identical
  # trees) while the shas differ, which is exactly the arm under test.
  [ "$(git -C "$REPO" rev-parse 'HEAD^{tree}')" = "$(git -C "$REPO" rev-parse "${pushed_sha}^{tree}")" ]
  [ "$(git -C "$REPO" rev-parse HEAD)" != "$pushed_sha" ]

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: stamp not pushed" ]
  assert_no_post

  next_case "un-pushed message amend on a pushed commit: declines stamp not pushed"
  # The amended commit is branch work on top of the base tip, so the base tip
  # the stub reports survives the amend.
  printf 'branch work\n' > "$REPO/branch-work.txt"
  git -C "$REPO" add branch-work.txt
  git -C "$REPO" commit --quiet -m "branch work"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  marker=$(write_marker code-audit-frontend)
  amend_message

  [ "$(git -C "$REPO" rev-parse 'HEAD^{tree}')" = "$(git -C "$REPO" rev-parse "${pushed_sha}^{tree}")" ]
  [ "$(git -C "$REPO" rev-parse HEAD)" != "$pushed_sha" ]

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: stamp not pushed" ]
  assert_no_post

  next_case "refusal on un-pushed tree-changing work: declines rather than posting"
  # The pushed-head guards apply to both states. Declining here is the
  # fail-safe direction: the local gate still denies the merge, and a head the
  # audit never covered carries no success to retract.
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  echo "unpushed change" >> "$REPO/README.md"
  git -C "$REPO" add README.md
  git -C "$REPO" commit --quiet -m "unpushed"
  refusal=$(write_refusal code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: audited tree not on pushed head" ]
  assert_no_post || return 1
}

# -----------------------------------------------------------------------------
# Posting arms: the sha guard must not fire where local HEAD IS the target
# -----------------------------------------------------------------------------

@test "success posts on the pushed head and creates or amends no commit" {
  next_case "local HEAD is the pushed PR head: posts the success status on that sha"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  marker=$(write_marker code-audit-frontend)
  digest=$(digest_of "$REPO" code-audit-frontend)
  tree=$(git -C "$REPO" rev-parse "HEAD^{tree}")
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: posted GAIA-Audit success ${short}" ]

  # The POST targets the pushed head, and carries the three-field description.
  grep -qF -- "repos/gaia-react/gaia/statuses/${pushed_sha}" "$API_CALLS" || return 1
  grep -qF -- "state=success" "$API_CALLS" || return 1
  grep -qF -- "context=GAIA-Audit" "$API_CALLS" || return 1
  grep -qF -- "description=1.2.3 ${digest} ${tree}" "$API_CALLS" || return 1

  next_case "posting the status creates and amends no commit: HEAD is the same sha afterwards"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  marker=$(write_marker code-audit-frontend)
  count_before=$(git -C "$REPO" rev-list --count HEAD)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  grep -qF "status: posted GAIA-Audit success" <<<"$output" || return 1
  [ "$(git -C "$REPO" rev-parse HEAD)" = "$pushed_sha" ]
  [ "$(git -C "$REPO" rev-list --count HEAD)" = "$count_before" ]
}

@test "no PR and no upstream: head_sha falls back to local HEAD, so the sha guard does not fire" {
  # No remote at all and no PR resolvable, so both fallbacks land on local
  # HEAD. head_sha then equals local HEAD by construction and the sha guard
  # must stay silent; the run reaches the POST, which fails on its own here
  # (api_exit_status 1) and declines "post failed", unchanged by the sha guard.
  install_gh_stub "" 1
  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: post failed" ]
  # Reaching the POST at all is the proof the sha guard did not fire.
  grep -qF -- "repos/gaia-react/gaia/statuses/$(git -C "$REPO" rev-parse HEAD)" "$API_CALLS" || return 1
}

# -----------------------------------------------------------------------------
# Refusal arm: the compensating failure status
# -----------------------------------------------------------------------------
# Refusal precedence has a server-side signal only if the refusal itself posts
# one. GitHub's auto-merge fires on the required GAIA-Audit status and never
# runs the merge hook that honors a refusal, so a refusal landing behind an
# already-green status merges over it unless a failure post retracts that green.
# These arms pin the post, its state, and the description shape that keeps it
# unreadable as cleared.

@test "refusal arm posts failure under every precondition state (current digest, no VERSION, description shape, earned marker beside it, absent base tip, owed gate steps)" {
  next_case "refusal for the current digest: posts the failure status on the pushed head"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  refusal=$(write_refusal code-audit-frontend)
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$output" = "status: posted GAIA-Audit failure ${short}" ]

  grep -qF -- "repos/gaia-react/gaia/statuses/${pushed_sha}" "$API_CALLS" || return 1
  grep -qF -- "state=failure" "$API_CALLS" || return 1
  grep -qF -- "context=GAIA-Audit" "$API_CALLS" || return 1

  next_case "refusal posts with no .gaia/VERSION: the arm reads neither the version nor the frontend digest"
  # The success description's inputs are not the refusal description's, so
  # declining a retraction over a field it never reads would withhold it while
  # the stale success it exists to retract stands.
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  refusal=$(write_refusal code-audit-frontend)
  rm -f "$REPO/.gaia/VERSION"
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$output" = "status: posted GAIA-Audit failure ${short}" ]
  grep -qF -- "state=failure" "$API_CALLS" || return 1

  next_case "refusal description carries neither the cleared shape nor a version in field 1"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  refusal=$(write_refusal code-audit-frontend)
  digest=$(digest_of "$REPO" code-audit-frontend)
  tree=$(git -C "$REPO" rev-parse "HEAD^{tree}")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  # Names the refusing member and the exact content, so an operator can find
  # the artifact on disk.
  grep -qF -- "description=refused by code-audit-frontend ${digest}" "$API_CALLS" || return 1
  # And can never be read as cleared by a state-blind reader.
  grep -qF -- "description=1.2.3 ${digest} ${tree}" "$API_CALLS" && return 1
  true

  next_case "refusal posts even when the earned marker for the same digest is present"
  # The incident shape: an earlier wave cleared and posted success, a later wave
  # of the same member refused the same content. The writer publishes the
  # refusal BESIDE the earned marker rather than replacing it, so both are on
  # disk and the refusal must still post its retraction.
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  write_marker code-audit-frontend >/dev/null
  refusal=$(write_refusal code-audit-frontend)
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")
  # No resolver is executable in this fixture, so the member-aware gate is
  # skipped here by construction (see the scope limit in this file's header);
  # the refused-member-inside-the-gate arm lives in the sibling suite that
  # installs the real resolver.

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$output" = "status: posted GAIA-Audit failure ${short}" ]
  grep -qF -- "state=failure" "$API_CALLS" || return 1

  next_case "refusal with a base tip that is not present locally: still posts the failure status"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  refusal=$(write_refusal code-audit-frontend)
  printf '%s' "$ABSENT_TIP" > "$BATS_TEST_TMPDIR/base-tip"
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$output" = "status: posted GAIA-Audit failure ${short}" ]
  grep -qF -- "state=failure" "$API_CALLS" || return 1

  next_case "the refusal arm posts a failure even with gate steps owed"
  use_hook_copy 1
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_refusal)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [[ "$output" == *"posted GAIA-Audit failure"* ]] || return 1
  [ -s "$API_CALLS" ]
}

@test "caller's own live refusal blocks its earned marker's success post, with no resolver" {
  # An earned write never clears a same-digest refusal (only --supersede-refusal
  # does), so a member that refused and was then re-run plainly holds BOTH
  # artifacts. The member-aware gate catches that for every dispatched member,
  # but it is armed only when the resolver is executable, and this fixture has
  # none by construction (see the scope limit in this file's header). Without a
  # roster-independent check the fallback posts success and retracts the failure
  # the refusal writer posted, which is the incident the refusal arm prevents.
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  marker=$(write_marker code-audit-frontend)
  write_refusal code-audit-frontend >/dev/null

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: caller holds a live refusal" ]
  assert_no_post || return 1
}

@test "an older clearance lib without the refusal reader declines rather than falling open" {
  # The probe's own arm. A lib carrying clearance_member_cleared without
  # clearance_member_refused makes a refusal call exit 127, which the
  # surrounding chain consumes as "not refused" and reverts the gate to
  # cleared-only. Without this test the probe can be deleted and every suite
  # stays green, which is the same unarmed-guard shape this branch repairs
  # elsewhere. The hook resolves its libs from its own directory, so a mirror
  # with a doctored lib exercises the real script rather than a stand-in.
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"

  mirror="$BATS_TEST_TMPDIR/mirror/.claude/hooks"
  mkdir -p "$mirror/lib" "$BATS_TEST_TMPDIR/mirror/.gaia/scripts"
  cp "$HOOK_ABSOLUTE_PATH" "$mirror/post-audit-status.sh"
  cp "$(dirname "$HOOK_ABSOLUTE_PATH")"/lib/*.sh "$mirror/lib/"
  # The digest library locates the key library relative to its own location.
  cp "$(dirname "$HOOK_ABSOLUTE_PATH")/../../.gaia/scripts/audit-key-lib.sh" "$BATS_TEST_TMPDIR/mirror/.gaia/scripts/audit-key-lib.sh"
  cp "$(dirname "$HOOK_ABSOLUTE_PATH")/../../.gaia/scripts/main-root-lib.sh" "$BATS_TEST_TMPDIR/mirror/.gaia/scripts/main-root-lib.sh"
  copy_notebook_libraries "$(dirname "$HOOK_ABSOLUTE_PATH")/../.." "$BATS_TEST_TMPDIR/mirror"
  # Rename the function out of the lib copy; every other reader stays intact.
  sed -i.bak 's/^clearance_member_refused()/_disabled_clearance_member_refused()/' \
    "$mirror/lib/audit-clearance.sh"
  rm -f "$mirror/lib/audit-clearance.sh.bak"
  grep -qF -- "_disabled_clearance_member_refused()" "$mirror/lib/audit-clearance.sh" || return 1

  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run bash "$mirror/post-audit-status.sh" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: clearance reader unavailable" ]
  assert_no_post || return 1
}

# -----------------------------------------------------------------------------
# Draft flip: the status posts first, the pull request is flipped second
# -----------------------------------------------------------------------------

# The stub's call log in order, each status POST reduced to `post <state>`; the
# flip is `pr ready` (or `pr ready --undo`).
call_order() {
  sed -e 's/^api .*state=\([a-z]*\).*$/post \1/' "$BATS_TEST_TMPDIR/call-order"
}

@test "draft flip: status first then ready or undo, in every success and refusal outcome" {
  next_case "a success posts the status first and then marks the pull request ready"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$(call_order)" = "post success
pr ready" ]

  next_case "a refusal posts failure first and then converts the pull request back to draft"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  refusal=$(write_refusal code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$(call_order)" = "post failure
pr ready --undo" ]

  next_case "a success on a pull request that is not a draft posts the status and makes no flip"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  printf 'false\n' > "$BATS_TEST_TMPDIR/is-draft"
  printf '1' > "$BATS_TEST_TMPDIR/ready-rc"
  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$(call_order)" = "post success" ]

  next_case "a refusal whose undo GitHub rejects as unsupported drafts is not a failure"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  printf '1' > "$BATS_TEST_TMPDIR/ready-rc"
  printf 'GraphQL: Draft pull requests are not supported in this repository. (convertPullRequestToDraft)\n' > "$BATS_TEST_TMPDIR/ready-stderr"
  refusal=$(write_refusal code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -eq 0 ]
  [ "$(call_order)" = "post failure
pr ready --undo" ]
  grep -qF -- 'run it by hand' <<<"$output" && return 1
  true

  next_case "an undo that fails for any other reason still exits non-zero"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  printf '1' > "$BATS_TEST_TMPDIR/ready-rc"
  printf 'HTTP 502: Bad Gateway\n' > "$BATS_TEST_TMPDIR/ready-stderr"
  refusal=$(write_refusal code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -ne 0 ]
  grep -qF -- 'run it by hand: gh pr ready --undo' <<<"$output"

  next_case "a declined post flips nothing"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  empty_commit
  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ ! -s "$BATS_TEST_TMPDIR/call-order" ]

  next_case "no pull request resolved: the status posts and there is no flip to make"
  install_gh_stub ""
  marker=$(write_marker code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$(call_order)" = "post success" ]

  next_case "a failed ready flip after a success exits non-zero naming the manual command, and the status stays posted"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  printf '1' > "$BATS_TEST_TMPDIR/ready-rc"
  marker=$(write_marker code-audit-frontend)
  short=$(git -C "$REPO" rev-parse --short "$pushed_sha")

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -ne 0 ]
  grep -qF -- "status: posted GAIA-Audit success ${short}" <<<"$output" || return 1
  grep -qF -- 'run it by hand: gh pr ready' <<<"$output" || return 1
  grep -qF -- "state=success" "$API_CALLS" || return 1

  next_case "a failed undo flip after a refusal exits non-zero naming the manual undo command"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  printf '1' > "$BATS_TEST_TMPDIR/ready-rc"
  refusal=$(write_refusal code-audit-frontend)

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$refusal"

  [ "$status" -ne 0 ]
  grep -qF -- 'run it by hand: gh pr ready --undo' <<<"$output" || return 1
  grep -qF -- "state=failure" "$API_CALLS" || return 1
}

# -----------------------------------------------------------------------------
# Trusted base: the success arm measures against the base tip GitHub reports
# -----------------------------------------------------------------------------

# A forty-hex id no repository carries.
ABSENT_TIP=0123456789abcdef0123456789abcdef01234567

@test "trusted base: success declines naming its next step for every unverified-base kind" {
  next_case "success with a base tip that is not present locally: declines naming git fetch origin, no POST"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  marker=$(write_marker code-audit-frontend)
  printf '%s' "$ABSENT_TIP" > "$BATS_TEST_TMPDIR/base-tip"

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: trusted base unverified, the base tip is not present locally; next step: git fetch origin" ]
  assert_no_post || return 1

  next_case "success with a cached audit base that differs from the one GitHub reports: declines naming git config --unset, no POST"
  push_head_to_upstream
  pushed_sha=$(git -C "$REPO" rev-parse HEAD)
  install_gh_stub "$pushed_sha"
  marker=$(write_marker code-audit-frontend)
  branch=$(git -C "$REPO" symbolic-ref --short HEAD)
  git -C "$REPO" config "branch.${branch}.gaia-audit-base" release

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: trusted base unverified, the cached audit base differs from the base GitHub reports; next step: git config --unset branch.${branch}.gaia-audit-base" ]
  assert_no_post || return 1

  next_case "success with the base branch read failing on the default branch: declines naming the wrong tree, not gh auth status, no POST"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker code-audit-frontend)
  : > "$BATS_TEST_TMPDIR/base-branch-fails"

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: trusted base unverified, this checkout is on main, which holds no pull request; next step: run this hook from the checkout that holds the pull request branch (git worktree list names it)" ]
  assert_no_post || return 1

  next_case "success with the base branch read failing on a detached HEAD: declines naming the wrong tree, no POST"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker code-audit-frontend)
  : > "$BATS_TEST_TMPDIR/base-branch-fails"
  git -C "$REPO" checkout --quiet --detach HEAD

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: trusted base unverified, this checkout is on a detached HEAD, which holds no pull request; next step: run this hook from the checkout that holds the pull request branch (git worktree list names it)" ]
  assert_no_post || return 1

  next_case "success with the base branch read failing on a feature branch: still declines naming gh auth status, no POST"
  push_head_to_upstream
  git -C "$REPO" checkout --quiet -b feature
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker code-audit-frontend)
  : > "$BATS_TEST_TMPDIR/base-branch-fails"

  cd "$REPO"
  run "$HOOK_ABSOLUTE_PATH" "$marker"

  [ "$status" -eq 0 ]
  [ "$output" = "status: declined: trusted base unverified, audit-base-provenance: gh failed reading the pull request base branch; run gh auth status and retry; next step: gh auth status" ]
  assert_no_post || return 1
}

# -----------------------------------------------------------------------------
# Owed gate steps
# -----------------------------------------------------------------------------

# bats test_tags=protected
@test "success declines and posts nothing while gate steps are owed" {
  use_hook_copy 1
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [ "$status" -eq 0 ]
  [[ "$output" == *"declined: gate steps owed"*"audit-gate-owed.sh run"* ]] || return 1
  assert_no_post
  grep -qF -- "status --root $(git -C "$REPO" rev-parse --show-toplevel)" "$BATS_TEST_TMPDIR/gate-owed-calls"
}

@test "owed gate steps: success declines when the owed-gate script is absent and posts when the gate reports clear" {
  next_case "success declines when the owed-gate script is absent"
  use_hook_copy
  rm "$HOOK_TREE/.gaia/scripts/audit-gate-owed.sh"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [[ "$output" == *"declined: gate steps owed"* ]] || return 1
  assert_no_post

  next_case "success posts when the owed gate reports clear"
  use_hook_copy 0
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  marker=$(write_marker)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [[ "$output" == *"posted GAIA-Audit success"* ]] || return 1
  [ -s "$API_CALLS" ]
}

@test "PR body stamp: success declines on an older-head stamp or no stamp" {
  next_case "success declines on a PR body whose stamp names an older head, naming the write command"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  printf 'Summary.\n<!-- gaia-pr-body-head: %040d -->\n' 0 > "$BATS_TEST_TMPDIR/pr-body"
  marker=$(write_marker)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [ "$status" -eq 0 ]
  grep -qF -- "status: declined: the PR body stamp is not for head" <<<"$output" || return 1
  grep -qF -- "run .gaia/scripts/pr-body-stamp.sh write" <<<"$output" || return 1
  assert_no_post

  next_case "success declines on a PR body with no stamp"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  printf 'Summary.\n' > "$BATS_TEST_TMPDIR/pr-body"
  marker=$(write_marker)
  run bash -c "cd '$REPO' && '$HOOK_ABSOLUTE_PATH' '$marker'"
  [ "$status" -eq 0 ]
  grep -qF -- "status: declined: the PR body carries no head stamp" <<<"$output" || return 1
  assert_no_post
}

# bats test_tags=protected
@test "a forged complete PR review section with no local record never earns a success status" {
  next_case "the body claims no findings at the real head and there is no record"
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  push_head_to_upstream
  marker="$(write_marker)"
  head="$(git -C "$REPO" rev-parse HEAD)"
  printf '<!-- gaia-pr-body-head: %s -->\n<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `%.9s`.\n\nNo findings.\n<!-- gaia:pr-review:end -->\n' "$head" "$head" > "$BATS_TEST_TMPDIR/pr-body"
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: declined: PR review: no review record for PR #7; GAIA-Audit not posted." <<<"$output" || { echo "$output"; return 1; }
  assert_no_post
}

@test "success is declined while the PR review record is incomplete" {
  next_case "success declines on a PR body with a stamp and no PR review section, naming the PR"
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  push_head_to_upstream
  marker="$(write_marker)"
  printf 'Summary.\n<!-- gaia-pr-body-head: %s -->\n' "$(git -C "$REPO" rev-parse HEAD)" > "$BATS_TEST_TMPDIR/pr-body"
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: declined: PR review: no review record for PR #7; GAIA-Audit not posted." <<<"$output" || return 1
  assert_no_post

  next_case "success declines on a section that leaves a finding undecided"
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  push_head_to_upstream
  marker="$(write_marker)"
  head="$(git -C "$REPO" rev-parse HEAD)"
  printf '<!-- gaia-pr-body-head: %s -->\n<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `%.9s`.\n\n| Severity | Where | Finding | Outcome |\n| --- | --- | --- | --- |\n| Major | `README.md:1` | a problem | undecided |\n<!-- gaia:pr-review:end -->\n' "$head" "$head" > "$BATS_TEST_TMPDIR/pr-body"
  # shellcheck source=/dev/null
  . "$PLANT_REVIEW_HELPER"
  plant_review_record feat/review-fixture 7 "$head" "$REPO" '[{"id":"pr-1","file":"README.md","line":1,"severity":"Major","security":false,"summary":"a problem","failure_scenario":"it breaks","verified":true,"disposition":null,"fix_state":null,"fix_commits":[]}]'
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: declined: PR review: 1 finding has no disposition on PR #7; GAIA-Audit not posted." <<<"$output" || return 1
  assert_no_post

  next_case "a release pull request over a bookkeeping change posts success with no review section"
  . "$BATS_TEST_DIRNAME/../helpers/release-bookkeeping-fixture.sh"
  release_bookkeeping_seed_base "$REPO"
  BASE_TIP="$(git -C "$REPO" rev-parse HEAD)"
  release_bookkeeping_install_predicate "$REPO"
  release_bookkeeping_apply "$REPO"
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  printf 'chore(release): v1.1.0' > "$BATS_TEST_TMPDIR/pr-title"
  printf 'Summary.\n<!-- gaia-pr-body-head: %s -->\n' "$(git -C "$REPO" rev-parse HEAD)" > "$BATS_TEST_TMPDIR/pr-body"
  marker="$(write_marker)"
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: posted GAIA-Audit success" <<<"$output" || { echo "$output"; return 1; }

  next_case "the same title over a change that is not only bookkeeping still declines for the missing review"
  . "$BATS_TEST_DIRNAME/../helpers/release-bookkeeping-fixture.sh"
  release_bookkeeping_seed_base "$REPO"
  BASE_TIP="$(git -C "$REPO" rev-parse HEAD)"
  release_bookkeeping_install_predicate "$REPO"
  release_bookkeeping_apply "$REPO" extra
  push_head_to_upstream
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  printf 'chore(release): v1.1.0' > "$BATS_TEST_TMPDIR/pr-title"
  printf 'Summary.\n<!-- gaia-pr-body-head: %s -->\n' "$(git -C "$REPO" rev-parse HEAD)" > "$BATS_TEST_TMPDIR/pr-body"
  marker="$(write_marker)"
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: declined: PR review: no review record for PR #7; GAIA-Audit not posted." <<<"$output" || { echo "$output"; return 1; }
  assert_no_post

  next_case "a refusal posts failure whatever the review record says"
  install_gh_stub "$(git -C "$REPO" rev-parse HEAD)"
  push_head_to_upstream
  marker="$(write_refusal)"
  printf 'Summary.\n' > "$BATS_TEST_TMPDIR/pr-body"
  cd "$REPO"
  run bash "$HOOK_ABSOLUTE_PATH" "$marker"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- "status: posted GAIA-Audit failure" <<<"$output" || return 1
}
