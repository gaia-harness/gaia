# shellcheck shell=bash
# Fixtures for the debt-backlog.sh hand-back suites. $SCRIPT and $BACKLOG are set
# by their setup, which also sources debt-backlog.sh beside this file.

# handback_repository: a main checkout on `main` tracking src/a.sh, and a `gh`
# stub that answers each issue's updated time from $ISSUE_UPDATED_AT.
handback_repository() {
  REPOSITORY="$BATS_TEST_TMPDIR/repository"
  git init -q -b main "$REPOSITORY"
  mkdir -p "$REPOSITORY/src" "$BATS_TEST_TMPDIR/bin"
  printf 'first\n' >"$REPOSITORY/src/a.sh"
  commit_all
  # shellcheck disable=SC2016 # the stub expands it when it runs
  printf '#!/bin/sh\nprintf "%%s\\n" "$ISSUE_UPDATED_AT"\n' >"$BATS_TEST_TMPDIR/bin/gh"
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  export ISSUE_UPDATED_AT=2026-01-02T00:00:00Z
  # shellcheck disable=SC2034 # read by the suites
  RECORD="$REPOSITORY/.gaia/local/debt/handed-back/1.json"
}

commit_all() {
  git -C "$REPOSITORY" add src
  git -C "$REPOSITORY" -c user.name=t -c user.email=t@example.com commit -q -m change
}

# two_issues <updated-at of issue 1>: issue 1 cites src/a.sh, issue 2 is next.
two_issues() {
  write_backlog "$(issue 1 c/a src/a.sh | jq -c --arg at "$1" '. + {updatedAt: $at}')" \
    "$(issue 2 c/b src/b.sh | jq -c '. + {updatedAt: "2026-01-01T00:00:00Z"}')"
}

hand_back() {
  bash "$SCRIPT" --record-handback "$1" --backlog "$BACKLOG" --root "$REPOSITORY"
}

skipping() {
  run --separate-stderr bash "$SCRIPT" --backlog "$BACKLOG" --skip-handed-back --root "$REPOSITORY"
  [ "$status" -eq 0 ]
}
