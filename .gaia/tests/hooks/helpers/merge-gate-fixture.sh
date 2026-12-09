#!/usr/bin/env bash
# Fixture for the merge-gate suites that assert on what the gate asks gh and
# what it posts: a sandbox repository modelling a pull request, and a gh stub
# that logs every invocation and answers from files.
#
# Source it from `setup()`, after `run-hook.sh`. Every function here is
# prefixed `mgf_`.
#
# The stub answers `pr view` from one record file whatever the arguments, and
# applies the caller's own `--jq` expression to it with the real jq, so the
# fork query, the merge gate's record read and post-audit-status.sh's head read
# all see one consistent pull request. `gh api` with `-X POST` succeeds and is
# only logged; `gh api repos/.../branches/<base>` answers with the tip of the
# sandbox's bare origin (the catch-up fixture) unless GH_STUB_BASE_TIP names one,
# and GH_STUB_FAIL_BRANCHES / GH_STUB_HANG_BRANCHES fail or hang only that
# endpoint; any other `gh api` answers from the statuses file through the
# caller's `--jq`, as GitHub's list endpoint would.
#
# The directive below: `status` and `output` are set by bats' own `run`, which
# the linter cannot see in a `.sh` file.
# shellcheck disable=SC2154

# mgf_init: build REPO, a `feature` branch off a `main` base commit with a bare
# origin carrying `main`, with the member resolver and the libraries it loads
# copied in beside it (untracked, so they never appear in a diff under test),
# and install the gh stub.
mgf_init() {
  MGF_REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$MGF_REPO_ROOT/.gaia/tests/helpers/catchup-fixture.sh"
  MGF_HOOK="$MGF_REPO_ROOT/.claude/hooks/pr-merge-audit-check.sh"
  MGF_LIBRARY_DIRECTORY="$MGF_REPO_ROOT/.claude/hooks/lib"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/.gaia"

  # The stamp library prefers GITHUB_REPOSITORY over `gh repo view`, and a
  # GitHub Actions runner sets it to the real repository, which would route the
  # POST away from the stubbed test-owner/test-repo every assertion expects.
  unset GITHUB_REPOSITORY

  git -C "$REPO" init --quiet --initial-branch=main
  git -C "$REPO" config user.email "test@example.com"
  git -C "$REPO" config user.name "Test"
  git -C "$REPO" config commit.gpgsign false

  printf '1.4.0\n' > "$REPO/.gaia/VERSION"
  echo "# readme" > "$REPO/README.md"
  seed_audit_roster "$REPO"
  git -C "$REPO" add .gaia/VERSION .gaia/audit-ci.yml README.md
  git -C "$REPO" commit --quiet -m "init"
  catchup_add_origin "$REPO" main --feature feature || return 1

  mkdir -p "$REPO/.gaia/scripts" "$REPO/.claude/hooks/lib"
  cp "$MGF_REPO_ROOT/.gaia/scripts/audit-key-lib.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_REPO_ROOT/.gaia/scripts/resolve-audit-members.sh" "$REPO/.gaia/scripts/"
  chmod +x "$REPO/.gaia/scripts/resolve-audit-members.sh"
  local library_file
  for library_file in audit-scope.sh audit-machinery.sh audit-clearance.sh audit-digest.sh audit-base-provenance.sh audit-branch-patch.sh; do
    cp "$MGF_LIBRARY_DIRECTORY/$library_file" "$REPO/.claude/hooks/lib/$library_file"
  done

  mgf_install_gh_stub
}

