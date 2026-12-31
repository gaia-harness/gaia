#!/usr/bin/env bats

# The /gaia-wiki nudge: the statusline's slot-7 segment, and the refresher
# (.gaia/scripts/check-updates.sh) that writes `wikiDriftCount` from the
# committed CLI's `wiki state --json` `drift_count`.
#
# Two fixture shapes:
#   - STATUSLINE_FIXTURE: a statusline-only main checkout (no refresher script, so a render
#     never fires a background refresh) fed hand-written cache JSON.
#   - REPOSITORY_FIXTURE: a real git repository with a bare origin, `wiki/.state.json`, the
#     real refresher and statusline, and a `gaia` wrapper that answers the
#     refresher's non-wiki subcommands with inert stubs and hands `wiki` to the
#     real committed bundle, so drift_count and the land are the shipped code.
#
# Run under bash 5 (see .claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/statusline/wiki-nudge.bats < /dev/null

setup() {
  REPO_ROOT=$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)
  # shellcheck source=.gaia/tests/helpers/path.sh
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  command -v jq >/dev/null 2>&1 || skip "jq required"
  command -v node >/dev/null 2>&1 || skip "node required"

  STATUSLINE_SOURCE="$REPO_ROOT/.gaia/statusline/gaia-statusline.sh"
  STATUSLINE_RIGHT_SOURCE="$REPO_ROOT/.gaia/statusline/gaia-statusline-right.sh"
  CHECK_UPDATES_SOURCE="$REPO_ROOT/.gaia/scripts/check-updates.sh"
  MAIN_ROOT_LIBRARY_SOURCE="$REPO_ROOT/.gaia/scripts/main-root-lib.sh"
  REAL_GAIA="$REPO_ROOT/.gaia/cli/gaia"
  [ -x "$REAL_GAIA" ] || skip "committed gaia bundle missing"

  TEMPORARY_HOME=$(mktemp -d -t gaia-wiki-nudge-home-XXXXXX)

  STUB_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$STUB_BIN"
  GH_LOG="$BATS_TEST_TMPDIR/gh.log"
  GH_MERGED_MARKER="$BATS_TEST_TMPDIR/gh-merged"
  ORIGIN_DIRECTORY="$BATS_TEST_TMPDIR/origin.git"
  : > "$GH_LOG"
  export GH_LOG GH_MERGED_MARKER ORIGIN_DIRECTORY
  write_stub_gh "$STUB_BIN/gh"
  export PATH="$STUB_BIN:$PATH"
}

teardown() {
  [ -n "${STATUSLINE_FIXTURE:-}" ] && rm -rf "$STATUSLINE_FIXTURE" || true
  [ -n "${REPOSITORY_FIXTURE:-}" ] && rm -rf "$REPOSITORY_FIXTURE" "${REPOSITORY_FIXTURE}-wt" || true
  [ -n "${TEMPORARY_HOME:-}" ] && rm -rf "$TEMPORARY_HOME" || true
  return 0
}

# `gh` stub: `release list` answers gaiaLatest; `pr merge` fast-forwards the
# bare origin's main to the current branch unless MOCK_GH_MERGE=defer (auto-merge
# queued, PR still open); `pr view` reports MERGED only after a merge, and answers
# the stamp precondition query with the branch's own file list, head, and base.
write_stub_gh() {
  export GAIA_TEST_REPO_ROOT="$REPO_ROOT"
  cat > "$1" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$GH_LOG"
case "$1" in
  release) printf 'v0.0.0\n' ;;
  pr)
    case "$2" in
      create) printf 'https://github.com/example/repo/pull/7\n' ;;
      merge)
        [ "${MOCK_GH_MERGE:-merge}" = "defer" ] && exit 0
        branch=$(git rev-parse --abbrev-ref HEAD)
        git --git-dir="$ORIGIN_DIRECTORY" update-ref refs/heads/main "refs/heads/$branch"
        : > "$GH_MERGED_MARKER"
        ;;
      view)
        case "$*" in
          *headRefName,headRefOid,baseRefName,body*)
            head=$(git rev-parse HEAD)
            branch=$(git rev-parse --abbrev-ref HEAD)
            # The gate reads the local review record, never the body alone: plant a
            # complete one (no findings) for this branch under the main checkout.
            main_root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
            record=$(. "$GAIA_TEST_REPO_ROOT/.gaia/scripts/pr-body-sections-lib.sh"; . "$GAIA_TEST_REPO_ROOT/.claude/hooks/lib/pr-review-verdict.sh"
              r=$(jq -n -c --arg head "$head" '{pr: 7, reviewed_head: $head, spec: "present", outcome: "ran", findings: []}')
              jq -c --arg digest "$(pr_review_findings_digest "$r")" '.findings_sha256 = $digest' <<<"$r")
            mkdir -p "$main_root/.gaia/local/runs/$branch"
            printf '%s\n' "$record" > "$main_root/.gaia/local/runs/$branch/pr-review.json"
            body=$(. "$GAIA_TEST_REPO_ROOT/.gaia/scripts/pr-body-sections-lib.sh"; . "$GAIA_TEST_REPO_ROOT/.claude/hooks/lib/pr-review-verdict.sh"; pr_review_render_section "$record")
            jq -n --arg branch "$branch" --arg head "$head" --arg body "$body" \
              '{headRefName: $branch, headRefOid: $head, baseRefName: "main", body: $body}'
            exit 0
            ;;
          *files,headRefOid,baseRefName*)
            files=$(git diff --name-only main...HEAD | jq -R '{path: .}' | jq -s .)
            jq -n --argjson files "$files" --arg head "$(git rev-parse HEAD)" \
              '{baseRefName: "main", files: $files, headRefOid: $head}'
            exit 0
            ;;
        esac
        if [ -f "$GH_MERGED_MARKER" ]; then printf 'MERGED\n'; else printf 'OPEN\n'; fi
        ;;
    esac
    ;;
  api) exit 0 ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$1"
}

