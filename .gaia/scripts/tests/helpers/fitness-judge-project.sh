# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154 # the suites read these variables; bats sets its own
# The fixture project of the fitness-judge suites, and the build step they share.

fitness_judge_setup() {
  SCRIPTS_DIR="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  SCRIPT="$SCRIPTS_DIR/fitness-judge-input.sh"
  PROJECT="$BATS_TEST_TMPDIR/project"
  OUT="$BATS_TEST_TMPDIR/judge"
  REPORT="$BATS_TEST_TMPDIR/check.json"
  mkdir -p "$PROJECT"
  git -C "$PROJECT" init -q
}

entry() {
  # entry <path> <kind> <ownership> <path_scoped>
  printf '{"path":"%s","kinds":["%s"],"words":10,"lines":3,"model":"unresolved","ownership":"%s","path_scoped":%s}' "$1" "$2" "$3" "$4"
}

write_report() {
  printf '{"scope":"adopter","findings":[],"inventory":[%s]}\n' "$1" >"$REPORT"
}

build() {
  cd "$PROJECT" || return 1
  run bash "$SCRIPT" build --check "$REPORT" --out-dir "$OUT" "$@"
}

# small_project: two skills and a path-scoped rule, each a few lines, all
# tracked, one judge group.
small_project() {
  mkdir -p "$PROJECT/.claude/skills/a" "$PROJECT/.claude/skills/b" "$PROJECT/.claude/rules"
  printf -- '---\nname: a\ndescription: does a\n---\nfirst a\nsecond a\n' >"$PROJECT/.claude/skills/a/SKILL.md"
  printf 'first b\nsecond b\nthird b' >"$PROJECT/.claude/skills/b/SKILL.md"
  printf 'rule body\n' >"$PROJECT/.claude/rules/scoped.md"
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/skills/a/SKILL.md skill adopter false),$(entry .claude/skills/b/SKILL.md skill adopter false),$(entry .claude/rules/scoped.md rule adopter true)"
}
