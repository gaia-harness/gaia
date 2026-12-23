#!/usr/bin/env bats
# shellcheck disable=SC2016 # the gh stub source and the command text are literal, not expansions
# Flow test: a pull request job that ended with no progress records a give-up
# through the writer call the /gaia-next command names, and the next pick in
# the same session does not offer that pull request.
#
# The writer call is read from the command's no-progress bullet, its
# placeholders filled, and run against a throwaway git checkout. `gh` is a stub
# on PATH: `pr list` serves $GH_PRS and `pr view` serves $GH_PR_VIEW.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/gaia-next-give-up.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  # The session running bats exports its own entrypoint; this run is attended.
  unset CLAUDE_CODE_ENTRYPOINT
  export CLAUDE_CODE_SESSION_ID=0a1b2c3d-1111-4222-8333-444455556666
  NEXT="$REPO_ROOT/.gaia/scripts/gaia-next.sh"
  COMMAND_FILE="$REPO_ROOT/.claude/skills/gaia-next/SKILL.md"
  BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_TEST_TMPDIR/work/apps/web" "$BATS_TEST_TMPDIR/work/.notebook" "$BIN"
  # Physical, as the script resolves it: macOS links /var to /private/var.
  WORK="$(cd "$BATS_TEST_TMPDIR/work" && pwd -P)"
  cp "$REPO_ROOT/apps/web/gaia.package.json" "$WORK/apps/web/gaia.package.json"
  printf '.notebook\n.gaia/local\n' >"$WORK/.gitignore"
  printf '{"version":1,"items":[]}\n' >"$WORK/.notebook/catalog.json"
  export GH_PRS='41\tfeat/x\tabc1234\t2026-12-01T08:00:00Z\n'
  export GH_PR_VIEW='{"headRefOid":"abc1234","updatedAt":"2026-12-01T08:00:00Z"}'
  printf '%s\n' '#!/usr/bin/env bash' \
    'if [ "$1 $2" = "pr list" ]; then case "$*" in *--jq*) printf "%b" "$GH_PRS" ;; *) printf "[]" ;; esac; exit 0; fi' \
    'if [ "$1 $2" = "pr view" ]; then printf "%s" "$GH_PR_VIEW"; exit 0; fi' \
    'if [ "$1 $2" = "issue list" ]; then printf "[]"; exit 0; fi' \
    'exit 9' >"$BIN/gh"
  chmod +x "$BIN/gh"
  export PATH="$BIN:$PATH"
  git -C "$WORK" init -q -b main
  git -C "$WORK" config user.email next@example.invalid
  git -C "$WORK" config user.name next
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m base
  git -C "$WORK" branch feat/x
}

@test "a no-progress pull request ending records the give-up and the next pick in the session skips it" {
  # Before the ending, the pull request is offered.
  run --separate-stderr bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $stderr"; return 1; }
  [ "$(jq -c '{job, pr, branch}' <<<"$output")" = '{"job":"pr","pr":41,"branch":"feat/x"}' ] || { echo "$output"; return 1; }

  # The writer call, as the command's bullet names it, with its placeholders filled.
  local call
  call="$(grep -F 'gaia-next-give-up.sh' "$COMMAND_FILE" | head -n 1 | sed -n 's/.*`\(bash [^`]*gaia-next-give-up\.sh[^`]*\)`.*/\1/p')"
  [ -n "$call" ] || { echo "no writer call in the command"; return 1; }
  call="${call//<pr>/41}"
  call="${call//<branch>/feat/x}"
  call="${call//.gaia\/scripts\/gaia-next-give-up.sh/$REPO_ROOT/.gaia/scripts/gaia-next-give-up.sh}"
  run --separate-stderr bash -c "$call"' --root "$1"' _ "$WORK"
  [ "$status" -eq 0 ] || { echo "writer status $status: $stderr"; return 1; }

  # The next pick in the same session does not offer it.
  run --separate-stderr bash "$NEXT" pick --root "$WORK"
  [ "$status" -eq 0 ] || { echo "status $status: $stderr"; return 1; }
  [ "$(jq -r '[.pr // empty] | length' <<<"$output")" = 0 ] || { echo "$output"; return 1; }
  [ "$(jq -r '.skipped | map(select(.item == "pr #41")) | length' <<<"$output")" = 1 ] || { echo "$output"; return 1; }
}
