#!/usr/bin/env bats
#
# The Code Audit Team members resolve DIFFERENT per-member review bases
# but must share ONE artifact KEY, and the artifacts keyed off it must be
# readable by the consumers that read them.
#
# `gaia_audit_key` (.gaia/scripts/audit-key-lib.sh) is
# `<key_base>.<branch-slug>`, and co-dispatched members share a branch, so
# the keys agree exactly when KEY_BASE agrees. Two members resolving KEY_BASE
# two different ways therefore write and read two different SHARED RE-RUN
# LEDGERS (`<key>.rerun.json`, audit-write-clearance.sh): one member's
# recorded re-run is invisible to the other, with no error anywhere.
#
# The consolidated findings block is no longer one of the consumers that key
# agreement protects. `post-findings-block.sh` selects on the branch half
# alone, across every base, because the base half legitimately advances one
# commit per cleared round (gaia-react/gaia#1573); probe 2 below now asserts
# that widened read rather than the narrow one. The ledger is what still binds
# co-dispatched members to one KEY_BASE, and it binds them within a round,
# which is exactly the scope this suite drives.
#
# This suite drives the REAL scope resolution out of the REAL agent
# definitions -- it never restates it. Each definition invokes
# .gaia/scripts/audit-resolve-scope.sh by one fenced command line; the suite
# extracts that line, substitutes the fixture's path for `<root>` exactly as a
# member types the working root in, runs it against a scratch repo carrying a
# clean round, and reads the KEY=value lines it prints. A member whose
# command drifts (wrong member name, missing or extra flag, a private
# derivation beside it) reds here. The default member's eligibility set comes
# out of that same command, under its `--eligibility` flag, so it is driven the
# same way.
#
# Probes:
#   1. KEY_BASE + key agreement across every member, matching what the
#      merge-time producer resolves; non-vacuous on a fixture whose key has
#      genuinely narrowed
#   1b. the reviewed range is HEAD's content, not the working tree's, and the
#       fork point rather than an advanced ref tip
#   1c. two co-dispatched members resolving DIFFERENT review bases from one
#       shared key -- the case a single base cannot serve
#   2. post-findings-block.sh reads a specialist's sidecar, and reads an
#      earlier round's alongside it
#   3. the self-skip deadlock: a merely-shared machinery increment carrying
#      nothing in a member's remit, and the two-tier split it demonstrates
#   3b. the degraded arm: an unloadable classifier lib resets every member to
#       full scope
#   3c. the non-agent callers still invoke the resolver argument-lessly
#   4. the eligibility-widening set: presence and fork-point resolution,
#      unfiltered distinctness from the review-scope set, the review-scope
#      command staying untouched, no empty-base guard, and write-side/verify-side
#      agreement across three repository shapes
#
# Run under bash 5 (bash 3.2's `[[ ]]` skip-under-set-e gap is real; see
# .claude/rules/bats-assertions.md): `source .gaia/scripts/bats5.sh && bats5
# .gaia/scripts/tests/audit-base-agreement.bats`.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

# require_jq
#
# jq is a precondition on CI, not a maybe: audit-ci-tests.yml runs this suite
# on ubuntu-latest, where jq is preinstalled, so an absent jq there means the
# runner image or the job moved under this file. A bats `skip` reports
# `ok ... # skip` and greens the required check, which would retire every
# probe -- the entire base-agreement guarantee -- with nothing anywhere
# saying it did not run. The CI branch therefore FAILS instead of skipping.
# Off CI the skip stands: a workstation without jq is not the environment
# this suite makes a claim about. Same fail-closed shape as
# workflow-filter-coverage.bats' own precondition gates.
# Section 0 below proves the CI branch fires.
require_jq() {
  command -v jq >/dev/null 2>&1 && return 0
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    # No `::error::` prefix: bats prefixes a test's stderr with `# `, and
    # Actions parses a workflow command only at column 0, so the annotation
    # that spelling promises would never render. The `return 1` is what gates.
    echo "jq not present on a CI runner; every probe here would report green. Check the runner image and the job's install step." >&2
    return 1
  fi
  skip "jq required"
}

setup() {
  THIS_DIRECTORY="$(cd "$(dirname "$BATS_TEST_FILENAME")" && pwd)"
  REPO_ROOT="$(git -C "$THIS_DIRECTORY" rev-parse --show-toplevel)"
  . "$REPO_ROOT/.gaia/tests/helpers/catchup-fixture.sh"
  AGENTS_DIRECTORY="$REPO_ROOT/.claude/agents"
  require_jq
  derive_member_sets || return 1
}

