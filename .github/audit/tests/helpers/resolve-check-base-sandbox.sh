#!/usr/bin/env bash
# The sandbox both resolve-check-base suites run the script in: a temporary git
# repository with one commit on `main` and HEAD on a `feature` branch, so the
# merge-base bound leaves the branch's own commits walkable. It has no `origin`
# remote, so the script's fallback is the bare local `main`.
# shellcheck disable=SC2034 # the suites read SCRIPT and CHECK

make_check_base_sandbox() {
  THIS_DIRECTORY="$BATS_TEST_DIRNAME"
  SCRIPT="$THIS_DIRECTORY/../resolve-check-base.sh"
  [ -x "$SCRIPT" ]

  CHECK="Vitest and Playwright"

  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX"

  git -C "$SANDBOX" init --quiet --initial-branch=main
  git -C "$SANDBOX" config user.email "test@example.com"
  git -C "$SANDBOX" config user.name "Test"
  git -C "$SANDBOX" config commit.gpgsign false

  # Base commit on main; the PR branch diverges from here.
  echo "# readme" > "$SANDBOX/README.md"
  git -C "$SANDBOX" add README.md
  git -C "$SANDBOX" commit --quiet -m "init"

  git -C "$SANDBOX" checkout --quiet -b feature
}

# Add a commit on the feature branch. $1 = file/commit marker.
add_commit() {
  local marker="$1"
  echo "$marker" > "$SANDBOX/${marker}.txt"
  git -C "$SANDBOX" add "${marker}.txt"
  git -C "$SANDBOX" commit --quiet -m "$marker"
}

sha_of() {
  git -C "$SANDBOX" rev-parse "$1"
}