# mgf_install_gh_stub: the logging gh described in the header, first on PATH.
mgf_install_gh_stub() {
  MGF_STUB_DIRECTORY="$BATS_TEST_TMPDIR/gh-stub"
  MGF_GH_LOG="$MGF_STUB_DIRECTORY/gh.log"
  mkdir -p "$MGF_STUB_DIRECTORY/bin"
  : > "$MGF_GH_LOG"
  cat > "$MGF_STUB_DIRECTORY/bin/gh" <<EOF
#!/usr/bin/env bash
stub_directory="$MGF_STUB_DIRECTORY"
origin_directory="$CATCHUP_ORIGIN"
EOF
  cat >> "$MGF_STUB_DIRECTORY/bin/gh" <<'EOF'
printf '%s\n' "$*" >> "$stub_directory/gh.log"
jq_expression=''
previous=''
for argument in "$@"; do
  [ "$previous" != --jq ] || jq_expression="$argument"
  previous="$argument"
done
answer() {
  if [ -n "$jq_expression" ]; then
    printf '%s' "$1" | jq -r "$jq_expression"
  else
    printf '%s\n' "$1"
  fi
}
case "$1 ${2-}" in
  "auth "*) exit 0 ;;
  "repo view") answer '{"nameWithOwner":"test-owner/test-repo"}'; exit 0 ;;
  "pr view")
    # pr-view-head-fails and pr-view-head-hangs touch only the reads that ask
    # for the head, so the fork check's read still answers.
    case " $* " in
      *headRefOid*)
        [ ! -f "$stub_directory/pr-view-head-hangs" ] || { sleep 4242; exit 1; }
        if [ -f "$stub_directory/pr-view-head-fails" ]; then
          cat "$stub_directory/pr-view-head-fails" >&2
          exit 1
        fi
        ;;
    esac
    if [ -f "$stub_directory/pr-view-fails" ]; then
      cat "$stub_directory/pr-view-fails" >&2
      exit 1
    fi
    # The draft-state read before a flip answers from is-draft (true unless a
    # case plants false), apart from the record the other reads share.
    case " $* " in
      *" isDraft "*)
        cat "$stub_directory/is-draft" 2>/dev/null || printf 'true\n'
        exit 0
        ;;
    esac
    # A numbered read answers from numbered-record.json when a case planted
    # one, modelling a head that moved after the unnumbered record read.
    if [[ "${3-}" =~ ^[0-9]+$ ]] && [ -f "$stub_directory/numbered-record.json" ]; then
      answer "$(cat "$stub_directory/numbered-record.json")"
      exit 0
    fi
    [ -f "$stub_directory/record.json" ] || { echo 'no pull requests found for branch "feature"' >&2; exit 1; }
    answer "$(cat "$stub_directory/record.json")"
    exit 0
    ;;
  "pr ready")
    # The draft flip after a posted status; a case plants ready-fails to make
    # it refuse.
    [ ! -f "$stub_directory/ready-fails" ] || exit 1
    exit 0
    ;;
  "api "*)
    case " $* " in
      *" -X POST "*) exit 0 ;;
      *" repos/"*"/branches/"*)
        [ -z "${GH_STUB_HANG_BRANCHES:-}" ] || { sleep 4242; exit 1; }
        [ -z "${GH_STUB_FAIL_BRANCHES:-}" ] || { echo 'gh stub: branches lookup failed' >&2; exit 1; }
        [ -z "${GH_STUB_BASE_TIP:-}" ] || { printf '%s\n' "$GH_STUB_BASE_TIP"; exit 0; }
        all_arguments="$*"
        branch_name="${all_arguments##*/branches/}"
        branch_name="${branch_name%% *}"
        git -C "$origin_directory" rev-parse "refs/heads/$branch_name"
        exit $?
        ;;
    esac
    answer "$(cat "$stub_directory/statuses.json" 2>/dev/null || printf '[]')"
    exit 0
    ;;
esac
exit 1
EOF
  chmod +x "$MGF_STUB_DIRECTORY/bin/gh"
  export PATH="$MGF_STUB_DIRECTORY/bin:$PATH"
}

# mgf_commit <path> <content> [<path> <content>...]: one commit on the branch.
mgf_commit() {
  while [ "$#" -gt 0 ]; do
    mkdir -p "$REPO/$(dirname "$1")"
    printf '%s\n' "$2" > "$REPO/$1"
    git -C "$REPO" add "$1"
    shift 2
  done
  git -C "$REPO" commit --quiet -m "change"
}