# derive_member_sets
#
# MEMBERS is every roster entry; SPECIALISTS is every member whose definition
# carries the self-skip arm. A short read is checked against a count taken from
# the definitions' own resolver lines, so a derivation that drops a member
# fails here rather than narrowing every probe that names "each specialist".
derive_member_sets() {
  local roster="$REPO_ROOT/.gaia/audit-ci.yml" member roster_count definition_file
  local expected_specialist_count skip_full_base_count=0 specialist
  MEMBERS=()
  SPECIALISTS=()
  while IFS= read -r member; do
    MEMBERS+=("$member")
  done < <(sed -n 's/^  - name: *//p' "$roster")
  roster_count="$(grep -cE '^[[:space:]]*-[[:space:]]+name:' "$roster")"
  [ "${#MEMBERS[@]}" -gt 0 ] && [ "${#MEMBERS[@]}" -eq "$roster_count" ] || {
    printf 'derived %s members, the roster lists %s\n' "${#MEMBERS[@]}" "$roster_count" >&2
    return 1
  }
  for member in "${MEMBERS[@]}"; do
    definition_file="$AGENTS_DIRECTORY/${member}.md"
    [ -f "$definition_file" ] || {
      printf 'roster member %s has no definition at %s\n' "$member" "$definition_file" >&2
      return 1
    }
    if grep -qE '^<root>/\.gaia/scripts/audit-resolve-scope\.sh .*--skip-full-base' "$definition_file"; then
      skip_full_base_count=$((skip_full_base_count + 1))
    elif grep -qF 'self-skip on `FULL_CHANGED` filtered to your remit' "$definition_file"; then
      SPECIALISTS+=("$member")
    fi
  done
  expected_specialist_count=$((${#MEMBERS[@]} - skip_full_base_count))
  [ "${#SPECIALISTS[@]}" -gt 0 ] && [ "${#SPECIALISTS[@]}" -eq "$expected_specialist_count" ] || {
    printf 'derived %s specialists, expected %s (members minus the %s that pass --skip-full-base)\n' \
      "${#SPECIALISTS[@]}" "$expected_specialist_count" "$skip_full_base_count" >&2
    return 1
  }
  for specialist in "${SPECIALISTS[@]}"; do
    grep -qxF "$specialist" < <(printf '%s\n' "${MEMBERS[@]}") || {
      printf 'specialist %s is not a roster member\n' "$specialist" >&2
      return 1
    }
  done
}

# --- section 0: the gate itself ----------------------------------------------
#
# setup() stands every test in this file down when jq is absent, so it is the
# single place a weakening would silently retire the whole suite. This test is
# what makes that weakening red: revert require_jq to a bare `skip` and the CI
# arm below stops failing. It cannot escape the gate it guards (setup() runs
# first here as everywhere), so what it catches is the weakening, not the
# condition.

@test "the jq gate fails on a CI runner and still skips off CI" {
  local shim="$BATS_TEST_TMPDIR/no-jq" exit_status
  mkdir -p "$shim"

  # An empty directory is a sufficient PATH: the gate runs no command other
  # than `command -v jq`. Calling the gate in a subshell is what keeps its
  # `skip` arm from marking THIS test skipped -- bats' `skip` exits 0, so the
  # subshell's status is exactly the discriminator wanted here: non-zero is
  # the CI failure, 0 is the off-CI skip.
  exit_status=0
  ( PATH="$shim" GITHUB_ACTIONS=true; require_jq ) >/dev/null 2>&1 || exit_status=$?
  [ "$exit_status" -ne 0 ] || {
    echo "the gate skipped on a CI runner with no jq; every probe would report green" >&2
    return 1
  }

  exit_status=0
  ( PATH="$shim"; unset GITHUB_ACTIONS; require_jq ) >/dev/null 2>&1 || exit_status=$?
  [ "$exit_status" -eq 0 ] || {
    echo "the gate failed off CI, where an absent jq must still skip" >&2
    return 1
  }
}

# --- unresolvable FULL_BASE --------------------------------------------------
#
# A repo whose branch is not `main` and which has no `origin` remote. The
# default-branch probe finds no `refs/remotes/origin/HEAD`, falls back to the
# literal `main`, and neither `origin/main` nor `main` exists, so both
# merge-base arms fail and FULL_BASE comes back empty. This is a reachable
# adopter shape, not a contrivance: `git init` + `git remote add` creates no
# `origin/HEAD` symref.
make_no_base_repo() {
  local directory="$BATS_TEST_TMPDIR/no-base"
  mkdir -p "$directory/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/scripts/audit-resolve-scope.sh" "$directory/.gaia/scripts/"
  chmod +x "$directory/.gaia/scripts/audit-resolve-scope.sh"
  git -C "$directory" init -q --initial-branch=master
  git -C "$directory" config user.email t@example.com
  git -C "$directory" config user.name T
  git -C "$directory" config commit.gpgsign false
  printf 'x\n' > "$directory/.gaia/scripts/thing.sh"
  git -C "$directory" add -A
  git -C "$directory" commit -q -m init
  printf '%s' "$directory"
}

@test "every specialist's FULL_BASE guard stops with do NOT self-skip when the base cannot resolve and stays silent when it does" {
  local repo member exit_status resolver_output
  repo="$(make_no_base_repo)"
  for member in "${SPECIALISTS[@]}"; do
    exit_status=0
    resolver_output="$(evaluate_scope "$member" "$repo" 2>&1)" || exit_status=$?
    # Non-zero is the whole point: an empty FULL_BASE makes the FULL_CHANGED
    # list empty at status 0, which the self-skip arm would read as "nothing in
    # my remit" and answer with no marker at all.
    [ "$exit_status" -ne 0 ] || {
      echo "$member continued with an unresolvable FULL_BASE; its self-skip would write no marker" >&2
      return 1
    }
    grep -qF "do NOT self-skip" <<<"$resolver_output" || {
      echo "$member exited non-zero but never said why" >&2
      return 1
    }
  done
  local repo member resolver_output
  repo="$(make_repo full-base-control)"
  for member in "${SPECIALISTS[@]}"; do
    resolver_output="$(evaluate_scope "$member" "$repo" 2>&1)" || return 1
    grep -qF "do NOT self-skip" <<<"$resolver_output" && {
      echo "$member's guard fired on a repo whose base resolves fine" >&2
      return 1
    }
  done
  return 0
}

# --- fence extraction --------------------------------------------------------
#
# extract_resolver_line <agent-file>
#
# Prints the one fenced command line in <agent-file> that invokes the scope
# resolver, `<root>/.gaia/scripts/audit-resolve-scope.sh ...`, exactly as the
# definition spells it. Exits 1 when the file carries zero or more than one
# such line, so a definition that stops resolving its scope, or grows a second
# private resolution beside the first, reds here rather than silently
# contributing an empty or ambiguous command.
extract_resolver_line() {
  awk '
    /^```bash$/ { infence = 1; next }
    /^```$/     { infence = 0; next }
    infence && /^<root>\/\.gaia\/scripts\/audit-resolve-scope\.sh / { line = $0; found++ }
    END         { if (found != 1) exit 1; print line }
  ' "$1"
}

# --- scratch repo ------------------------------------------------------------
# build_repo <directory> [yes|no]: a repo carrying the machinery the snippets
# reach for, at its real repo-relative path. Arg 2 decides whether
# .claude/hooks/lib/audit-machinery.sh is present: omitting it is what puts
# resolve-audit-base.sh's classifier-load check into its `degraded` arm.
# Every other predicate library the resolver and its per-member arm reach for
# is copied UNCONDITIONALLY: without audit-rules-changed.sh every fixture
# would take the degraded arm regardless of this switch, and without
# audit-clearance.sh the per-member arm has no store to read, so the
# two-bases probe below would fail for a reason it never names.
# audit-write-clearance.sh and audit-member-digest.sh are copied too, so that
# probe writes a real clearance with the real writer and digest engine.
build_repo() {
  local directory="$1" include_machinery_library="${2:-yes}"
  mkdir -p "$directory/.gaia/scripts" "$directory/.gaia/local/audit" \
    "$directory/.github/audit" "$directory/.claude/hooks/lib" "$directory/bin"
  cp "$REPO_ROOT"/.github/audit/resolve-audit-base*.sh "$directory/.github/audit/"
  chmod +x "$directory/.github/audit/resolve-audit-base.sh"
  cp "$REPO_ROOT/.gaia/scripts/audit-key-lib.sh" "$directory/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/scripts/post-findings-block.sh" "$directory/.gaia/scripts/"
  chmod +x "$directory/.gaia/scripts/post-findings-block.sh"
  cp "$REPO_ROOT/.gaia/scripts/audit-write-clearance.sh" "$directory/.gaia/scripts/"
  cp "$REPO_ROOT/.gaia/scripts/audit-write-clearance-"*.sh "$directory/.gaia/scripts/"
  chmod +x "$directory/.gaia/scripts/audit-write-clearance.sh"
  cp "$REPO_ROOT/.gaia/scripts/audit-member-digest.sh" "$directory/.gaia/scripts/"
  chmod +x "$directory/.gaia/scripts/audit-member-digest.sh"
  # The resolver refuses a --root that is not the tree it sits in, so every
  # fixture carries its own copy, plus the capture script it calls.
  cp "$REPO_ROOT/.gaia/scripts/audit-resolve-scope.sh" \
    "$REPO_ROOT/.gaia/scripts/audit-scope-digest.sh" \
    "$directory/.gaia/scripts/"
  chmod +x "$directory/.gaia/scripts/audit-resolve-scope.sh" "$directory/.gaia/scripts/audit-scope-digest.sh"
  cp "$REPO_ROOT/.gaia/audit-ci.yml" "$directory/.gaia/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-scope.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-branch-patch.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-rules-changed.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-clearance.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-digest.sh" "$directory/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/gaia-version.sh" "$directory/.claude/hooks/lib/"
  if [ "$include_machinery_library" = "yes" ]; then
    cp "$REPO_ROOT/.claude/hooks/lib/audit-machinery.sh" "$directory/.claude/hooks/lib/"
  fi
  printf '2.0.0\n' > "$directory/.gaia/VERSION"
  git -C "$directory" init -q --initial-branch=main
  git -C "$directory" config user.email t@example.com
  git -C "$directory" config user.name T
  git -C "$directory" config commit.gpgsign false
  git -C "$directory" add -A
  git -C "$directory" commit -q -m "init"
  # The branch-own patch is measured against refs/remotes/origin/main.
  catchup_add_origin "$directory" >/dev/null
}

setup_file() {
  REPO_ROOT="$(git -C "$(cd "$(dirname "$BATS_TEST_FILENAME")" && pwd)" rev-parse --show-toplevel)"
  . "$REPO_ROOT/.gaia/tests/helpers/catchup-fixture.sh"
  build_repo "$BATS_FILE_TMPDIR/template-yes" yes && build_repo "$BATS_FILE_TMPDIR/template-no" no
}

# make_repo <name> [yes|no]: a copy of the fixture built in setup_file.
make_repo() {
  local directory="$BATS_TEST_TMPDIR/$1" template="$BATS_FILE_TMPDIR/template-${2:-yes}"
  cp -R "$template" "$directory"
  cp -R "$template.catchup-origin.git" "$directory.catchup-origin.git"
  git -C "$directory" remote set-url origin "$directory.catchup-origin.git"
  printf '%s' "$directory"
}

# start_branch <repo> <name>: check out a new branch and cache main as its
# audit base, so no probe reaches a real `gh` for the base lookup.
start_branch() {
  git -C "$1" checkout -q -b "$2"
  git -C "$1" config "branch.$2.gaia-audit-base" main
}

# commit_file <repo> <path> <message>: writes a line into <path> and commits.
commit_file() {
  local repo="$1" path="$2" message="$3"
  mkdir -p "$(dirname "$repo/$path")"
  printf 'touched by %s\n' "$message" >> "$repo/$path"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "$message"
}

# stamp_clean_round <repo>: the content-preserving empty commit a clean audit
# round lands, plus the GAIA-Audit success status resolve-audit-base.sh anchors
# on, served by a `gh` mock on PATH. The digest and tree fields only have to
# satisfy the three-field description shape; the resolver compares the version
# alone. A printf-built digest rather than a hashed one keeps this off
# `shasum`, whose flags differ between BSD and GNU
# (.claude/rules/bats-assertions.md). Call it directly, never inside a command
# substitution: the mock's PATH and token exports must reach the test shell.
# Content-preserving matters beyond the status itself: a per-member anchor
# matches on the TREE a clearance recorded, and the empty commit must not move
# it out from under a clearance written just before it lands.
stamp_clean_round() {
  local repo="$1" digest tree status_directory
  digest="$(printf '%064d' 0)"
  tree="$(git -C "$repo" rev-parse 'HEAD^{tree}')"
  # The team-signal arm anchors only when some member holds an earned
  # review:full marker at the signal tree; a member no test here resolves as
  # supplies it, so no resolving member's own clearance arm is affected.
  mkdir -p "$repo/.gaia/local/audit"
  printf '{"version":"2.0.0","schema":4,"member":"code-audit-maintainer-node","provenance":"earned","review":"full","digest":"%s","tree":"%s","sha":"x"}\n' \
    "$tree" "$tree" > "$repo/.gaia/local/audit/${tree}.code-audit-maintainer-node.ok"
  git -C "$repo" commit -q --allow-empty -m "audit: clean round"

  status_directory="$BATS_TEST_TMPDIR/status-mock"
  mkdir -p "$status_directory"
  printf '%s=2.0.0 %s %s\n' "$(git -C "$repo" rev-parse HEAD)" "$digest" "$tree" \
    >> "$status_directory/map"
  if [ ! -x "$status_directory/gh" ]; then
    cat > "$status_directory/gh" <<'MOCK'
#!/usr/bin/env bash
# Answers `gh api repos/<repo>/commits/<sha>/statuses --jq ...` with the
# description mapped to the sha named in argv, or null when none is mapped.
map_file="$(dirname "$0")/map"
while IFS= read -r line; do
  case "$*" in
    *"${line%%=*}"*) printf '%s\n' "${line#*=}"; exit 0 ;;
  esac
done < "$map_file"
printf 'null\n'
MOCK
    chmod +x "$status_directory/gh"
    export PATH="$status_directory:$PATH"
    export GH_TOKEN="fake-token"
    export GITHUB_REPOSITORY="gaia-react/gaia"
  fi
}

# --- snippet execution -------------------------------------------------------
#
# evaluate_scope <member> <repo>: runs that member's real resolver command against
# <repo> and prints its stdout, returning its status. `<root>` is replaced by
# the fixture path and `<expected-tree>` by its HEAD tree textually, the
# substitutions a member makes when it types in the working root and its
# dispatch's `Expected HEAD tree`; the result runs through `bash -c` so the definition's own
# quoting (the frontend's `'*.ts'` pathspecs) is parsed as a shell parses it.
# stderr is left alone so a caller can read the resolver's diagnostics.
#
# A test that sets SCOPE_MEMO runs each (member, repository, HEAD) resolver once
# and replays its stdout and status after that. The HEAD sha is in the memo key
# so a test that commits between calls re-resolves; the working tree and the
# clearance store are not, so a test that edits either mid-test must not opt in.
evaluate_scope() {
  local member="$1" repo="$2" line memo_path="" resolver_status=0
  if [ -n "${SCOPE_MEMO:-}" ]; then
    memo_path="$BATS_TEST_TMPDIR/scope-memo/${member}.${repo//\//_}.$(git -C "$repo" rev-parse HEAD)"
    if [ -f "$memo_path.status" ]; then
      cat "$memo_path.out"
      return "$(cat "$memo_path.status")"
    fi
  fi
  line="$(extract_resolver_line "$AGENTS_DIRECTORY/${member}.md")" || {
    printf '%s: expected exactly one resolver command line in its definition\n' "$member" >&2
    return 1
  }
  line="${line//<expected-tree>/$(git -C "$repo" rev-parse 'HEAD^{tree}')}"
  if [ -z "$memo_path" ]; then
    bash -c "${line//<root>/$repo}"
    return
  fi
  mkdir -p "$BATS_TEST_TMPDIR/scope-memo"
  bash -c "${line//<root>/$repo}" >"$memo_path.out" || resolver_status=$?
  printf '%s\n' "$resolver_status" >"$memo_path.status"
  cat "$memo_path.out"
  return "$resolver_status"
}

# scope_values <member> <repo> <KEY>: every value the member's resolver printed
# for <KEY>, one per line. A scalar prints one line; FULL_CHANGED and CHANGED
# print one line per path. A resolver that failed yields nothing, which every
# caller asserts against rather than trusting. Its stderr is left attached, so
# the extractor's "expected exactly one" diagnostic reaches a failing test.
scope_values() {
  local resolver_output
  resolver_output="$(evaluate_scope "$1" "$2")" || true
  printf '%s\n' "$resolver_output" | sed -n "s/^$3=//p"
}

# evaluate_eligibility <member> <repo> <KEY>: runs the member's real resolver command
# against <repo> and prints every value it printed for <KEY> (`ELIG_BASE`, or
# one `ELIG_CHANGED` line per path). Returns 1 when the resolver fails or
# prints no `ELIG_BASE=` line at all, which is what a definition that drops
# `--eligibility` from its command produces: an absent set must red here
# rather than read as a resolved empty one.
evaluate_eligibility() {
  local member="$1" repo="$2" key="$3" resolver_output
  resolver_output="$(evaluate_scope "$member" "$repo")" || return 1
  grep -q '^ELIG_BASE=' <<<"$resolver_output" || {
    printf '%s: its resolver command printed no ELIG_BASE line; is --eligibility missing?\n' "$member" >&2
    return 1
  }
  printf '%s\n' "$resolver_output" | sed -n "s/^${key}=//p"
}

# base_sha_for <member> <repo>: the per-member review base, BASE_SHA.
base_sha_for() {
  scope_values "$1" "$2" BASE_SHA
}

# member_digest <member> <repo>: the member's content digest at repo's HEAD,
# for the writer's --scope-digest.
member_digest() {
  local member="$1" repo="$2" library_file="$REPO_ROOT/.claude/hooks/lib/audit-digest.sh"
  bash -c '. "$1"; audit_branch_digests_local "$2" | while IFS=$(printf "\t") read -r name digest; do if [ "$name" = "$3" ]; then printf "%s\n" "$digest"; fi; done' _ "$library_file" "$repo" "$member"
}

# key_base_for <member> <repo>: the shared, pull-request-wide artifact key
# base, KEY_BASE. Members may legitimately disagree on BASE_SHA; they must
# never disagree on this.
key_base_for() {
  scope_values "$1" "$2" KEY_BASE
}

# audit_key_for <member> <repo>: gaia_audit_key over KEY_BASE, never BASE_SHA
# -- the artifact key is keyed to the SHARED base, not the per-member one.
audit_key_for() {
  local repo="$2" base
  base="$(key_base_for "$1" "$repo")" || return 1
  ( . "$repo/.gaia/scripts/audit-key-lib.sh" && gaia_audit_key "$base" "$repo" )
}

# owners_of <repo> <newline-separated-paths>: the REAL roster classifier's
# answer for a path list. Never a reimplementation of the remit globs -- the
# question "does this member self-skip on this list" is exactly the question
# audit_owners_for_paths answers, and restating the globs here would test
# this suite's own copy of them.
owners_of() {
  local repo="$1" paths="$2"
  ( . "$repo/.claude/hooks/lib/audit-scope.sh" \
      && audit_scope_init "$repo" \
      && printf '%s\n' "$paths" | audit_owners_for_paths \
      | awk -F'\t' '$2 != "-" { print $2 }' | LC_ALL=C sort -u )
}

# ---------- probe 1: KEY_BASE + key agreement, and it matches merge-time ----

@test "every member resolves the same KEY_BASE and the same audit key, matching the merge-time producer" {
  local repo
  SCOPE_MEMO=1
  repo="$(make_repo agreement)"
  start_branch "$repo" feat
  commit_file "$repo" "app/a.txt" "commit A"
  commit_file "$repo" "app/b.txt" "commit B"
  stamp_clean_round "$repo"
  # The post-clean-pass push: touches no machinery, so the argument-less
  # form's flat machinery reset does not fire and KEY_BASE is genuinely
  # narrower than the whole PR.
  commit_file "$repo" "app/c.txt" "advisory prose fix after clean pass"

  local full_base
  full_base="$(git -C "$repo" merge-base HEAD main)"

  local expected_key_base expected_key member key_base key
  expected_key_base="$(key_base_for code-audit-frontend "$repo")"
  expected_key="$(audit_key_for code-audit-frontend "$repo")"

  # Not vacuous: a legitimate reset resolves KEY_BASE exactly to the whole-PR
  # fork point (contract C: rules-reset-global, rules-reset-member, and
  # machinery-reset all yield it), so this clause belongs on a fixture built
  # to exercise the narrowed path, never as a general assertion. If KEY_BASE
  # had not actually advanced, every member would agree on the fork point and
  # this test would pass while proving nothing.
  [ -n "$expected_key_base" ]
  [ "$expected_key_base" != "$full_base" ]
  [ -n "$expected_key" ]

  # Key agreement: every member resolves the same KEY_BASE and the same
  # gaia_audit_key. The invariant that survives per-member review bases.
  for member in "${MEMBERS[@]}"; do
    key_base="$(key_base_for "$member" "$repo")"
    key="$(audit_key_for "$member" "$repo")"
    if [ "$key_base" != "$expected_key_base" ]; then
      printf 'member %s resolved KEY_BASE %s, expected %s\n' "$member" "$key_base" "$expected_key_base"
      return 1
    fi
    if [ "$key" != "$expected_key" ]; then
      printf 'member %s resolved key %s, expected %s\n' "$member" "$key" "$expected_key"
      return 1
    fi
    # The key a member reads its re-run ledger by is the one its resolver
    # prints, carried as a literal, so the printed value must be this same key.
    if [ "$(scope_values "$member" "$repo" AUDIT_KEY)" != "$expected_key" ]; then
      printf 'member %s resolver printed AUDIT_KEY %s, expected %s\n' "$member" "$(scope_values "$member" "$repo" AUDIT_KEY)" "$expected_key"
      return 1
    fi
  done

  # Shared-form agreement: the key every member resolves equals what the
  # ARGUMENT-LESS resolver yields against HEAD, which is the form every
  # non-agent caller of the shared base uses. Line 3 of the --member form is
  # this exact code path's output, so equality here is what proves it, rather
  # than trusting that the two cannot drift because they are described as one.
  local reader_reference reader_base
  reader_reference="$(cd "$repo" && ./.github/audit/resolve-audit-base.sh)"
  reader_base="$(git -C "$repo" merge-base "$reader_reference" HEAD)"
  [ "$reader_base" = "$expected_key_base" ] || {
    printf 'the argument-less form resolved %s, members resolved KEY_BASE %s\n' "$reader_base" "$expected_key_base" >&2
    return 1
  }
}

# ---------- probe 1c: two members, two bases, one key -----------------------
#
# The probe the whole SPEC exists for. A member holding its own earned
# clearance narrows its review base past the whole-team floor while a sibling
# with no such clearance stays on the floor -- and both still key their
# artifacts identically, because KEY_BASE never reads the per-member arm.

@test "two co-dispatched members resolve DIFFERENT review bases from one shared key" {
  local repo shell_member workflows_member team_signal_sha member_clearance_sha
  SCOPE_MEMO=1

  repo="$(make_repo two-bases)"
  start_branch "$repo" feat
  commit_file "$repo" "app/a.txt" "commit A"
  stamp_clean_round "$repo"
  team_signal_sha="$(git -C "$repo" rev-parse HEAD)"

  shell_member="code-audit-maintainer-shell"
  workflows_member="code-audit-github-workflows"

  # M's own review, ahead of the whole-team floor: an earned clearance
  # written by the REAL writer against the REAL digest engine, never a
  # hand-built body.
  commit_file "$repo" ".gaia/scripts/fixture-two-bases.sh" "M's own review"
  member_clearance_sha="$(git -C "$repo" rev-parse HEAD)"
  run "$repo/.gaia/scripts/audit-write-clearance.sh" --root "$repo" --member "$shell_member" --provenance earned \
    --scope-digest "$(member_digest "$shell_member" "$repo")"
  [ "$status" -eq 0 ]

  # HEAD moves past C2 with no further whole-team signal and nothing in
  # either member's remit or reset tier.
  commit_file "$repo" "app/c-two-bases.txt" "advances HEAD past M's clearance"

  local full_base
  full_base="$(git -C "$repo" merge-base HEAD main)"

  local shell_member_base workflows_member_base
  shell_member_base="$(base_sha_for "$shell_member" "$repo")"
  workflows_member_base="$(base_sha_for "$workflows_member" "$repo")"
  [ "$shell_member_base" = "$member_clearance_sha" ] || {
    printf 'M resolved base %s, expected its own clearance at %s\n' "$shell_member_base" "$member_clearance_sha" >&2
    return 1
  }
  [ "$workflows_member_base" = "$team_signal_sha" ] || {
    printf 'N resolved base %s, expected the whole-team floor at %s\n' "$workflows_member_base" "$team_signal_sha" >&2
    return 1
  }
  [ "$shell_member_base" != "$workflows_member_base" ] || {
    printf 'both members resolved the same base %s; the fixture proves nothing\n' "$shell_member_base" >&2
    return 1
  }

  local shell_member_key workflows_member_key
  shell_member_key="$(audit_key_for "$shell_member" "$repo")"
  workflows_member_key="$(audit_key_for "$workflows_member" "$repo")"
  [ -n "$shell_member_key" ]
  [ "$shell_member_key" = "$workflows_member_key" ] || {
    printf 'members resolved disagreeing keys: %s vs %s\n' "$shell_member_key" "$workflows_member_key" >&2
    return 1
  }

  # UAT-013: demonstrated by the member's OWN derivation, not by the
  # resolver's output alone. M's narrower base makes its own CHANGED set
  # strictly smaller than N's, and both smaller than the whole-PR diff.
  local shell_member_changed workflows_member_changed shell_member_file_count workflows_member_file_count full_file_count
  shell_member_changed="$(scope_values "$shell_member" "$repo" CHANGED)"
  workflows_member_changed="$(scope_values "$workflows_member" "$repo" CHANGED)"
  shell_member_file_count="$(grep -c . <<<"$shell_member_changed" || true)"
  workflows_member_file_count="$(grep -c . <<<"$workflows_member_changed" || true)"
  # Counting consumer: -z plus counting the NUL separators themselves, never the
  # `tr '\0' '\n' | wc -l` round trip, which would make a path holding a literal
  # newline count twice (.gaia/scripts/lint-git-path-quoting.sh header).
  full_file_count="$(set -o pipefail; git -C "$repo" diff -z --name-only "${full_base}...HEAD" | tr -cd '\0' | wc -c | tr -d ' ')"

  [ "$shell_member_file_count" -lt "$workflows_member_file_count" ] || {
    printf 'M (member-clearance) reviewed %s files, N (team-signal) reviewed %s; expected M strictly narrower\n' \
      "$shell_member_file_count" "$workflows_member_file_count" >&2
    return 1
  }
  [ "$workflows_member_file_count" -lt "$full_file_count" ] || {
    printf 'N reviewed %s files, the whole-PR diff is %s; expected N strictly narrower\n' \
      "$workflows_member_file_count" "$full_file_count" >&2
    return 1
  }
}

# ---------- probe 1b: the review scope is HEAD, not the working tree ---------
#
# A member's clearance digest is computed over `git ls-tree HEAD`
# (.claude/hooks/lib/audit-digest.sh), so its review scope has to be HEAD's
# content or the marker attests to bytes the member never read. Two spellings
# diverge on exactly one input, a dirty tree:
#
#   git diff <base> -- <paths>          base vs the WORKING TREE (two-dot)
#   git diff <base>...HEAD -- <paths>   the fork point vs the HEAD COMMIT
#
# Both directions are wrong under two-dot, and each is probed below. A change
# committed and then reverted in the working tree VANISHES from the list while
# the marker still covers the committed version; an uncommitted edit ENTERS the
# list while no marker covers it and the dispatch resolver never saw it.
#
# The frontend is the member probed because it is the one whose scope is a
# TS/TSX pathspec; the specialists' identical form is already covered by
# probe 1's shared BASE_SHA and by their own resolver commands here.

@test "the frontend's review scope is HEAD's commits since the fork point: a committed-then-reverted file stays, an uncommitted edit and a default-branch-only file stay out" {
  local repo changed
  repo="$(make_repo worktree-scope)"
  start_branch "$repo" feat

  # Both probe files must be TRACKED at the base. `git diff` compares tracked
  # content only, so an untracked path appears under neither spelling and an
  # assertion written against one could never fire: the dirty-file direction
  # has to be a modification to a tracked file, not a new file.
  mkdir -p "$repo/app"
  printf 'export const before = 1\n' > "$repo/app/reverted.ts"
  printf 'export const clean = 1\n' > "$repo/app/dirty.ts"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "baseline for both probe files"
  stamp_clean_round "$repo"

  # Committed, then reverted in the working tree. Two-dot drops it; three-dot
  # keeps it, which is the arm that matches the digest.
  printf 'export const after = 2\n' > "$repo/app/reverted.ts"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "commit a change to reverted.ts"
  printf 'export const before = 1\n' > "$repo/app/reverted.ts"

  # Modified in the working tree and never committed. Three-dot excludes it;
  # two-dot pulls it in, where no marker can cover it.
  printf 'export const scratch = 3\n' > "$repo/app/dirty.ts"

  changed="$(scope_values code-audit-frontend "$repo" CHANGED)"

  grep -qF 'app/reverted.ts' <<<"$changed" || {
    printf 'a file changed in HEAD but reverted in the working tree fell out of review scope, while the marker still covers it: %s\n' "$changed" >&2
    return 1
  }
  grep -qF 'app/dirty.ts' <<<"$changed" && {
    printf 'an uncommitted working-tree edit entered review scope, where no marker can cover it: %s\n' "$changed" >&2
    return 1
  }

  repo="$(make_repo forkpoint-scope)"

  # The second failure direction, reachable only when the base is a REF whose
  # tip has advanced past this branch's fork point: the resolver's own
  # no-audited-ancestor fallback. It discriminates against the retired
  # two-dot-on-the-resolver-output shape specifically, which is the one that
  # combines both terms. It stays green under a two-dot form anchored on
  # BASE_SHA, correctly: a sha at the fork point cannot advance, so only the
  # sibling probe above catches that one. Three-dot resolves its own merge
  # base, so the current form is immune whichever the base turns out to be.
  start_branch "$repo" feat
  mkdir -p "$repo/app"
  printf 'export const mine = 1\n' > "$repo/app/pr-touched.ts"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "the only file this PR touches"

  # `app/` only exists on feat, so checking out main removes the directory
  # along with the file that made it; recreate it before writing.
  git -C "$repo" checkout -q main
  mkdir -p "$repo/app"
  printf 'export const theirs = 1\n' > "$repo/app/main-only.ts"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "main advances with an unrelated file"
  git -C "$repo" checkout -q feat

  changed="$(scope_values code-audit-frontend "$repo" CHANGED)"

  grep -qF 'app/pr-touched.ts' <<<"$changed" || {
    printf 'the file this PR actually changed is missing from review scope: %s\n' "$changed" >&2
    return 1
  }
  grep -qF 'app/main-only.ts' <<<"$changed" && {
    printf 'a file only the default branch touched entered review scope: %s\n' "$changed" >&2
    return 1
  }
  return 0
}

# ---------- probe 2: the consolidated findings block sees a specialist -------

@test "post-findings-block.sh finds a specialist's sidecar, and an earlier round's with it" {
  local repo
  repo="$(make_repo findings-block)"
  start_branch "$repo" feat
  commit_file "$repo" "app/a.txt" "commit A"
  stamp_clean_round "$repo"
  commit_file "$repo" "app/c.txt" "advisory prose fix after clean pass"

  # The sidecar lands under the key the SPECIALIST itself derives -- that is
  # the writer's key, and hard-coding the reader's key here would test
  # nothing.
  local writer_key
  writer_key="$(audit_key_for code-audit-maintainer-shell "$repo")"
  [ -n "$writer_key" ]
  printf '{"schema":1,"member":"code-audit-maintainer-shell","findings":[{"finding_class":"shell/unquoted-expansion","severity":"major","security":false,"area_tags":["shell"],"path":".gaia/scripts/x.sh","line":7,"title":"t","failure_mode":"f","verified_by":"v","suggested_fix":"s"}]}\n' \
    > "$repo/.gaia/local/audit/${writer_key}.code-audit-maintainer-shell.findings.json"

  # A round that cleared BEFORE the one above, keyed to the base that round
  # resolved: the fork point, which the clean round has since superseded. This is
  # the sidecar a reader keyed to the merge-time base could never see, and the
  # one whose findings the tally most wants, because a finding fixed during
  # the loop is a finding worth hardening against.
  local earlier_base earlier_key
  earlier_base="$(git -C "$repo" rev-parse HEAD~2)"
  # The shipped builder, not a restatement of its format: `audit_key_for`
  # derives its own base, and the whole point here is an explicit earlier one.
  earlier_key="$( . "$repo/.gaia/scripts/audit-key-lib.sh" && gaia_audit_key "$earlier_base" "$repo" )"
  [ -n "$earlier_key" ]
  printf '{"schema":1,"member":"code-audit-frontend","findings":[{"finding_class":"holistic/swallowed-error","severity":"major","security":false,"area_tags":["app"],"path":"app/a.txt","line":1,"title":"t","failure_mode":"f","verified_by":"v","suggested_fix":"s"}]}\n' \
    > "$repo/.gaia/local/audit/${earlier_key}.code-audit-frontend.findings.json"
  [ "$earlier_base" = "${writer_key%%.*}" ] && return 1

  cat > "$repo/bin/gh" <<STUB
#!/usr/bin/env bash
case "\$1 \$2" in
  "auth status") exit 0 ;;
esac
case "\$1" in
  pr) [ "\$2" = "view" ] && echo 42 ;;
  repo) echo "acme/widgets" ;;
  api)
    method=""
    previous_argument=""
    for argument in "\$@"; do
      [ "\$previous_argument" = "--method" ] && method="\$argument"
      previous_argument="\$argument"
    done
    if [ -z "\$method" ]; then
      printf '%s' '[]'
    else
      previous_argument=""
      for argument in "\$@"; do
        case "\$previous_argument" in
          -F|--field)
            case "\$argument" in
              body=@*) cp "\${argument#body=@}" "$repo/posted_body.txt" ;;
            esac
            ;;
          -f|--raw-field)
            case "\$argument" in
              body=*) printf '%s' "\${argument#body=}" > "$repo/posted_body.txt" ;;
            esac
            ;;
        esac
        previous_argument="\$argument"
      done
      echo '{"id":999}'
    fi
    ;;