# ---------- statusline-only fixture ----------

make_statusline_fixture() {
  STATUSLINE_FIXTURE=$(mktemp -d "$BATS_TEST_TMPDIR/gaia-wiki-nudge-sl-XXXXXX")
  git -C "$STATUSLINE_FIXTURE" init --quiet --initial-branch=main
  git -C "$STATUSLINE_FIXTURE" config user.email "test@example.com"
  git -C "$STATUSLINE_FIXTURE" config user.name "Test"
  git -C "$STATUSLINE_FIXTURE" config commit.gpgsign false
  mkdir -p "$STATUSLINE_FIXTURE/.gaia/statusline" "$STATUSLINE_FIXTURE/.gaia/local/cache/shared"
  cp "$STATUSLINE_SOURCE" "$STATUSLINE_FIXTURE/.gaia/statusline/gaia-statusline.sh"
  cp "$STATUSLINE_RIGHT_SOURCE" "$STATUSLINE_FIXTURE/.gaia/statusline/gaia-statusline-right.sh"
  echo "x" > "$STATUSLINE_FIXTURE/README.md"
  git -C "$STATUSLINE_FIXTURE" add -A
  git -C "$STATUSLINE_FIXTURE" commit --quiet -m "init"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$STATUSLINE_FIXTURE/.gaia/local/setup-state.json"
}

# Render <script> with a payload whose current_dir is <directory>. Sets $output,
# $status, and $plain (ANSI stripped). COLUMNS=400 keeps every nudge Large.
render_statusline() {
  local script="$1" directory="$2" columns="${3:-400}" json
  json=$(jq -n --arg current_directory "$directory" '{workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Test"}, context_window: {used_percentage: 10}}')
  run env HOME="$TEMPORARY_HOME" COLUMNS="$columns" bash -c "printf '%s' '$json' | bash '$script'"
  plain=$(printf '%s' "$output" | sed 's/\x1b\[[0-9;]*m//g')
}

render_with_cache() {
  printf '%s' "$1" > "$STATUSLINE_FIXTURE/.gaia/local/cache/shared/update-check.json"
  render_statusline "$STATUSLINE_FIXTURE/.gaia/statusline/gaia-statusline.sh" "$STATUSLINE_FIXTURE"
}

# ---------- repository fixture ----------

# The wrapper answers every subcommand check-updates.sh calls other than
# `wiki` with an inert stub. `wiki` goes to the real bundle unless
# MOCK_WIKI_EXIT (exit non-zero) or MOCK_WIKI_OUTPUT (print that text) is set.
write_gaia_wrapper() {
  cat > "$1" <<EOF
#!/usr/bin/env bash
case "\$1" in
  update-deps)
    output_path=""
    while [ "\$#" -gt 0 ]; do
      case "\$1" in
        --emit-updates) output_path="\$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    [ -n "\$output_path" ] && printf '{"actionable_count":0}' > "\$output_path"
    exit 0
    ;;
  codify-tally)
    printf '{"candidate_count":0,"unclassified":null,"gh_ok":true,"window_days":90}'
    exit 0
    ;;
  residue-tally)
    printf '{"gh_ok":false,"aged_candidate_count":0}'
    exit 0
    ;;
  wiki)
    [ -n "\${MOCK_WIKI_EXIT:-}" ] && exit 1
    if [ -n "\${MOCK_WIKI_OUTPUT+set}" ]; then
      printf '%s' "\$MOCK_WIKI_OUTPUT"
      exit 0
    fi
    exec "$REAL_GAIA" "\$@"
    ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$1"
}

