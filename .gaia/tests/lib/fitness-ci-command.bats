#!/usr/bin/env bats
#
# Runs the fitness lint exactly as the `cli-tests` job in
# .github/workflows/cli-tests.yml runs it, against scratch copies of the
# tracked tree, and proves the job fails on a frontmatter defect or a harness
# file grown past the line-limit rules, and still fails when the pull request
# suppresses its own violation.
#
# The command line is read out of the workflow, not restated here, so an edit
# to the workflow is what this suite sees. Scratch trees come from the index
# (`git write-tree`), not HEAD, so a gate that stages before it runs bats grades
# the staged state.
#
# Assertion style: .claude/rules/bats-assertions.md.
#

# Any root skill that lints clean on its own.
SAMPLE_SKILL_NAME="file-tech-debt"
SAMPLE_SKILL=".claude/skills/$SAMPLE_SKILL_NAME/SKILL.md"

setup_file() {
  local repo_root tree
  repo_root="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  tree="$BATS_FILE_TMPDIR/base"
  mkdir -p "$tree"
  git -C "$repo_root" archive "$(git -C "$repo_root" write-tree)" | tar -x -C "$tree"
  git -C "$tree" init -q
  # The whole-tree commit leaves enough loose objects to start a detached
  # `git gc --auto`, and each test's `cp -R` in setup would race its repack.
  git -C "$tree" config gc.auto 0
  git -C "$tree" add -A
  git -C "$tree" -c user.email=bats@example.com -c user.name=bats -c commit.gpgsign=false commit -q -m base
  cp "$tree/.claude/gaia-fitness.json" "$BATS_FILE_TMPDIR/base-config.json"
  # The smallest tree the extracted CI line lints: one skill, the suppression
  # file, and the root CLAUDE.md (without it the line fails on its own for a
  # missing root, which would pass every red case vacuously). The line walks the
  # filesystem, so nothing else is read. The root CLAUDE.md names
  # `.claude/rules/`, and the line enforces dead paths, so that directory exists
  # too, empty; the frontmatter red twin would otherwise fail on it rather than
  # pass.
  minimal="$BATS_FILE_TMPDIR/minimal"
  mkdir -p "$minimal/.claude/rules"
  git -C "$repo_root" archive "$(git -C "$repo_root" write-tree)" -- CLAUDE.md "$SAMPLE_SKILL" .claude/gaia-fitness.json | tar -x -C "$minimal"
  git -C "$minimal" init -q
  git -C "$minimal" config gc.auto 0
  git -C "$minimal" add -A
  git -C "$minimal" -c user.email=bats@example.com -c user.name=bats -c commit.gpgsign=false commit -q -m base
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  WORKFLOW="$REPO_ROOT/.github/workflows/cli-tests.yml"
  BASE_CONFIG="$BATS_FILE_TMPDIR/base-config.json"
  TREE="$BATS_TEST_TMPDIR/tree"
  cp -R "$BATS_FILE_TMPDIR/minimal" "$TREE"
}

# full_tree: swap the scratch tree for a whole-index copy. The line-limit cases
# that scan the whole harness need it; the others lint the minimal tree.
full_tree() {
  rm -rf "$TREE"
  cp -R "$BATS_FILE_TMPDIR/base" "$TREE"
}

# ci_command_line <workflow>: the one line that starts the fitness check.
ci_command_line() {
  local matches count
  matches="$(grep -E '^[[:space:]]*\.gaia/cli/gaia fitness check ' "$1")" || return 1
  count="$(printf '%s\n' "$matches" | wc -l | tr -d ' ')"
  [ "$count" -eq 1 ] || return 1
  printf '%s\n' "$matches"
}

# ci_arguments <workflow>: the line's words after `.gaia/cli/gaia`, with the
# config value and the output redirect removed so the caller supplies them.
ci_arguments() {
  local line
  line="$(ci_command_line "$1")" || return 1
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%% > *}"
  line="${line% --config*}"
  line="${line#.gaia/cli/gaia }"
  printf '%s\n' "$line"
}