esac
exit 0
STUB
  chmod +x "$repo/bin/gh"

  # No base reaches the reader: it takes none and resolves none.
  run bash -c 'cd "$1" && PATH="$1/bin:$PATH" bash .gaia/scripts/post-findings-block.sh --pr 42' \
    _ "$repo"
  [ "$status" -eq 0 ]
  grep -qF "findings: declined: no sidecars" <<<"$output" && return 1
  grep -qF "from 2 member(s)" <<<"$output" || return 1
  [ -f "$repo/posted_body.txt" ]
  grep -qF "shell/unquoted-expansion" "$repo/posted_body.txt" || return 1
  grep -qF "holistic/swallowed-error" "$repo/posted_body.txt" || return 1
}

# ---------- probe 3: the self-skip deadlock ----------------------------------
#
# The one case a single review base cannot serve, and the MAINLINE case for
# the two-tier split rather than a corner one. A member's marker is invalid
# at HEAD exactly when its digest rotated, and a digest rotates on an
# owned-file change OR a machinery change. The owned-file case is safe under
# the incremental base alone, since an owned file that changed after the last
# clean round is in it. The machinery case is not, when the machinery is
# MERELY SHARED: the two-tier reset predicate (audit-rules-changed.sh) resets
# neither the global nor the member tier on it, by design, so it legitimately
# produces an increment carrying nothing in a member's remit while
# membership, resolved over the whole PR diff, still demands that member's
# clearance. A member that self-skipped on the increment would write no
# marker while membership still demands one, deadlocking the merge with
# nothing left to clear it.
#
# So the self-skip arm reads the WHOLE-PR list and the review reads the
# increment. Each member is probed with a machinery path OUTSIDE its own
# remit (that is what makes its increment empty) and an owned path inside it.
# `.claude/hooks/lib/audit-clearance.sh`, which some of these members used
# for this purpose before, is now a GLOBAL RULE (it resets every member's
# per-member base), so `.claude/hooks/lib/cross-repo-refusal.sh` replaces it.
# That file is NOT ownerless: `audit_owner_for_path` resolves it to
# code-audit-maintainer-shell. It is outside the remit of every member probed
# with it, and inside the remit of the one member that is not, which is why the
# shell probe reaches for a non-shell file under `.github/audit/` instead: the
# directory is machinery, but the roster gives the shell member only its `.sh`
# and `.bats` files.