# One non-bookkeeping empty commit.
add_commit() {
  git -C "$REPOSITORY_FIXTURE" commit --allow-empty --quiet -m "$1"
}

# The bookkeeping subject the drift count must not include: the landing
# commit as `gaia wiki chain commit` writes it, and as its squash lands on main.
add_bookkeeping_commits() {
  add_commit "wiki: 2026-10-15 05:32 UTC"
  add_commit "wiki: 2026-10-15 05:32 UTC (#12)"
}

# Write wiki/.state.json naming <sha> (full) and <evaluated_at>.
write_state() {
  mkdir -p "$REPOSITORY_FIXTURE/wiki"
  jq -n --arg sha "$1" --arg evaluated_at "${2:-2026-01-01T00:00:00Z}" \
    '{last_evaluated_sha: $sha, last_evaluated_at: $evaluated_at}' > "$REPOSITORY_FIXTURE/wiki/.state.json"
}

# make_repo [--no-state]: a committed main checkout with a bare origin, the
# real refresher, statusline, and resolver, the gaia wrapper, an inert
# resolve-audit-members.sh, and (unless --no-state) a state file naming the
# initial commit. Leaves HEAD on main with a clean tree.
make_repo() {
  REPOSITORY_FIXTURE=$(mktemp -d -t gaia-wiki-nudge-fix-XXXXXX)
  git init --quiet --bare "$ORIGIN_DIRECTORY"
  git -C "$REPOSITORY_FIXTURE" init --quiet --initial-branch=main
  git -C "$REPOSITORY_FIXTURE" config user.email "test@example.com"
  git -C "$REPOSITORY_FIXTURE" config user.name "Test"
  git -C "$REPOSITORY_FIXTURE" config commit.gpgsign false
  printf '.gaia/local/\n.claude/skills/\n' >> "$REPOSITORY_FIXTURE/.git/info/exclude"
  mkdir -p "$REPOSITORY_FIXTURE/.gaia/scripts" "$REPOSITORY_FIXTURE/.gaia/statusline" "$REPOSITORY_FIXTURE/.gaia/cli" "$REPOSITORY_FIXTURE/.gaia/local/cache/shared" "$REPOSITORY_FIXTURE/wiki"
  cp "$CHECK_UPDATES_SOURCE" "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  cp "$REPO_ROOT/.gaia/scripts/exclusive-lock-lib.sh" "$REPOSITORY_FIXTURE/.gaia/scripts/exclusive-lock-lib.sh"
  cp "$MAIN_ROOT_LIBRARY_SOURCE" "$REPOSITORY_FIXTURE/.gaia/scripts/main-root-lib.sh"
  mkdir -p "$REPOSITORY_FIXTURE/.claude/hooks/lib"
  cp "$REPO_ROOT/.claude/hooks/lib/pr-review-verdict.sh" "$REPOSITORY_FIXTURE/.claude/hooks/lib/pr-review-verdict.sh"
  for review_gate_file in pr-review-gate.sh audit-loop-state-lib.sh branch-name-lib.sh audit-key-lib.sh branch-authorship-lib.sh pr-body-sections-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$review_gate_file" "$REPOSITORY_FIXTURE/.gaia/scripts/$review_gate_file"
  done
  cp "$STATUSLINE_SOURCE" "$REPOSITORY_FIXTURE/.gaia/statusline/gaia-statusline.sh"
  cp "$STATUSLINE_RIGHT_SOURCE" "$REPOSITORY_FIXTURE/.gaia/statusline/gaia-statusline-right.sh"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$REPOSITORY_FIXTURE/.gaia/scripts/resolve-audit-members.sh"
  # A repository where GitHub offers required checks, so `chain finish` reads no CI.
  printf '#!/usr/bin/env bash\necho NOT_NEEDED\nexit 0\n' > "$REPOSITORY_FIXTURE/.gaia/scripts/pr-wait-merge.sh"
  # Not executable on purpose: the statusline fires its refresher only when
  # `-x`, and a render-spawned background run would race the explicit
  # `refresh` calls that sequence each test (the tests run it via `bash`).
  chmod -x "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  chmod +x "$REPOSITORY_FIXTURE/.gaia/scripts/resolve-audit-members.sh"
  write_gaia_wrapper "$REPOSITORY_FIXTURE/.gaia/cli/gaia"
  printf '1.0.0\n' > "$REPOSITORY_FIXTURE/.gaia/VERSION"
  printf 'seed\n' > "$REPOSITORY_FIXTURE/wiki/index.md"
  git -C "$REPOSITORY_FIXTURE" add -A
  git -C "$REPOSITORY_FIXTURE" commit --quiet -m "chore: initial"
  if [ "${1:-}" != "--no-state" ]; then
    write_state "$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)"
    git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
    git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  fi
  git -C "$REPOSITORY_FIXTURE" remote add origin "$ORIGIN_DIRECTORY"
  git -C "$REPOSITORY_FIXTURE" push --quiet origin main
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$REPOSITORY_FIXTURE/.gaia/local/setup-state.json"
  REPOSITORY_FIXTURE=$(cd "$REPOSITORY_FIXTURE" && pwd -P)
}