# mgf_record <number> <is-cross-repository> <title> [<changed-path>...]: the
# pull request every `gh pr view` answers with, its head at the CURRENT local
# HEAD, so call it after the commits that make up the pull request. Its body
# carries the head stamp for that HEAD, which every audited allow requires, and
# a complete `## PR review` section (no findings) for it, which every allow
# requires too; `headRefName` is the sandbox's branch, the key the review
# record is found by.
mgf_record() {
  local number="$1" cross="$2" title="$3" head base_branch="${CATCHUP_BASE_BRANCH:-main}" head_ref
  shift 3
  head="$(git -C "$REPO" rev-parse HEAD)"
  head_ref="$(git -C "$REPO" rev-parse --abbrev-ref HEAD)"
  printf '%s\n' "$@" | jq -R -s -c \
    --argjson number "$number" --argjson is_cross_repository "$cross" --arg title "$title" --arg head_object_id "$head" --arg base_branch "$base_branch" --arg head_ref "$head_ref" \
    '{number: $number, isCrossRepository: $is_cross_repository, title: $title, baseRefName: $base_branch, headRefOid: $head_object_id, headRefName: $head_ref,
      body: ("Summary.\n\n<!-- gaia-pr-body-head: " + $head_object_id + " -->\n\n<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `" + $head_object_id[0:9] + "`.\n\nNo findings.\n<!-- gaia:pr-review:end -->"),
      files: (split("\n") | map(select(length > 0)) | map({path: .}))}' \
    > "$MGF_STUB_DIRECTORY/record.json"
  # Opt-in: a suite whose allows rest on a complete review sets
  # MGF_PLANT_REVIEW, and the local record the gates require is planted for this
  # head (the section above never stands in for it). A suite that tests a
  # missing record leaves it unset.
  if [ -n "${MGF_PLANT_REVIEW:-}" ]; then
    . "$MGF_REPO_ROOT/.gaia/tests/helpers/plant-review-record.sh"
    plant_review_record "$head_ref" "$number" "$head" "$REPO"
  fi
}

# mgf_audit_record <number> <verdict> [<head>] [<record-pr>]: the audit
# driver's verdict record for <head> (default REPO's HEAD) in the main
# checkout's protected store, in the shape .gaia/cli/src/audit/state.ts
# validates, naming <record-pr> (default <number>) and, as its base, the merge
# base of <head> (of REPO's HEAD when <head> is no local commit) with the base
# branch's remote-tracking ref, and, as its driver, REPO's own bundle path.
# Prints its path.
mgf_audit_record() {
  local number="$1" verdict="$2" head="${3:-}" record_pr="${4:-$1}" path base driver
  [ -n "$head" ] || head="$(git -C "$REPO" rev-parse HEAD)"
  base="$(git -C "$REPO" merge-base "$head" "refs/remotes/origin/${CATCHUP_BASE_BRANCH:-main}" 2>/dev/null)" \
    || base="$(git -C "$REPO" merge-base HEAD "refs/remotes/origin/${CATCHUP_BASE_BRANCH:-main}")"
  path="$REPO/.gaia/local/protected/audit/record-${head}.json"
  mkdir -p "$REPO/.gaia/local/protected/audit" "$REPO/.gaia/cli"
  driver="$(cd "$REPO/.gaia/cli" && pwd -P)/gaia"
  jq -n --argjson pr "$record_pr" --arg head "$head" --arg verdict "$verdict" --arg base "$base" --arg driver "$driver" \
    '{audit_folder: "/audit", base: $base, driver: $driver, head: $head, pr: $pr,
      reason: (if $verdict == "clean" then "every finding fixed" else "the fix did not converge" end),
      route: "specialist", route_reason: "default", schema: 1, verdict: $verdict, written_at: "2026-12-07T00:00:00.000Z"}' > "$path"
  printf '%s\n' "$path"
}

# mgf_member_digest <member>: the member's branch-own digest for REPO's HEAD
# against the tip GitHub reports for the base branch (the bare origin's), through the real
# digest engine.
mgf_member_digest() {
  bash -c '. "$1"; merge_base="$(audit_branch_patch_merge_base "$2" "$3")" && audit_branch_member_digest "$2" "$4" "$merge_base"' \
    _ "$MGF_LIBRARY_DIRECTORY/audit-digest.sh" "$REPO" "$(git -C "$CATCHUP_ORIGIN" rev-parse "refs/heads/$CATCHUP_BASE_BRANCH")" "$1"
}