# probe_deadlock <member> <owned-path> <machinery-path-outside-remit>
probe_deadlock() {
  local member="$1" owned="$2" machinery="$3" repo
  SCOPE_MEMO=1
  repo="$(make_repo "deadlock-${member}")"
  start_branch "$repo" feat
  commit_file "$repo" "$owned" "owned change"
  stamp_clean_round "$repo"
  commit_file "$repo" "$machinery" "machinery change"

  local incremental full
  incremental="$(scope_values "$member" "$repo" CHANGED)"
  full="$(scope_values "$member" "$repo" FULL_CHANGED)"

  # The increment is the machinery file alone; the whole-PR list also carries
  # the owned one.
  grep -qF "$machinery" <<<"$incremental" || {
    printf '%s: increment did not carry %s: %s\n' "$member" "$machinery" "$incremental"
    return 1
  }
  grep -qF "$owned" <<<"$incremental" && {
    printf '%s: increment unexpectedly carried %s\n' "$member" "$owned"
    return 1
  }
  grep -qF "$owned" <<<"$full" || {
    printf '%s: whole-PR list did not carry %s: %s\n' "$member" "$owned" "$full"
    return 1
  }

  # Self-skip is decided by the roster classifier, so ask it, not a copy of
  # the remit globs: the member is absent from the increment's owners (it
  # would self-skip) and present in the whole-PR list's owners (membership
  # demands its marker).
  local incremental_owners full_owners
  incremental_owners="$(owners_of "$repo" "$incremental")"
  full_owners="$(owners_of "$repo" "$full")"
  grep -qxF "$member" <<<"$incremental_owners" && {
    printf '%s: owns something in the increment, so this is not the deadlock case\n' "$member"
    return 1
  }
  grep -qxF "$member" <<<"$full_owners" || {
    printf '%s: absent from whole-PR owners %s\n' "$member" "$full_owners"
    return 1
  }

  # The two-tier split, proved on the member's own resolved reason: a
  # merely-shared machinery change resets neither reset tier, so the
  # per-member arm must never answer with a *-reset token here.
  local member_error member_reason
  member_error="$(cd "$repo" && ./.github/audit/resolve-audit-base.sh --member "$member" 2>&1 >/dev/null)"
  member_reason="$(grep -oE 'reason=[a-z-]+' <<<"$member_error" | head -n1 | cut -d= -f2)"
  case "$member_reason" in
    # sanctioned copy of .gaia/scripts/audit-loop-signals-lib.sh#_GAIA_LOOP_INCREMENTAL_BASE_REASONS
    team-signal | member-clearance | member-refusal) ;;
    *)
      printf '%s: --member resolved reason %s, expected team-signal, member-clearance, or member-refusal: %s\n' \
        "$member" "$member_reason" "$member_error" >&2
      return 1
      ;;
  esac

  # The argument-less form, on the SAME fixture, legitimately resets: contract
  # C keeps the flat machinery reset on the shared key. This is not a failure
  # -- it is the clearest single proof the two-tier split exists at all, the
  # same commit resets the shared base and does not reset the member's own.
  local shared_error shared_reason
  shared_error="$(cd "$repo" && ./.github/audit/resolve-audit-base.sh 2>&1 >/dev/null)"
  shared_reason="$(grep -oE 'reason=[a-z-]+' <<<"$shared_error" | head -n1 | cut -d= -f2)"
  [ "$shared_reason" = "machinery-reset" ] || {
    printf 'the argument-less form resolved reason %s on the same fixture, expected machinery-reset: %s\n' \
      "$shared_reason" "$shared_error" >&2
    return 1
  }
  return 0
}

