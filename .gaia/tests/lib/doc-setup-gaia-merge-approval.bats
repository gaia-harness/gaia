#!/usr/bin/env bats
# The check in `.claude/skills/gaia/references/setup/merge-approval.md` that
# decides whether the approval setting may be changed from this checkout,
# extracted and run in a fixture repository with a stub `gh`.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../../.." && pwd)"
  REFERENCE="${REPO_ROOT}/.claude/skills/gaia/references/setup/merge-approval.md"
  ORIGIN="${BATS_TEST_TMPDIR}/origin.git"
  CHECKOUT="${BATS_TEST_TMPDIR}/checkout"
  BLOCK="$(awk '/^```bash$/ { inside = 1; text = ""; next }
    /^```$/ { if (inside && text ~ /main-only-lib/) printf "%s", text; inside = 0; next }
    inside { text = text $0 "\n" }' "$REFERENCE" | sed 's|<owner>/<repo>|acme/app|')"
  [ -n "$BLOCK" ] || {
    echo "the location check is absent from ${REFERENCE}" >&2
    return 1
  }
  mkdir -p "${BATS_TEST_TMPDIR}/bin"
  cat >"${BATS_TEST_TMPDIR}/bin/gh" <<'STUB'
#!/usr/bin/env bash
[ "$*" = 'api repos/acme/app --jq .default_branch' ] || exit 2
[ -z "${GH_FAILS:-}" ] || { printf '%s' '{"message":"Not Found","status":"404"}'; exit 1; }
echo trunk
STUB
  chmod +x "${BATS_TEST_TMPDIR}/bin/gh"
  export PATH="${BATS_TEST_TMPDIR}/bin:$PATH"
}

commit_all() {
  git -C "$1" add -A
  git -C "$1" -c user.name=Test -c user.email=test@example.com commit -q --allow-empty -m "$2"
}

make_checkout() {
  rm -rf "$ORIGIN" "$CHECKOUT" "${BATS_TEST_TMPDIR}/linked" "${BATS_TEST_TMPDIR}/teammate"
  git init -q --bare -b trunk "$ORIGIN"
  git init -q -b trunk "$CHECKOUT"
  mkdir -p "${CHECKOUT}/.gaia/scripts"
  cp "${REPO_ROOT}/.gaia/scripts/main-only-lib.sh" "${REPO_ROOT}/.gaia/scripts/main-root-lib.sh" "${CHECKOUT}/.gaia/scripts/"
  echo '{}' >"${CHECKOUT}/.gaia/project.json"
  commit_all "$CHECKOUT" first
  git -C "$CHECKOUT" remote add origin "$ORIGIN"
  git -C "$CHECKOUT" push -q origin trunk
}

@test "only a level default branch in the main checkout may change the setting (case table)" {
  local name expected tree
  while IFS='|' read -r name expected; do
    echo "case: $name"
    make_checkout
    tree="$CHECKOUT"
    unset GH_FAILS
    case "$name" in
      level) ;;
      other-branch) git -C "$CHECKOUT" switch -q -c feature ;;
      worktree)
        tree="${BATS_TEST_TMPDIR}/linked"
        git -C "$CHECKOUT" switch -q -c feature
        git -C "$CHECKOUT" worktree add -q "$tree" trunk
        ;;
      teammate-pushed)
        git clone -q "$ORIGIN" "${BATS_TEST_TMPDIR}/teammate"
        commit_all "${BATS_TEST_TMPDIR}/teammate" second
        git -C "${BATS_TEST_TMPDIR}/teammate" push -q origin trunk
        ;;
      unpushed-commit) commit_all "$CHECKOUT" local ;;
      edited-setting) echo '{"project_mode":"team"}' >"${CHECKOUT}/.gaia/project.json" ;;
      no-origin) git -C "$CHECKOUT" remote set-url origin "${BATS_TEST_TMPDIR}/absent" ;;
      github-silent) export GH_FAILS=1 ;;
    esac
    run bash -c 'cd "$1" && eval "$2" 2>/dev/null' _ "$tree" "$BLOCK"
    [ "${lines[${#lines[@]}-1]}" = "$expected" ] || { echo "got: $output"; return 1; }
  done <<'CASES'
level|READY trunk
other-branch|NOT_HERE
worktree|NOT_HERE
teammate-pushed|BEHIND
unpushed-commit|UNPUSHED trunk
edited-setting|UNPUSHED trunk
no-origin|UNREADABLE
github-silent|UNREADABLE
CASES
}