# add_drift <commit_count>: commit_count non-bookkeeping commits, with the bookkeeping subjects
# interleaved so a count that failed to filter them would overshoot.
add_drift() {
  local commit_count="$1" i
  for ((i = 1; i <= commit_count; i++)); do
    add_commit "feat: change $i"
    [ "$i" -eq 3 ] && add_bookkeeping_commits
  done
  return 0
}

# Run the refresher in <directory> (default REPOSITORY_FIXTURE) against a stale cache.
refresh() {
  local directory="${1:-$REPOSITORY_FIXTURE}" cache="$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json"
  if [ -f "$cache" ]; then
    jq '.checkedAt = 0' "$cache" > "$cache.tmp" && mv "$cache.tmp" "$cache"
  fi
  run env HOME="$TEMPORARY_HOME" bash "$directory/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
}

cached_wiki_count() {
  jq -r '.wikiDriftCount' "$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json"
}

cli_drift_count() {
  (cd "${1:-$REPOSITORY_FIXTURE}" && "$REAL_GAIA" wiki state --json | jq -r '.drift_count')
}

render_fix() {
  render_statusline "$REPOSITORY_FIXTURE/.gaia/statusline/gaia-statusline.sh" "${1:-$REPOSITORY_FIXTURE}"
}

# Fails (return 1) when the render names the wiki nudge.
assert_no_wiki_nudge() {
  grep -qF -- "/gaia-wiki" <<<"$plain" && return 1
  grep -qF -- "🧠" <<<"$plain" && return 1
  return 0
}

assert_wiki_nudge() {
  grep -qF -- "🧠 /gaia-wiki ($1 commits)" <<<"$plain"
}

# The icon form only exists at a width too narrow for any text form: with the
# 11-column left side, 24 columns leaves the lone nudge room for `🧠 <count>`
# and nothing wider.
render_fix_narrow() {
  render_statusline "$REPOSITORY_FIXTURE/.gaia/statusline/gaia-statusline.sh" "$REPOSITORY_FIXTURE" 24
}

assert_wiki_icon() {
  grep -qF -- "🧠 $1" <<<"$plain"
}

# Run the real CLI's chain landing in <directory>: begin, one commit of the
# staged wiki change, then finish, stopping at the first non-zero exit. <mode>
# `isolated` first cuts the branch `branch-name-lib.sh name wiki` mints, the way
# /gaia-wiki's isolation step does on main; empty runs on the branch already
# checked out, where finish opens no PR.
run_chain_landing() {
  local directory="$1" mode="${2:-}"
  run env HOME="$TEMPORARY_HOME" \
    bash -c '
      set -e
      cd "$1"
      if [ "$3" = isolated ]; then
        git checkout --quiet -b "$(bash "$4" name wiki)"
      fi
      "$2" wiki chain begin
      "$2" wiki chain commit
      "$2" wiki chain finish
    ' _ "$directory" "$REAL_GAIA" "$mode" "$REPO_ROOT/.gaia/scripts/branch-name-lib.sh"
}

# Stage the change a sync makes: state advanced to the current HEAD.
stage_state_advance() {
  local directory="$1"
  jq -n --arg sha "$(git -C "$directory" rev-parse HEAD)" \
    '{last_evaluated_sha: $sha, last_evaluated_at: "2026-02-01T00:00:00Z"}' > "$directory/wiki/.state.json"
}

# ---------- UAT-005: the count and the threshold ----------

@test "wiki drift count and threshold with the real refresher" {
  make_repo
  echo "case: the cached count is a number even when the nudge is not showing"
  refresh
  jq -e '.wikiDriftCount | type == "number"' "$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json" >/dev/null
  [ "$(cached_wiki_count)" = "0" ]
  echo "case: 19 non-bookkeeping commits behind: wikiDriftCount is 19 and no nudge renders"
  add_drift 19
  [ "$(git -C "$REPOSITORY_FIXTURE" log --format=%s | grep -c '^wiki: ')" -ge 3 ]
  refresh
  [ "$(cached_wiki_count)" = "19" ]
  render_fix
  assert_no_wiki_nudge
  echo "case: 20 non-bookkeeping commits behind: the nudge renders and the CLI agrees"
  add_commit "feat: change 20"
  refresh
  [ "$(cached_wiki_count)" = "20" ]
  [ "$(cli_drift_count)" = "20" ]
  render_fix
  assert_wiki_nudge 20
  render_fix_narrow
  assert_wiki_icon 20
}