@test "deadlock: each specialist's self-skip arm reads the whole-PR list, not the increment" {
  probe_deadlock code-audit-maintainer-shell \
    ".claude/rules/fixture-rule.md" ".github/audit/fixture-note.md"
  probe_deadlock code-audit-github-workflows \
    ".github/workflows/fixture-ci.yml" ".claude/hooks/lib/cross-repo-refusal.sh"
  probe_deadlock code-audit-maintainer-node \
    ".gaia/cli/src/fixture.ts" ".claude/hooks/lib/cross-repo-refusal.sh"
}

@test "deadlock: each specialist's self-skip prose is wired to the whole-PR list" {
  # The self-skip arm lives once, in the member protocol's "Scope resolution"
  # section, and each specialist definition sends its member there. So the
  # arm is pinned inside that section, and each specialist is pinned to the
  # pointer and to a resolver call that still resolves the whole-PR list.
  local protocol="$REPO_ROOT/.claude/hooks/lib/audit-member-protocol.md" section member member_file
  section="$(awk '/^## Scope resolution$/ { inside = 1; next } inside && /^## / { exit } inside { print }' "$protocol")"
  [ -n "$section" ] || { printf 'the protocol has no "## Scope resolution" section\n'; return 1; }
  grep -qF 'FULL_CHANGED=' <<<"$section" || {
    printf 'the protocol scope section never names the FULL_CHANGED= lines\n'
    return 1
  }
  grep -qF 'If no `FULL_CHANGED` path matches' <<<"$section" || {
    printf 'the protocol scope section does not key the self-skip arm on FULL_CHANGED\n'
    return 1
  }
  for member in "${SPECIALISTS[@]}"; do
    member_file="$AGENTS_DIRECTORY/${member}.md"
    grep -qF 'Read `<root>/.claude/hooks/lib/audit-member-protocol.md` by path and follow its "Scope resolution" section' "$member_file" || {
      printf '%s does not send its member to the protocol scope section\n' "$member"
      return 1
    }
    grep -qE "^<root>/\.gaia/scripts/audit-resolve-scope\.sh --member ${member} --root <root> --dispatch-tree <expected-tree>$" "$member_file" || {
      printf '%s does not run the resolver in the form that prints FULL_CHANGED\n' "$member"
      return 1
    }
  done
}