# mgf_marker <member> [<digest>]: write an earned clearance for <member> at REPO's HEAD,
# in the writer's schema-3 shape (keyed to <digest> when given), and print its path.
mgf_marker() {
  local member="$1" digest sha tree infix sidecar path
  digest="${2:-$(mgf_member_digest "$member")}"
  sha="$(git -C "$REPO" rev-parse HEAD)"
  tree="$(git -C "$REPO" rev-parse 'HEAD^{tree}')"
  if [ "$member" = code-audit-frontend ]; then infix=''; sidecar=true; else infix=".$member"; sidecar=false; fi
  path="$REPO/.gaia/local/audit/${digest}${infix}.ok"
  mkdir -p "$REPO/.gaia/local/audit"
  printf '{"version":"1.4.0","schema":3,"member":"%s","provenance":"earned","digest":"%s","tree":"%s","sha":"%s","audited_at":"2026-01-01T00:00:00Z","sidecar":%s}\n' \
    "$member" "$digest" "$tree" "$sha" "$sidecar" > "$path"
  printf '%s\n' "$path"
}

# mgf_status_success: make HEAD carry a GAIA-Audit success whose description
# the gate's commit-status signal accepts for the current frontend digest (or
# for <digest> when given).
mgf_status_success() {
  local description
  description="1.4.0 ${1:-$(mgf_member_digest code-audit-frontend)} $(git -C "$REPO" rev-parse 'HEAD^{tree}')"
  jq -n -c --arg description "$description" '[{context: "GAIA-Audit", state: "success", description: $description}]' \
    > "$MGF_STUB_DIRECTORY/statuses.json"
}

# mgf_run_merge [command] [hook]: drive the gate from REPO with a Bash payload,
# stdout and stderr captured separately (needs bats >= 1.5.0).
mgf_run_merge() {
  local command="${1:-gh pr merge 12 --squash}" hook="${2:-$MGF_HOOK}" payload
  payload="$(jq -n -c --arg command "$command" '{tool_name: "Bash", tool_input: {command: $command}}')"
  # shellcheck disable=SC2016 # the inner bash expands its own positionals
  run --separate-stderr bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$REPO" "$payload" "$hook"
}

# mgf_post_lines: every status POST the stub saw, one per line. A POST is any
# call on `statuses/<sha>`: gh api posts when given `-f` fields, with or
# without `-X POST`, while the read the gate makes goes to
# `commits/<sha>/statuses`.
mgf_post_lines() {
  grep -E -- '(^| )repos/[^ ]+/statuses/[0-9a-f]{40}( |$)' "$MGF_GH_LOG" || true
}

# mgf_post_count: how many status POSTs the stub saw.
mgf_post_count() {
  mgf_post_lines | grep -c . || true
}

# mgf_scratch_hook <perl-substitution>: a copy of the gate with one source
# mutation applied, beside links to the real libraries and scripts it loads by
# its own location, so a mutant runs exactly as the real hook would. Prints the
# copy's path; fails when the substitution changed nothing.
mgf_scratch_hook() {
  local scratch="$BATS_TEST_TMPDIR/scratch-$RANDOM" source changed=0
  mkdir -p "$scratch/.claude/hooks"
  ln -s "$MGF_LIBRARY_DIRECTORY" "$scratch/.claude/hooks/lib"
  ln -s "$MGF_REPO_ROOT/.gaia" "$scratch/.gaia"
  # The hook and its pr-merge-audit-check-*.sh siblings are one program: carry
  # them all and apply the substitution wherever its text now lives.
  for source in "$MGF_HOOK" "${MGF_HOOK%.sh}"-*.sh; do
    [ -f "$source" ] || continue
    perl -0pe "$1" "$source" > "$scratch/.claude/hooks/${source##*/}"
    cmp -s "$scratch/.claude/hooks/${source##*/}" "$source" || changed=1
  done
  if [ "$changed" -eq 0 ]; then
    printf 'mutation left the hook unchanged: %s\n' "$1" >&2
    return 1
  fi
  printf '%s\n' "$scratch/.claude/hooks/pr-merge-audit-check.sh"
}