# ---------- render-only threshold ----------

@test "the render threshold and absent-input cases" {
  echo "case: the threshold boundary: 19 renders nothing, 20 renders the segment"
  make_statusline_fixture
  render_with_cache '{"wikiDriftCount":19}'
  [ "$status" -eq 0 ]
  assert_no_wiki_nudge

  render_with_cache '{"wikiDriftCount":20}'
  [ "$status" -eq 0 ]
  assert_wiki_nudge 20
  echo "case: 0, an absent field, an empty string, and a non-numeric value each render no segment"
  make_statusline_fixture
  for cache in '{"wikiDriftCount":0}' '{}' '{"wikiDriftCount":""}' '{"wikiDriftCount":"abc"}' '{"wikiDriftCount":-30}'; do
    render_with_cache "$cache"
    [ "$status" -eq 0 ]
    assert_no_wiki_nudge || return 1
  done
  true
  echo "case: a missing cache file and an unavailable jq each render no segment"
  make_statusline_fixture
  rm -f "$STATUSLINE_FIXTURE/.gaia/local/cache/shared/update-check.json"
  render_statusline "$STATUSLINE_FIXTURE/.gaia/statusline/gaia-statusline.sh" "$STATUSLINE_FIXTURE"
  [ "$status" -eq 0 ]
  assert_no_wiki_nudge || return 1

  printf '{"wikiDriftCount":40}' > "$STATUSLINE_FIXTURE/.gaia/local/cache/shared/update-check.json"
  json=$(jq -n --arg current_directory "$STATUSLINE_FIXTURE" '{workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Test"}, context_window: {used_percentage: 10}}')
  run env HOME="$TEMPORARY_HOME" PATH="$(path_shim_without jq)" bash -c "printf '%s' '$json' | bash '$STATUSLINE_FIXTURE/.gaia/statusline/gaia-statusline.sh'"
  [ "$status" -eq 0 ]
  grep -qF -- "gaia-wiki" <<<"$output" && return 1
  true
}

@test "the wiki nudge's slot and color" {
  echo "case: the nudge sits in the lowest-priority slot, after /gaia-residue"
  make_statusline_fixture
  render_with_cache '{"gaiaHasUpdate":true,"gaiaLatest":"9.9.9","outdatedCount":3,"residueCandidateCount":5,"wikiDriftCount":22}'
  [ "$status" -eq 0 ]
  order=$(grep -oE ' /(update|gaia)-[a-z0-9-]*' <<<"$plain" | sed 's/^ //')
  expected=$(printf '%s\n' "/update-gaia" "/update-deps" "/gaia-residue" "/gaia-wiki")
  [ "$order" = "$expected" ]
  echo "case: the nudge color is its own: 01;96 appears on the wiki segment and nowhere else"
  make_statusline_fixture
  render_with_cache '{"gaiaHasUpdate":true,"gaiaLatest":"9.9.9","outdatedCount":3,"residueCandidateCount":5,"wikiDriftCount":22}'
  [ "$status" -eq 0 ]
  grep -qF -- $'\033[01;96m🧠 /gaia-wiki (22 commits)\033[00m' <<<"$output"
  [ "$(grep -oF -- $'\033[01;96m' <<<"$output" | wc -l | tr -d ' ')" -eq 1 ]
}

# ---------- suppression ----------

@test "no wiki nudge while worktree, setup incomplete, or mid-init" {
  make_repo
  add_drift 25
  refresh
  [ "$(cached_wiki_count)" = "25" ]
  render_fix
  assert_wiki_nudge 25

  echo "case: no wiki nudge renders from a linked worktree of the fixture"
  git -C "$REPOSITORY_FIXTURE" worktree add --quiet "${REPOSITORY_FIXTURE}-wt" -b feature
  render_fix "${REPOSITORY_FIXTURE}-wt"
  [ "$status" -eq 0 ]
  assert_no_wiki_nudge || return 1

  echo "case: no wiki nudge renders while setup-state.json lacks completed_at"
  render_fix
  assert_wiki_nudge 25
  printf '{}' > "$REPOSITORY_FIXTURE/.gaia/local/setup-state.json"
  render_fix
  [ "$status" -eq 0 ]
  grep -qF -- "⚙️ /setup-gaia" <<<"$plain"
  assert_no_wiki_nudge || return 1

  echo "case: no wiki nudge renders while .claude/skills/gaia-init/SKILL.md exists"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$REPOSITORY_FIXTURE/.gaia/local/setup-state.json"
  render_fix
  assert_wiki_nudge 25
  mkdir -p "$REPOSITORY_FIXTURE/.claude/skills/gaia-init"
  : > "$REPOSITORY_FIXTURE/.claude/skills/gaia-init/SKILL.md"
  render_fix
  [ "$status" -eq 0 ]
  assert_no_wiki_nudge
}