# ---------- the degraded arm resets everyone to full scope ------------------
#
# With a classifier/machinery/rules library unloadable, neither reset tier
# can be evaluated, so the resolver widens to full scope on BOTH forms rather
# than narrowing on an anchor whose soundness it cannot establish. This is the
# retired probe-3 fixture shape (a repo missing audit-machinery.sh), given its
# correct job now that RT-006's old fail-open arm no longer exists.

@test "an unloadable machinery lib resets every member to full scope with reason degraded" {
  local repo member
  SCOPE_MEMO=1

  repo="$(make_repo degraded-arm no)"
  start_branch "$repo" feat
  commit_file "$repo" "app/a.txt" "commit A"
  stamp_clean_round "$repo"
  commit_file "$repo" "app/c.txt" "advisory prose fix after clean pass"

  local full_base
  full_base="$(git -C "$repo" merge-base HEAD main)"

  for member in "${MEMBERS[@]}"; do
    local base reason
    base="$(base_sha_for "$member" "$repo")"
    reason="$(scope_values "$member" "$repo" BASE_REASON)"
    [ "$base" = "$full_base" ] || {
      printf '%s: BASE_SHA %s advanced past the fork point %s despite an unloadable machinery lib\n' \
        "$member" "$base" "$full_base" >&2
      return 1
    }
    [ "$reason" = "degraded" ] || {
      printf '%s: reason %s, expected degraded\n' "$member" "$reason" >&2
      return 1
    }
  done
}

# ---------- probe 3b: the membership list survives an unusual path -----------
#
# The FULL_CHANGED list decides whether a specialist runs at all, and git's default
# `core.quotePath` makes that decision fail OPEN. `diff --name-only` C-quotes
# any path carrying non-ASCII or control bytes, emitting the surrounding double
# quotes as literal characters, and a quoted token matches no remit glob. The
# member then self-skips as if nothing it owned had changed, and the
# membership resolver reading the same list names no owner at all, which sends
# the dispatch to its ownerless fallback and the default member.
# Either way the specialist whose remit the file is in never reviews it, the
# outcome is indistinguishable from a genuine no-match, and nothing in the run
# records that it happened.
#
# This proves the `-z` the roster's derivations carry does what it is meant
# to, against a real repository and the REAL roster classifier, and it carries
# its own non-vacuity: the same repository is asked the same question through
# the pre-fix spelling, which must give the answer the flag exists to stop.
# Without that half, a fixture whose paths were quietly all-ASCII would pass
# while proving nothing.