# run_ci_lint <workflow> <tree> <config> [<base>]: the committed bundle with
# the CI line's flags against <tree>, suppressions from <config>, and <base>
# (default HEAD, as CI off a pull request) as the line-limit base.
run_ci_lint() {
  local -a words
  read -r -a words <<<"$(ci_arguments "$1")"
  [ "${#words[@]}" -ge 1 ] || return 1
  "$REPO_ROOT/.gaia/cli/gaia" "${words[@]}" --root "$2" --config "$3" --base "${4:-HEAD}"
}

commit_tree() {
  git -C "$TREE" add -A
  git -C "$TREE" -c user.email=bats@example.com -c user.name=bats -c commit.gpgsign=false commit -q -m change
}

@test "the CI line is found once and enforces the frontmatter category and both line caps" {
  line="$(ci_command_line "$WORKFLOW")"
  for flag in '--scope all' '--fail-on error' '--enforce frontmatter' '--enforce authoring.skill.body.max-lines' '--enforce authoring.playbook.max-lines' '--base "$base"'; do
    grep -qF -- "$flag" <<<"$line" || return 1
  done
}

# bats test_tags=protected
@test "a skill name that gains the reserved word claude fails and names the rule" {
  sed -i.bak -E "s|^name: ${SAMPLE_SKILL_NAME}\$|name: claude-${SAMPLE_SKILL_NAME}|" "$TREE/$SAMPLE_SKILL"
  rm "$TREE/$SAMPLE_SKILL.bak"
  commit_tree
  run run_ci_lint "$WORKFLOW" "$TREE" "$BASE_CONFIG"
  [ "$status" -ne 0 ]
  grep -qF -- "frontmatter.skill.name.reserved-word" <<<"$output" || return 1
}

# bats test_tags=protected
@test "a pull request that suppresses its own violation still fails, because suppressions come from the base" {
  long="$(printf 'x%.0s' $(seq 1 1100))"
  sed -i.bak -E "s|^description: .*|description: ${long}|" "$TREE/$SAMPLE_SKILL"
  rm "$TREE/$SAMPLE_SKILL.bak"
  jq --arg path "$SAMPLE_SKILL" '.ignore += [{rule_id: "frontmatter.skill.description.max-length", path: $path, reason: "Suppressed by the change itself."}]' \
    "$TREE/.claude/gaia-fitness.json" >"$TREE/.claude/gaia-fitness.json.new"
  mv "$TREE/.claude/gaia-fitness.json.new" "$TREE/.claude/gaia-fitness.json"
  commit_tree
  run run_ci_lint "$WORKFLOW" "$TREE" "$BASE_CONFIG"
  [ "$status" -ne 0 ]
  grep -qF -- "frontmatter.skill.description.max-length" <<<"$output" || return 1
}

# bats test_tags=whole-tree,protected
@test "the line-limit gate warns on a harness script grown past 400 lines and fails one grown by more than a quarter" {
  full_tree
  script=".gaia/scripts/line-limit-probe.sh"
  seq 1 400 >"$TREE/$script"
  commit_tree
  base="$(git -C "$TREE" rev-parse HEAD)"

  seq 1 420 >"$TREE/$script"
  commit_tree
  run run_ci_lint "$WORKFLOW" "$TREE" "$BASE_CONFIG" "$base"
  [ "$status" -eq 0 ] || { echo "grown by under a quarter: status $status"; return 1; }
  jq -e --arg file "$script" '[.findings[] | select(.file == $file and .rule_id == "authoring.harness.max-lines" and .severity == "warning")] | length == 1' <<<"$output" >/dev/null \
    || { echo "grown by under a quarter: no max-lines warning for $script"; return 1; }

  seq 1 501 >"$TREE/$script"
  commit_tree
  run run_ci_lint "$WORKFLOW" "$TREE" "$BASE_CONFIG" "$base"
  [ "$status" -ne 0 ] || { echo "grown past a quarter: status $status"; return 1; }
  grep -qF -- "$script" <<<"$output" || { echo "grown past a quarter: output does not name $script"; return 1; }
  grep -qF -- "authoring.harness.growth" <<<"$output"
}

@test "the suppression file is release-excluded" {
  grep -qxF '.claude/gaia-fitness.json' "$REPO_ROOT/.gaia/release-exclude"
}