# ---------- UAT-006: clearing ----------

@test "the cached count clears or holds by cache TTL and state file" {
  make_repo
  add_drift 20
  refresh
  render_fix
  assert_wiki_nudge 20

  echo "case: invalidating the cache without advancing the state file keeps the nudge"
  refresh
  [ "$(cached_wiki_count)" = "20" ]
  render_fix
  assert_wiki_nudge 20

  echo "case: a fresh cache whose wiki state is unchanged is held by the TTL"
  local cache="$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json"
  jq '.wikiDriftCount = 99' "$cache" > "$cache.tmp" && mv "$cache.tmp" "$cache"
  refresh_within_ttl
  [ "$(cached_wiki_count)" = "99" ]
  refresh
  [ "$(cached_wiki_count)" = "20" ]

  # The state file can advance by any route (a hand `git pull`, a merge
  # cleanup), none of which touches the cache, so the gate itself must notice.
  echo "case: a state file advanced under a fresh cache clears the nudge with no invalidation"
  render_fix
  assert_wiki_nudge 20
  write_state "$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)"
  git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
  git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  refresh_within_ttl
  [ "$(cached_wiki_count)" -lt 20 ]
  render_fix
  assert_no_wiki_nudge || return 1

  echo "case: advancing the state file to HEAD and invalidating the cache clears the nudge"
  add_drift 20
  refresh
  render_fix
  assert_wiki_nudge 20
  write_state "$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)"
  git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
  git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  refresh
  [ "$(cached_wiki_count)" -lt 20 ]
  render_fix
  assert_no_wiki_nudge
}

# Run the refresher without staling the cache first, so the TTL gate decides.
refresh_within_ttl() {
  run env HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
}

# ---------- UAT-006 through a real chain landing ----------

# Seed the nudge at 20 and stage the state advance a sync makes.
seed_nudge_and_stage_sync() {
  add_drift 20
  refresh
  render_fix
  assert_wiki_nudge 20
  stage_state_advance "$REPOSITORY_FIXTURE"
}

# The git steps merge-cleanup.sh runs for a feature branch, in its order: back
# to main, delete the branch, fetch with prune, fast-forward.
run_lifecycle_cleanup() {
  local directory="$1" branch
  branch=$(git -C "$directory" rev-parse --abbrev-ref HEAD)
  git -C "$directory" checkout --quiet main
  git -C "$directory" branch --quiet -D "$branch"
  git -C "$directory" fetch --quiet --prune origin
  git -C "$directory" fetch --quiet origin +refs/heads/main:refs/remotes/origin/main
  git -C "$directory" merge --quiet --ff-only refs/remotes/origin/main
}

run_refresh_nudge() {
  run env HOME="$TEMPORARY_HOME" bash -c 'cd "$1" && "$2" wiki chain refresh-nudge' _ "$1" "$REAL_GAIA"
  [ "$status" -eq 0 ]
}

# No refresher run: the nudge must clear from refresh-nudge's write alone.
assert_nudge_cleared_without_refresher() {
  local directory="$1" landed_sha="$2"
  [ "$(cached_wiki_count)" -lt 20 ]
  render_fix
  assert_no_wiki_nudge || return 1
  render_fix_narrow
  assert_no_wiki_nudge || return 1
  [ "$(jq -r '.last_evaluated_sha' "$directory/wiki/.state.json")" = "$landed_sha" ]
}