@test "each specialist's whole-PR list survives a non-ASCII path, where the pre-fix spelling does not" {
  local repo member full owners base quoted
  repo="$(make_repo quote-safety)"
  start_branch "$repo" feat
  # One in-remit path per specialist, each carrying non-ASCII bytes.
  commit_file "$repo" ".github/workflows/été.yml" "workflows"
  commit_file "$repo" ".claude/rules/règle.md" "shell"
  commit_file "$repo" ".gaia/cli/src/café.ts" "node"
  commit_file "$repo" ".claude/skills/naïve/SKILL.md" "prose"
  commit_file "$repo" "apps/web/scripts/déployer.sh" "adopter shell"

  for member in "${SPECIALISTS[@]}"; do
    full="$(scope_values "$member" "$repo" FULL_CHANGED)"
    # Checked before the quoting assertion: an empty list carries no double
    # quote either, so a command that stopped resolving anything would sail
    # through the check below rather than failing it.
    [ -n "$full" ] || {
      printf '%s: whole-PR list came back empty\n' "$member"
      return 1
    }
    # C-quoting is what wraps a path in literal double quotes, and no path this
    # fixture commits contains one, so a quote in the list can only be git's.
    grep -qF '"' <<<"$full" && {
      printf '%s: whole-PR list is C-quoted: %s\n' "$member" "$full"
      return 1
    }
    # The real classifier rather than a copy of the remit globs: "does this
    # member self-skip on this list" is the decision that fails open, and
    # audit_owners_for_paths is what answers it in production.
    owners="$(owners_of "$repo" "$full")"
    grep -qxF "$member" <<<"$owners" || {
      printf '%s: absent from the owners of its own non-ASCII path: %s\n' "$member" "$owners"
      return 1
    }
  done

  # Non-vacuity: the pre-fix spelling, same repository, same base.
  # `core.quotePath` is pinned rather than inherited: it is the DEFAULT this
  # probe asserts about, and a maintainer who turns it off in ~/.gitconfig
  # would otherwise get a red here against a tree with nothing wrong with it.
  base="$(git -C "$repo" merge-base HEAD main)"
  # gaia-lint-ignore lint-git-path-quoting: the unquoted call IS the experiment
  # this test runs; repairing it would delete the proof, below, that the
  # pre-fix spelling really does C-quote a non-ASCII path
  quoted="$(git -C "$repo" -c core.quotePath=true diff --name-only "${base}...HEAD")"
  grep -qF '"' <<<"$quoted" || {
    printf 'the pre-fix spelling did not quote, so this fixture proves nothing: %s\n' "$quoted"
    return 1
  }
  owners="$(owners_of "$repo" "$quoted")"
  for member in "${SPECIALISTS[@]}"; do
    grep -qxF "$member" <<<"$owners" && {
      printf '%s still owns something under the pre-fix spelling, so the defect is not reproduced: %s\n' \
        "$member" "$owners"
      return 1
    }
  done
  true
}

# ---------- probe 4: the eligibility-widening set ----------------------------
#
# The out-of-scope machinery-waive rule reads an ELIGIBILITY set that is wider
# than the review scope: the union of the gate-machinery paths and every file
# this pull request already changes. The `ELIG_CHANGED` lines the default
# member's resolver command prints under `--eligibility` are that set's write
# side. Three things about the write side are load-bearing and none of them is
# checked by any other suite in this tree: that the definition's command asks
# for it at all and it resolves the fork point, that its set is distinct from
# the TS/TSX-filtered review-scope set, and that the command continues rather
# than exiting when the base cannot resolve.

@test "the eligibility set is every file the pull request changes at the fork point, unfiltered and distinct from the review-scope set" {
  local repo expected_base full_base full_changed

  repo="$(make_repo elig-presence)"
  start_branch "$repo" feat
  commit_file "$repo" "app/owned.ts" "a file the default member owns"
  commit_file "$repo" ".claude/rules/fixture.md" "a file the default member does not own"

  expected_base="$(git -C "$repo" merge-base HEAD main)"

  full_base="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_BASE)" || {
    echo "the default member's resolver command failed to resolve an eligibility set" >&2
    return 1
  }
  [ "$full_base" = "$expected_base" ] || {
    printf 'FULL_BASE=%s, expected the fork point %s\n' "$full_base" "$expected_base" >&2
    return 1
  }

  full_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)"
  [ -n "$full_changed" ] || {
    echo "full_changed came back empty" >&2
    return 1
  }
  grep -qxF "app/owned.ts" <<<"$full_changed" || {
    printf 'full_changed missing app/owned.ts: %s\n' "$full_changed" >&2
    return 1
  }
  grep -qxF ".claude/rules/fixture.md" <<<"$full_changed" || {
    printf 'full_changed missing .claude/rules/fixture.md: %s\n' "$full_changed" >&2
    return 1
  }
  local repo eligibility review

  repo="$(make_repo elig-unfiltered)"
  start_branch "$repo" feat
  commit_file "$repo" "bin/setup.sh" "a shell script"
  commit_file "$repo" "docs/readme.md" "a markdown file"
  commit_file "$repo" ".github/workflows/fixture.yml" "a yaml file"

  eligibility="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)"
  review="$(scope_values code-audit-frontend "$repo" CHANGED)"

  grep -qxF "bin/setup.sh" <<<"$eligibility" || {
    printf 'eligibility set missing bin/setup.sh: %s\n' "$eligibility" >&2
    return 1
  }
  grep -qxF "docs/readme.md" <<<"$eligibility" || {
    printf 'eligibility set missing docs/readme.md: %s\n' "$eligibility" >&2
    return 1
  }
  grep -qxF ".github/workflows/fixture.yml" <<<"$eligibility" || {
    printf 'eligibility set missing .github/workflows/fixture.yml: %s\n' "$eligibility" >&2
    return 1
  }

  [ -z "$review" ] || {
    printf 'review-scope set should be empty with no TS/TSX committed, got: %s\n' "$review" >&2
    return 1
  }
}

@test "the review-scope command is untouched by the eligibility widening" {
  local repo line pathspec_count base expected got

  repo="$(make_repo review-scope-untouched)"
  start_branch "$repo" feat
  mkdir -p "$repo/app"
  printf 'export const a = 1\n' > "$repo/app/a.ts"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "add a.ts"

  line="$(extract_resolver_line "$AGENTS_DIRECTORY/code-audit-frontend.md")" || {
    echo "exactly one resolver command line no longer resolves" >&2
    return 1
  }

  pathspec_count="$(grep -oF -- "--review-path '*.ts' --review-path '*.tsx'" <<<"$line" | wc -l | tr -d ' ')"
  [ "$pathspec_count" -eq 1 ] || {
    printf "expected exactly one '*.ts' '*.tsx' review-path pair in the review-scope command, found %s\n" "$pathspec_count" >&2
    return 1
  }
  [ "$(grep -o -- '--review-path' <<<"$line" | wc -l | tr -d ' ')" -eq 2 ] || {
    printf 'the review-scope command carries a review path beyond the TS/TSX pair: %s\n' "$line" >&2
    return 1
  }

  base="$(base_sha_for code-audit-frontend "$repo")"
  [ -n "$base" ]
  expected="$(git -C "$repo" diff --name-only -z "${base}...HEAD" -- '*.ts' '*.tsx' | tr '\0' '\n')"
  got="$(scope_values code-audit-frontend "$repo" CHANGED)"
  [ "$got" = "$expected" ] || {
    printf 'review-scope fence produced %s, expected %s\n' "$got" "$expected" >&2
    return 1
  }
}

@test "the eligibility derivation carries no empty-base guard" {
  local repo exit_status full_changed

  repo="$(make_no_base_repo)"

  exit_status=0
  full_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)" || exit_status=$?
  [ "$exit_status" -eq 0 ] || {
    printf 'the eligibility derivation failed with %s on an unresolvable base, expected an empty set: %s\n' "$exit_status" "$full_changed" >&2
    return 1
  }
  [ -z "$full_changed" ] || {
    printf 'expected an empty eligibility set on an unresolvable base, got: %s\n' "$full_changed" >&2
    return 1
  }
}

# --- the eligibility base is the pull request's own base branch ---------------
#
# The eligibility set answers "which files does this pull request change", and
# a set resolved from the repository's advertised default answers a different
# question on a pull request stacked on any other branch: it hands the check
# every file the BASE branch changed too. That is the loosening direction for
# this consumer, because a finding on such a file then satisfies the waive rule
# and is recorded in the pull-request body instead of filed as tech debt.
#
# Both sides move together or neither may. A verify side narrower than the
# write side denies a waive the agent keeps re-making, which no re-audit round
# can clear.

