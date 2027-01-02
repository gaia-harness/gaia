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
# fork query and the merge gate's record read
# all see one consistent pull request. `gh api` with `-X POST` succeeds and is
# only logged; `gh api repos/.../branches/<base>` answers with the tip of the
# sandbox's bare origin (the catch-up fixture) unless GH_STUB_BASE_TIP names one,
# and GH_STUB_FAIL_BRANCHES / GH_STUB_HANG_BRANCHES fail or hang only that
# endpoint; the rules of a branch answer that it has none, and
# mgf_on_a_free_plan makes them answer as GitHub does where it offers the
# repository no required checks; `gh api graphql`, the read of the default
# branch's .gaia/project.json, answers from the bare origin's own HEAD unless a
# case plants graphql-fails; any other `gh api` answers from the statuses file through the
# caller's `--jq`, as GitHub's list endpoint would.
#
# The directive below: `status` and `output` are set by bats' own `run`, which
# the linter cannot see in a `.sh` file.
# shellcheck disable=SC2154

# mgf_init: build REPO, a `feature` branch off a `main` base commit with a bare
# origin carrying `main`, with the label resolver and the libraries it loads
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
  seed_audit_path_classes "$REPO"
  git -C "$REPO" add .gaia/VERSION .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh README.md
  git -C "$REPO" commit --quiet -m "init"
  catchup_add_origin "$REPO" main --feature feature || return 1

  mkdir -p "$REPO/.gaia/scripts" "$REPO/.claude/hooks/lib"
  cp "$MGF_REPO_ROOT/.gaia/scripts/audit-key-lib.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_REPO_ROOT/.gaia/scripts/resolve-audit-members.sh" "$REPO/.gaia/scripts/"
  chmod +x "$REPO/.gaia/scripts/resolve-audit-members.sh"
  local library_file
  for library_file in audit-scope.sh audit-scope-wiki.sh audit-scope-owners.sh audit-machinery.sh audit-base-provenance.sh audit-branch-patch.sh audit-branch-patch-records.sh; do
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
  "pr checks")
    case " $* " in *" --required "*) echo "no required checks reported on the 'feature' branch" >&2; exit 1 ;; esac
    answer "$(cat "$stub_directory/checks.json")"
    exit 0
    ;;
  "pr ready")
    # The draft flip after a posted status; a case plants ready-fails to make
    # it refuse.
    [ ! -f "$stub_directory/ready-fails" ] || exit 1
    exit 0
    ;;
  "api graphql")
    [ ! -f "$stub_directory/graphql-fails" ] || { echo 'gh: HTTP 502' >&2; exit 1; }
    project_config='null'
    if project_text="$(git -C "$origin_directory" show HEAD:.gaia/project.json 2>/dev/null)"; then
      project_config="$(jq -n --arg text "$project_text" '{text: $text, isTruncated: false}')"
    fi
    answer "{\"data\":{\"repository\":{\"defaultBranchRef\":{\"name\":\"main\"},\"object\":$project_config}}}"
    exit 0
    ;;
  "api "*)
    case " $* " in
      *" -X POST "*) exit 0 ;;
      *"/rules/branches/"*)
        [ ! -f "$stub_directory/rules-hang" ] || { sleep 4242; exit 1; }
        [ ! -f "$stub_directory/rules-error" ] || { cat "$stub_directory/rules-error"; exit 1; }
        answer '[]'
        exit 0
        ;;
      *" repos/"*"/branches/"*)
        [ -z "${GH_STUB_HANG_BRANCHES:-}" ] || { sleep 4242; exit 1; }
        [ -z "${GH_STUB_FAIL_BRANCHES:-}" ] || { echo 'gh stub: branches lookup failed' >&2; exit 1; }
        # Branch protection, which the wait script reads from the same endpoint.
        case "$jq_expression" in .protection*) answer '{"protection":{"enabled":false}}'; exit 0 ;; esac
        [ -z "${GH_STUB_BASE_TIP:-}" ] || { printf '%s\n' "$GH_STUB_BASE_TIP"; exit 0; }
        all_arguments="$*"
        branch_name="${all_arguments##*/branches/}"
        branch_name="${branch_name%% *}"
        git -C "$origin_directory" rev-parse "refs/heads/$branch_name"
        exit $?
        ;;
      *"/contents/.github/workflows/tests.yml "*)
        cat "$stub_directory/tests.yml" 2>/dev/null || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
        exit 0
        ;;
      *" repos/{owner}/{repo} "* | *" repos/test-owner/test-repo "*)
        answer '{"full_name":"test-owner/test-repo","default_branch":"main"}'
        exit 0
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
# carries a complete `## PR review` section (no findings) for that HEAD;
# `headRefName` is the sandbox's branch, the key the review record is found by.
mgf_record() {
  local number="$1" cross="$2" title="$3" head base_branch="${CATCHUP_BASE_BRANCH:-main}" head_ref
  shift 3
  head="$(git -C "$REPO" rev-parse HEAD)"
  head_ref="$(git -C "$REPO" rev-parse --abbrev-ref HEAD)"
  printf '%s\n' "$@" | jq -R -s -c \
    --argjson number "$number" --argjson is_cross_repository "$cross" --arg title "$title" --arg head_object_id "$head" --arg base_branch "$base_branch" --arg head_ref "$head_ref" \
    '{number: $number, isCrossRepository: $is_cross_repository, title: $title, baseRefName: $base_branch, headRefOid: $head_object_id, headRefName: $head_ref,
      body: ("Summary.\n\n<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `" + $head_object_id[0:9] + "`.\n\nNo findings.\n<!-- gaia:pr-review:end -->"),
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
# checkout's protected store, in the shape .gaia/cli/src/audit/record.ts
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

# mgf_on_a_free_plan [<bucket>]: GitHub answers as it does for a private
# repository on its free plan, for the open pull request mgf_record made. With
# <bucket> the project has one of GAIA's CI jobs, in that state on the head;
# without it the project has none of them.
mgf_on_a_free_plan() {
  printf '%s' '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","documentation_url":"https://docs.github.com/rest/repos/rules#get-rules-for-a-branch","status":"403"}' \
    > "$MGF_STUB_DIRECTORY/rules-error"
  jq -c '. + {state: "OPEN", mergeable: "MERGEABLE"}' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/record.next"
  mv "$MGF_STUB_DIRECTORY/record.next" "$MGF_STUB_DIRECTORY/record.json"
  rm -f "$MGF_STUB_DIRECTORY/tests.yml"
  printf '[{"name":"Lint","bucket":"fail"}]\n' > "$MGF_STUB_DIRECTORY/checks.json"
  [ -n "${1:-}" ] || return 0
  printf '%s\n' 'on: pull_request' 'jobs:' '  one:' '    name: Vitest and Playwright' > "$MGF_STUB_DIRECTORY/tests.yml"
  printf '[{"name":"Vitest and Playwright","bucket":"%s"},{"name":"Lint","bucket":"fail"}]\n' "$1" > "$MGF_STUB_DIRECTORY/checks.json"
}

# mgf_status_success [<description>]: make HEAD carry a GAIA-Audit success; the
# gate reads only the state, so the description is free text.
mgf_status_success() {
  jq -n -c --arg description "${1:-cleared}" '[{context: "GAIA-Audit", state: "success", description: $description}]' \
    > "$MGF_STUB_DIRECTORY/statuses.json"
}

# mgf_run_merge [command] [hook]: drive the gate from REPO with a Bash payload
# (plus the fields of HOOK_AGENT, a JSON object, as a sub-agent's carries),
# stdout and stderr captured separately (needs bats >= 1.5.0).
mgf_run_merge() {
  local command="${1:-gh pr merge 12 --squash}" hook="${2:-$MGF_HOOK}" payload
  payload="$(jq -n -c --arg command "$command" --argjson agent "${HOOK_AGENT:-null}" '{tool_name: "Bash", tool_input: {command: $command}} + $agent')"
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