@test "a wiki landing clears the nudge, from main, a feature branch and a queued merge" {
  make_repo
  echo "case: a chain landing on main stays on its branch, and cleanup plus refresh-nudge clears the nudge with no refresher run"
  seed_nudge_and_stage_sync
  landed_sha=$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)
  run_chain_landing "$REPOSITORY_FIXTURE" isolated
  [ "$status" -eq 0 ]
  grep -qF -- "auto-merge queued, merge not yet confirmed" <<<"$output"
  grep -qF -- "statuses/" "$GH_LOG"
  git -C "$REPOSITORY_FIXTURE" rev-parse --abbrev-ref HEAD | grep -qE '^wiki/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}$'
  [ "$(cached_wiki_count)" = "20" ]

  run_lifecycle_cleanup "$REPOSITORY_FIXTURE"
  git -C "$REPOSITORY_FIXTURE" log -1 --format=%s | grep -qE '^wiki: [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC$'
  run_refresh_nudge "$REPOSITORY_FIXTURE"
  grep -qF -- "chain refresh-nudge: wiki drift 0" <<<"$output"
  assert_nudge_cleared_without_refresher "$REPOSITORY_FIXTURE" "$landed_sha"

  echo "case: a queued landing whose merge has not landed leaves the cached count and the checkout on its branch"
  seed_nudge_and_stage_sync
  MOCK_GH_MERGE=defer run_chain_landing "$REPOSITORY_FIXTURE" isolated
  [ "$status" -eq 0 ]
  grep -qF -- "auto-merge queued, merge not yet confirmed" <<<"$output"
  [ "$(cached_wiki_count)" = "20" ]
  git -C "$REPOSITORY_FIXTURE" rev-parse --abbrev-ref HEAD | grep -qE '^wiki/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}$'
  [ "$(git -C "$ORIGIN_DIRECTORY" rev-parse main)" != "$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)" ]

  # The deferred landing left main's 20 drift commits unadvanced, so the
  # feature branch cut from main starts at drift 20.
  echo "case: a chain landing on a feature branch commits in place and refresh-nudge clears the nudge"
  git -C "$REPOSITORY_FIXTURE" checkout --quiet main
  git -C "$REPOSITORY_FIXTURE" checkout --quiet -b feature
  refresh
  render_fix
  assert_wiki_nudge 20
  stage_state_advance "$REPOSITORY_FIXTURE"
  landed_sha=$(git -C "$REPOSITORY_FIXTURE" rev-parse HEAD)
  run_chain_landing "$REPOSITORY_FIXTURE"
  [ "$status" -eq 0 ]
  grep -qE -- "chain commit: wiki: [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC" <<<"$output"
  git -C "$REPOSITORY_FIXTURE" log -1 --format=%s | grep -qE '^wiki: [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC$'
  run_refresh_nudge "$REPOSITORY_FIXTURE"
  assert_nudge_cleared_without_refresher "$REPOSITORY_FIXTURE" "$landed_sha"
}

# A protected-branch landing runs where its branch is checked out. `main` cannot be
# checked out in two trees, so the main checkout parks on `holding` and a linked
# worktree takes `main`. run_lifecycle_cleanup fast-forwards the worktree's
# `main`, not the main checkout, so refresh-nudge, which measures the main
# checkout, keeps the nudge until the main checkout itself catches up.
@test "refresh-nudge after a landing from a linked worktree measures the main checkout, clearing once it catches up" {
  make_repo
  add_drift 20
  git -C "$REPOSITORY_FIXTURE" checkout --quiet -b holding
  git -C "$REPOSITORY_FIXTURE" worktree add --quiet "${REPOSITORY_FIXTURE}-wt" main
  refresh
  render_fix
  assert_wiki_nudge 20

  stage_state_advance "${REPOSITORY_FIXTURE}-wt"
  landed_sha=$(git -C "${REPOSITORY_FIXTURE}-wt" rev-parse HEAD)
  run_chain_landing "${REPOSITORY_FIXTURE}-wt" isolated
  [ "$status" -eq 0 ]
  run_lifecycle_cleanup "${REPOSITORY_FIXTURE}-wt"
  [ "$(jq -r '.last_evaluated_sha' "${REPOSITORY_FIXTURE}-wt/wiki/.state.json")" = "$landed_sha" ]
  # The main checkout's own state file was not the one run_lifecycle_cleanup advanced.
  [ "$(jq -r '.last_evaluated_sha' "$REPOSITORY_FIXTURE/wiki/.state.json")" != "$landed_sha" ]

  run_refresh_nudge "${REPOSITORY_FIXTURE}-wt"
  [ "$(cached_wiki_count)" = "20" ]

  git -C "$REPOSITORY_FIXTURE" merge --quiet --ff-only main
  [ "$(jq -r '.last_evaluated_sha' "$REPOSITORY_FIXTURE/wiki/.state.json")" = "$landed_sha" ]
  run_refresh_nudge "$REPOSITORY_FIXTURE"
  assert_nudge_cleared_without_refresher "$REPOSITORY_FIXTURE" "$landed_sha"
}

# ---------- STATE_ROOT, not PROJECT_ROOT ----------

# The refresher copy inside a linked worktree must ask the main checkout. The
# worktree has advanced its own state (drift 0) while main still trails by 25,
# so only a main-rooted query reports 25.
build_trailing_main_and_current_worktree() {
  make_repo
  add_drift 25
  git -C "$REPOSITORY_FIXTURE" worktree add --quiet "${REPOSITORY_FIXTURE}-wt" -b feature
  stage_state_advance "${REPOSITORY_FIXTURE}-wt"
  git -C "${REPOSITORY_FIXTURE}-wt" add wiki/.state.json
  git -C "${REPOSITORY_FIXTURE}-wt" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  [ "$(cli_drift_count "${REPOSITORY_FIXTURE}-wt")" = "0" ]
  [ "$(cli_drift_count "$REPOSITORY_FIXTURE")" = "25" ]
}

@test "a refresher run from a linked worktree reports the main checkout's drift" {
  build_trailing_main_and_current_worktree
  run env HOME="$TEMPORARY_HOME" bash "${REPOSITORY_FIXTURE}-wt/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  [ "$(cached_wiki_count)" = "25" ]
}