# make_stacked_repo <name>: a repo whose HEAD branch forks from `release`,
# which itself forks from the advertised default. `app/base-only.ts` belongs to
# the base branch alone and is what a default-branch derivation wrongly pulls
# in. Remote-tracking refs are written directly: they only ever need to
# resolve, never to fetch.
make_stacked_repo() {
  local repo
  repo="$(make_repo "$1")"
  start_branch "$repo" release
  commit_file "$repo" "app/base-only.ts" "a commit the base branch owns"
  start_branch "$repo" feat
  commit_file "$repo" "app/feat-only.ts" "the pull request's own commit"
  git -C "$repo" update-ref refs/remotes/origin/main refs/heads/main
  git -C "$repo" update-ref refs/remotes/origin/release refs/heads/release
  git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
  printf '%s' "$repo"
}

@test "the eligibility derivation refuses an empty root rather than reading the ambient repository" {
  # The member types the working root into its resolver command. Left empty,
  # every `git -C ""` exits 0 against whatever repository the shell sits in,
  # and the waive set, the provenance value, and the oracle gate would all
  # describe that tree. This runs the definition's own command with its
  # `--root` emptied, from inside an unrelated repository that would otherwise
  # resolve cleanly.
  local repo ambient line single_quote="'"
  repo="$(make_repo elig-unset-root)"
  ambient="$(make_repo elig-ambient)"
  start_branch "$ambient" feat
  commit_file "$ambient" "ambient-only.txt" "ambient change"
  line="$(extract_resolver_line "$AGENTS_DIRECTORY/code-audit-frontend.md")"
  grep -qF -- '--eligibility' <<<"$line"
  line="${line//--root <root>/--root $single_quote$single_quote}"
  line="${line//<root>/$repo}"
  line="${line//<expected-tree>/$(git -C "$repo" rev-parse 'HEAD^{tree}')}"
  run --separate-stderr env -u GITHUB_ACTIONS bash -c "cd \"\$1\" && ${line}" _ "$ambient"
  [ "$status" -ne 0 ]
  grep -qF -- '--root is empty' <<<"$stderr"
  grep -qF -- 'ELIG_BASE=' <<<"$output" && return 1
  true
}

# install_pr_view_mock <base-ref>: a `gh` on PATH whose `pr view` answers with
# <base-ref> and whose every other subcommand is a silent success. The two
# ambient variables are cleared alongside it so no environment value can stand
# in for the record.
install_pr_view_mock() {
  local bin="$BATS_TEST_TMPDIR/gh-bin"
  mkdir -p "$bin"
  cat > "$bin/gh" <<EOF
#!/usr/bin/env bash
base_reference="$1"
EOF
  cat >> "$bin/gh" <<'EOF'
case "$1" in
  pr) printf '%s\n' "$base_reference" ;;
  *) : ;;
esac
exit 0
EOF
  chmod +x "$bin/gh"
  export PATH="$bin:$PATH"
  unset GITHUB_ACTIONS GITHUB_BASE_REF
}

@test "the eligibility base ladder: a verifiable pull request base excludes base-only files, an unverifiable base falls back to the advertised default, a shadowing local origin/main ahead of or behind the remote-tracking ref is ignored" {
  local ladder_path="$PATH"
  local repo eligibility_changed

  repo="$(make_stacked_repo elig-stacked)"

  # The pull request's own record names the branch it merges into.
  install_pr_view_mock release

  eligibility_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)" || {
    echo "the default member's resolver command failed to resolve an eligibility set" >&2
    return 1
  }
  grep -qxF "app/feat-only.ts" <<<"$eligibility_changed" || {
    printf 'write side dropped the pull request own change: %s\n' "$eligibility_changed" >&2
    return 1
  }
  grep -qxF "app/base-only.ts" <<<"$eligibility_changed" && {
    printf 'write side still carries a base-branch-only file: %s\n' "$eligibility_changed" >&2
    return 1
  }
  true
  PATH="$ladder_path"
  rm -rf "$BATS_TEST_TMPDIR/gh-bin"
  local repo eligibility_changed expected

  repo="$(make_stacked_repo elig-unverifiable)"

  # A base branch naming no remote-tracking ref is not evidence about the base,
  # the same rule the merge gate's own derivation applies: a bare local branch
  # of the same name could sit on this pull request's commits and narrow the
  # answer to nothing.
  install_pr_view_mock no-such-branch

  expected="$(git -C "$repo" diff --name-only -z "$(git -C "$repo" merge-base HEAD origin/main)...HEAD" | tr '\0' '\n')"
  eligibility_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)" || {
    echo "the default member's resolver command failed to resolve an eligibility set" >&2
    return 1
  }
  [ "$eligibility_changed" = "$expected" ] || {
    printf 'fallback set %s, expected the default-branch set %s\n' "$eligibility_changed" "$expected" >&2
    return 1
  }
  grep -qxF "app/base-only.ts" <<<"$eligibility_changed" || {
    printf 'the fallback narrowed rather than staying wide: %s\n' "$eligibility_changed" >&2
    return 1
  }
  true
  PATH="$ladder_path"
  rm -rf "$BATS_TEST_TMPDIR/gh-bin"
  local repo eligibility_changed

  # Cleared so no ambient value can stand in for the default-branch rung this
  # test exercises.
  unset GITHUB_ACTIONS GITHUB_BASE_REF

  repo="$(make_repo dp002-divergence)"

  # A local branch literally named origin/main sits on the ADVANCED commit
  # below, while the remote-tracking ref stays on the commit BEFORE it. A
  # short `origin/<name>` revspec would resolve to the local branch; the
  # write side spells the fully-qualified `refs/remotes/origin/<name>` and
  # sees the advance.
  commit_file "$repo" "docs/advance.md" "advance local main past origin/main"
  git -C "$repo" update-ref refs/remotes/origin/main "$(git -C "$repo" rev-parse HEAD~1)"
  git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
  git -C "$repo" branch origin/main main

  eligibility_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)" || {
    echo "the default member's resolver command failed to resolve an eligibility set" >&2
    return 1
  }

  # The write side takes the real remote-tracking ref, so it sees the advance
  # and never reads the shadowing local branch.
  grep -qxF "docs/advance.md" <<<"$eligibility_changed" || {
    printf 'write side did not see the advance past the shadowed ref: %s\n' "$eligibility_changed" >&2
    return 1
  }
  PATH="$ladder_path"
  rm -rf "$BATS_TEST_TMPDIR/gh-bin"
  local repo eligibility_changed

  # The no-record arm is the only one that consults the default-branch rung, so
  # clear both ambient variables and stand in a `gh` whose `pr view` answers
  # nothing: the audit-before-`gh pr create` shape.
  unset GITHUB_ACTIONS GITHUB_BASE_REF
  install_pr_view_mock ""

  repo="$(make_repo dp002-behind)"

  # The remote-tracking ref advances past a local branch literally named
  # origin/main, which is where a plain `git fetch` leaves one created by
  # `git checkout -b origin/main`. The pull request branches from the advanced
  # tip, so `docs/ahead.md` is the default branch's change, never this one's.
  commit_file "$repo" "docs/ahead.md" "advance the remote-tracking ref"
  git -C "$repo" update-ref refs/remotes/origin/main "$(git -C "$repo" rev-parse HEAD)"
  git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
  git -C "$repo" branch origin/main HEAD~1
  start_branch "$repo" feat
  commit_file "$repo" "app/feat.ts" "the pull request's own change"

  eligibility_changed="$(evaluate_eligibility code-audit-frontend "$repo" ELIG_CHANGED)" || {
    echo "the default member's resolver command failed to resolve an eligibility set" >&2
    return 1
  }

  # A write side wider than intended is the un-clearable direction: a waive
  # on `docs/ahead.md` recorded under a shadowing branch would waive a file
  # this pull request never touched.
  [ "$eligibility_changed" = "app/feat.ts" ] || {
    printf 'write side is not the pull request own change alone: %s\n' "$eligibility_changed" >&2
    return 1
  }
}

@test "no environment variable naming a base branch is read anywhere in the shared resolver" {
  local library_file hits non_comment

  library_file="$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh"
  hits="$(grep -nE 'GITHUB_BASE_REF|GITHUB_HEAD_REF|GITHUB_REF' "$library_file" || true)"
  non_comment="$(printf '%s\n' "$hits" | grep -vE '^[0-9]+:[[:space:]]*#' || true)"
  [ -z "$non_comment" ] || {
    printf 'non-comment environment-variable reference in the shared resolver:\n%s\n' "$non_comment" >&2
    return 1
  }
}