# ---------- UAT-013 / UAT-014: every state shape yields a number ----------

assert_count_matches_cli() {
  local expected="$1"
  refresh
  jq -e 'has("wikiDriftCount")' "$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json" >/dev/null
  [ "$(cached_wiki_count)" = "$(cli_drift_count)" ]
  [ "$(cached_wiki_count)" = "$expected" ]
}

@test "no state file: the count is the whole history, written as a number" {
  make_repo --no-state
  add_drift 21
  # Initial commit plus 21 changes.
  assert_count_matches_cli 22
  render_fix
  assert_wiki_nudge 22
}

@test "an all-zero last_evaluated_sha counts the whole history, below the threshold here" {
  make_repo --no-state
  write_state 0000000000000000000000000000000000000000
  git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
  git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  add_drift 5
  assert_count_matches_cli 6
  render_fix
  assert_no_wiki_nudge
}

@test "a state file with no last_evaluated_sha counts the whole history" {
  make_repo --no-state
  printf '{}\n' > "$REPOSITORY_FIXTURE/wiki/.state.json"
  git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
  git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  add_drift 24
  assert_count_matches_cli 25
  render_fix
  assert_wiki_nudge 25
}

@test "an orphaned sha with a resolvable last_evaluated_at counts from the dated base" {
  make_repo --no-state
  # The early history is dated January; the 20 later commits are dated March.
  # The orphaned state's last_evaluated_at falls between, so the recovery base
  # is the last January commit and exactly the later commits count.
  GIT_AUTHOR_DATE="2026-01-15T00:00:00Z" GIT_COMMITTER_DATE="2026-01-15T00:00:00Z" add_commit "feat: early"
  write_state aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2026-02-01T00:00:00Z
  git -C "$REPOSITORY_FIXTURE" add wiki/.state.json
  GIT_AUTHOR_DATE="2026-01-16T00:00:00Z" GIT_COMMITTER_DATE="2026-01-16T00:00:00Z" \
    git -C "$REPOSITORY_FIXTURE" commit --quiet -m "wiki: 2026-10-15 05:32 UTC"
  for i in $(seq 1 20); do
    GIT_AUTHOR_DATE="2026-03-01T00:00:00Z" GIT_COMMITTER_DATE="2026-03-01T00:00:00Z" add_commit "feat: late $i"
  done
  assert_count_matches_cli 20
  render_fix
  assert_wiki_nudge 20
}

# ---------- refresher failure paths ----------

@test "refresher failure paths keep or default the cached count" {
  make_repo
  local cache="$REPOSITORY_FIXTURE/.gaia/local/cache/shared/update-check.json"
  echo "case: a failing wiki state call keeps the previous cached count"
  printf '{"checkedAt":0,"wikiDriftCount":30}' > "$cache"
  run env MOCK_WIKI_EXIT=1 HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  [ "$(cached_wiki_count)" = "30" ]

  echo "case: empty output, unparseable output, and a non-integer drift_count each keep the previous count"
  for wiki_state_output in '' 'not json' '{"drift_count":"many"}' '{"drift_count":-4}' '{"drift_count":null}' '{}'; do
    printf '{"checkedAt":0,"wikiDriftCount":30}' > "$cache"
    run env MOCK_WIKI_OUTPUT="$wiki_state_output" HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
    [ "$status" -eq 0 ]
    [ "$(cached_wiki_count)" = "30" ] || return 1
  done

  echo "case: with no prior cache and a failing binary, 0 is written rather than omitted"
  rm -f "$cache"
  run env MOCK_WIKI_EXIT=1 HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  jq -e 'has("wikiDriftCount")' "$cache" >/dev/null
  [ "$(cached_wiki_count)" = "0" ]

  echo "case: a non-numeric previous cached value is read as 0, never carried"
  printf '{"checkedAt":0,"wikiDriftCount":"abc"}' > "$cache"
  run env MOCK_WIKI_EXIT=1 HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  [ "$(cached_wiki_count)" = "0" ]

  echo "case: the no-jq printf fallback branch writes a wikiDriftCount key"
  rm -f "$cache"
  run env PATH="$(path_shim_without jq)" HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  grep -qE '"wikiDriftCount":[0-9]+' "$cache"

  echo "case: an absent gaia binary keeps the previous cached count"
  printf '{"checkedAt":0,"wikiDriftCount":30}' > "$cache"
  rm -f "$REPOSITORY_FIXTURE/.gaia/cli/gaia"
  run env HOME="$TEMPORARY_HOME" bash "$REPOSITORY_FIXTURE/.gaia/scripts/check-updates.sh"
  [ "$status" -eq 0 ]
  [ "$(cached_wiki_count)" = "30" ]
}

