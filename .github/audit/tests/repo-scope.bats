#!/usr/bin/env bats

# Tests for .claude/hooks/lib/repo-scope.sh's command_targets_foreign_repo().
#
# The helper decides whether a `git`/`gh` command targets a SIBLING repo
# (return 0 = foreign, allow) versus the HOME repo (return 1 = enforce the
# main-push / audit guards). block-main-destructive-git.sh and
# pr-merge-audit-check.sh both source it.
#
# This suite lives under .github/audit/tests/ because that is the only
# directory the CI bats runner (audit-ci-tests.yml, check name
# "Audit CI Tests") executes, co-locating it keeps the helper under
# regression coverage.
#
# Each test sources the helper, then calls it from inside a `git init`'d HOME
# fixture so its cwd-based home-repo lookup resolves to that fixture. A second
# `git init`'d SIBLING fixture stands in for the foreign repo. The helper
# compares physically resolved roots, so the macOS /var → /private/var symlink
# under BATS_TEST_TMPDIR does not matter.
#

setup() {
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  REPO_ROOT="$( cd "$THIS_DIRECTORY/../../.." && pwd )"
  LIBRARY_FILE="$REPO_ROOT/.claude/hooks/lib/repo-scope.sh"
  [ -f "$LIBRARY_FILE" ] || skip "repo-scope.sh not found"
  # shellcheck source=/dev/null
  . "$LIBRARY_FILE"

  HOME_REPO="$BATS_TEST_TMPDIR/home"
  SIBLING_REPO="$BATS_TEST_TMPDIR/sibling"
  init_repo "$HOME_REPO"
  init_repo "$SIBLING_REPO"
}

init_repo() {
  local directory="$1"
  mkdir -p "$directory"
  git -C "$directory" init --quiet --initial-branch=main
  git -C "$directory" config user.email "test@example.com"
  git -C "$directory" config user.name "Test"
  git -C "$directory" config commit.gpgsign false
  echo "# readme" > "$directory/README.md"
  git -C "$directory" add README.md
  git -C "$directory" commit --quiet -m "init"
}

# Evaluate a command string as if issued from inside the HOME repo, so the
# helper's cwd-based home-repo lookup resolves to HOME_REPO.
in_home() {
  ( cd "$HOME_REPO" && command_targets_foreign_repo "$1" )
}

@test "sibling targets via git -C or cd are foreign (allow)" {
  echo "case: quoted git -C sibling push: foreign (allow)"
  run in_home "git -C \"$SIBLING_REPO\" push origin main"
  [ "$status" -eq 0 ]
  echo "case: quoted cd sibling && git push: foreign (allow)"
  run in_home "cd '$SIBLING_REPO' && git push origin main"
  [ "$status" -eq 0 ]
  echo "case: unquoted git -C sibling push: foreign (allow)"
  run in_home "git -C $SIBLING_REPO push origin main"
  [ "$status" -eq 0 ]
  add_worktree
  echo "case: git -C <sibling repository> from a linked worktree: foreign (allow)"
  run in_directory "$WORKTREE" "git -C \"$SIBLING_REPO\" push origin main"
  [ "$status" -eq 0 ]
}

# -----------------------------------------------------------------------------
# 4. Quoted `git -C "<home>"` resolves as HOME, quote-strip stays safe.
# -----------------------------------------------------------------------------

# bats test_tags=protected
@test "home targets by path or checkout are enforced" {
  echo "case: quoted git -C home push: home (enforce)"
  run in_home "git -C \"$HOME_REPO\" push origin main"
  [ "$status" -ne 0 ]
  echo "case: plain git push from home: home (enforce)"
  run in_home "git push origin main"
  [ "$status" -ne 0 ]
  add_worktree
  echo "case: git -C <main checkout> from a linked worktree: home (enforce)"
  run in_directory "$WORKTREE" "git -C \"$HOME_REPO\" push origin main"
  [ "$status" -ne 0 ]
  echo "case: git -C <linked worktree> from the main checkout: home (enforce)"
  run in_home "git -C $WORKTREE commit -m x"
  [ "$status" -ne 0 ]
  echo "case: cd <main checkout> && git push from a linked worktree: home (enforce)"
  run in_directory "$WORKTREE" "cd '$HOME_REPO' && git push origin main"
  [ "$status" -ne 0 ]
}

# -----------------------------------------------------------------------------
# 6. A literal `$CG` token is NOT a path. repo-scope.sh reads the raw command
#    string and never expands shell variables, so `git -C "$CG"` resolves the
#    target to the literal three characters `$CG`, the git lookup fails, and the
#    helper fails closed (return 1 = enforce). This is why the gaia-release
#    runbook inlines the literal absolute path into sibling pushes rather than
#    passing $CG/$WEB, a $VAR form would trip the home-repo main-push deny.
# -----------------------------------------------------------------------------

# bats test_tags=protected
@test "literal \$CG token (unexpandable variable): home (enforce)" {
  run in_home 'git -C "$CG" push origin main'
  [ "$status" -ne 0 ]
}

# -----------------------------------------------------------------------------
# 7. The home repository is a repository, not a directory. Two checkouts get
#    this wrong under a directory-name or toplevel comparison: a linked
#    worktree, whose toplevel is its own directory, and any checkout whose
#    directory is not named for the repository. HOME_REPO's directory is
#    `home` and its worktree's is `wt`, while the repository is acme/widget,
#    so every case below is both at once.
# -----------------------------------------------------------------------------

add_widget_remote() {
  git -C "$1" remote add origin https://github.com/acme/widget.git
}

add_worktree() {
  WORKTREE="$BATS_TEST_TMPDIR/wt"
  git -C "$HOME_REPO" worktree add --quiet -b wt "$WORKTREE" main
}

in_directory() {
  ( cd "$1" && command_targets_foreign_repo "$2" )
}

# The capture reads the raw command text, so a quoted value arrives with its
# quotes while gh receives it without them.
# bats test_tags=protected
@test "--repo spellings of the home repository are enforced" {
  add_widget_remote "$HOME_REPO"
  echo "case: --repo <home> from a checkout not named for the repository: home (enforce)"
  run in_home "gh pr merge 5 --repo acme/widget --squash"
  [ "$status" -ne 0 ]
  echo "case: quoted spellings of <home>: home (enforce)"
  run in_home 'gh pr merge 5 --repo "acme/widget"'
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 --repo 'acme/widget'"
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 -R "acme/widget"'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 --repo="acme/widget"'
  [ "$status" -ne 0 ]
  add_worktree
  echo "case: --repo <home> from a linked worktree: home (enforce)"
  run in_directory "$WORKTREE" "gh pr merge 5 --repo acme/widget --squash"
  [ "$status" -ne 0 ]
  echo "case: -R, =, URL, .git and case spellings of <home> from a linked worktree: home (enforce)"
  run in_directory "$WORKTREE" "gh pr merge 5 -R acme/widget"
  [ "$status" -ne 0 ]
  run in_directory "$WORKTREE" "gh pr merge 5 --repo=acme/widget"
  [ "$status" -ne 0 ]
  run in_directory "$WORKTREE" "gh pr merge 5 --repo https://github.com/acme/widget.git"
  [ "$status" -ne 0 ]
  run in_directory "$WORKTREE" "gh pr merge 5 --repo github.com/acme/widget"
  [ "$status" -ne 0 ]
  run in_directory "$WORKTREE" "gh pr merge 5 --repo ACME/Widget"
  [ "$status" -ne 0 ]
}

@test "--repo naming another repository is foreign (allow)" {
  add_widget_remote "$HOME_REPO"
  echo "case: quoted spelling of another repository: foreign (allow)"
  run in_home 'gh pr merge 5 --repo "acme/other"'
  [ "$status" -eq 0 ]
  echo "case: the gh invocation's own --repo still decides: foreign (allow)"
  run in_home "gh pr merge 5 --repo other-org/other-repo"
  [ "$status" -eq 0 ]
  run in_home "gh pr merge 5 -R other-org/other-repo --squash"
  [ "$status" -eq 0 ]
  add_worktree
  echo "case: --repo naming another repository from a linked worktree: foreign (allow)"
  run in_directory "$WORKTREE" "gh pr merge 5 --repo acme/other --squash"
  [ "$status" -eq 0 ]
}

# bats test_tags=protected
@test "--repo values that cannot be resolved fail closed (enforce)" {
  echo "case: --repo with no remote to name the home repository: home (enforce, fail closed)"
  run in_home "gh pr merge 5 --repo acme/other"
  [ "$status" -ne 0 ]
  add_widget_remote "$HOME_REPO"
  echo "case: --repo value the shell expands: home (enforce, fail closed)"
  run in_home 'gh pr merge 5 --repo {acme/widget,}'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 --repo acme/{widget,}'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 --repo acme/widge?'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 --repo ~/widget'
  [ "$status" -ne 0 ]
  echo "case: --repo value still carrying a quote after one layer is stripped: home (enforce, fail closed)"
  run in_home 'gh pr merge 5 --repo "acme/other x"'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 --repo acme/other\"'
  [ "$status" -ne 0 ]
  echo "case: --repo value not shaped [HOST/]OWNER/REPO: home (enforce, fail closed)"
  run in_home "gh pr merge 5 --repo other"
  [ "$status" -ne 0 ]
  git -C "$HOME_REPO" remote set-url origin git@github.com:me/widget.git
  echo "case: --repo <name> of any remote reads as home, so a same-named fork over-enforces"
  run in_home "gh pr merge 5 --repo acme/widget"
  [ "$status" -ne 0 ]
}

# A command whose first word is not `gh` carries no repository flag to read, so
# the arms below it decide, and the leading `cd` reaches the publish it used to
# be cut off from by any `-R` in the tool call.
@test "a leading cd target is published for the caller" {
  add_worktree
  echo "case: a leading cd target is published for the caller, and cleared when there is none"
  run bash -c 'cd "$1" && . "$2" && command_targets_foreign_repo "cd '"'"'$3'"'"' && git commit -m x"; printf "%s" "$GAIA_REPO_SCOPE_LEAD_CD"' _ "$HOME_REPO" "$LIBRARY_FILE" "$WORKTREE"
  [ "$output" = "$WORKTREE" ]
  run bash -c 'cd "$1" && . "$2" && GAIA_REPO_SCOPE_LEAD_CD=stale && command_targets_foreign_repo "git commit -m x"; printf "%s" "$GAIA_REPO_SCOPE_LEAD_CD"' _ "$HOME_REPO" "$LIBRARY_FILE"
  [ -z "$output" ]
  # A -C target belongs to its own segment, never to the command as a whole.
  run bash -c 'cd "$1" && . "$2" && command_targets_foreign_repo "git -C $3 status && git commit -m x"; printf "%s" "$GAIA_REPO_SCOPE_LEAD_CD"' _ "$HOME_REPO" "$LIBRARY_FILE" "$WORKTREE"
  [ -z "$output" ]
  echo "case: a leading cd is published even when a later command carries a -R"
  run bash -c 'cd "$1" && . "$2" && command_targets_foreign_repo "cd '"'"'$3'"'"' && git commit -m x && grep -R TODO app"; printf "%s" "$GAIA_REPO_SCOPE_LEAD_CD"' _ "$HOME_REPO" "$LIBRARY_FILE" "$WORKTREE"
  [ "$output" = "$WORKTREE" ]
}

# bats test_tags=protected
@test "two git -C flags: home (enforce, the last-wins form is not modelled)" {
  run in_home "git -C $SIBLING_REPO -C $SIBLING_REPO push origin main"
  [ "$status" -ne 0 ]
}

# A copy of the library with no main-checkout resolver beside it cannot say
# which repository a -C target belongs to, so it must enforce rather than
# fall back to comparing toplevels, which is the comparison that misreads a
# linked worktree.
# bats test_tags=protected
@test "git -C <sibling> with the main-root resolver unavailable: home (enforce, fail closed)" {
  local stage="$BATS_TEST_TMPDIR/stage"
  mkdir -p "$stage/.claude/hooks/lib"
  cp "${LIBRARY_FILE%/*}"/repo-scope*.sh "${LIBRARY_FILE%/*}/safe-read.sh" "$stage/.claude/hooks/lib/"
  run bash -c 'cd "$1" && . "$2" && command_targets_foreign_repo "$3"' _ \
    "$HOME_REPO" "$stage/.claude/hooks/lib/repo-scope.sh" \
    "git -C $SIBLING_REPO push origin main"
  [ "$status" -ne 0 ]
}

@test "git -C <sibling> with safe-read.sh unavailable: home (enforce, fail closed)" {
  local stage="$BATS_TEST_TMPDIR/stage-no-safe-read"
  mkdir -p "$stage/.claude/hooks/lib" "$stage/.gaia/scripts"
  cp "${LIBRARY_FILE%/*}"/repo-scope*.sh "$stage/.claude/hooks/lib/"
  cp "${LIBRARY_FILE%/*}/../../../.gaia/scripts/main-root-lib.sh" "$stage/.gaia/scripts/"
  run bash -c 'cd "$1" && . "$2" && command_targets_foreign_repo "$3"' _ \
    "$HOME_REPO" "$stage/.claude/hooks/lib/repo-scope.sh" \
    "git -C $SIBLING_REPO push origin main"
  [ "$status" -ne 0 ]
}

# An exported GIT_DIR answers every git call regardless of -C, so read
# through it the sibling and home would share one common directory.
@test "git -C <sibling> with GIT_DIR exported for the home repo: foreign (allow)" {
  run bash -c 'cd "$1" && . "$2" && GIT_DIR="$1/.git" && export GIT_DIR && command_targets_foreign_repo "$3"' _ \
    "$HOME_REPO" "$LIBRARY_FILE" "git -C $SIBLING_REPO push origin main"
  [ "$status" -eq 0 ]
}

# -----------------------------------------------------------------------------
# A `-R` that belongs to some other program is not gh's repository flag. The
# value was read from the whole command text, so a slash-bearing path operand
# anywhere in the tool call named a repository none of the home repo's remotes
# match: every commit guard sourcing this helper then skipped its rules for the
# whole command, and the merge gate exited before any clearance check (#2011).
#
# Each case needs a remote, because a home repo with none has no name to
# compare and already fails closed one line earlier, which would pass these
# for a reason that has nothing to do with what they pin.
# -----------------------------------------------------------------------------

# The scan hands back unquoted WORDS, so a flag value carrying the text of
# another flag stays one word and never reads as that flag.
# bats test_tags=protected
@test "a -R or --repo that is not gh's own flag does not decide the call (enforce)" {
  add_widget_remote "$HOME_REPO"
  echo "case: another program's -R operand does not name a repository: home (enforce)"
  run in_home "cp -R app/foo /tmp/x && git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "grep -R app/routes . && git commit -m y"
  [ "$status" -ne 0 ]
  echo "case: a trailing command's -R does not decide the gh invocation: home (enforce)"
  run in_home "gh pr merge 5 && ls -R a/b"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 30 --squash && grep -R app/routes ."
  [ "$status" -ne 0 ]
  echo "case: --repo text inside a quoted flag value does not name a repository: home (enforce)"
  run in_home 'gh pr merge 30 --squash --body "see --repo foo/bar for context"'
  [ "$status" -ne 0 ]
}

# -----------------------------------------------------------------------------
# One verdict covers the whole tool call, so it has to be HOME whenever any
# command in the call acts on the home repository. Judging the call by one
# command let a foreign first `gh` exempt a home commit after it, a trailing
# foreign `git -C` exempt a home commit before it, and a leading `cd` into a
# sibling exempt a commit made after stepping back out (gaia-react/gaia#2081).
# A call is foreign only when every command in it is foreign-acting or touches
# no repository at all.
# -----------------------------------------------------------------------------

# The walk stops once nothing left in the call names git or gh, so that check
# has to see a name the shell assembles from quotes, escapes and a line
# continuation exactly as the scan does.
# bats test_tags=protected
@test "a foreign command never exempts a home command in the same call (enforce)" {
  echo "case: a trailing foreign git -C does not exempt a home command before it: home (enforce)"
  run in_home "git commit -m y && git -C $SIBLING_REPO status"
  [ "$status" -ne 0 ]
  run in_home "git commit --no-verify -m y && git -C '$SIBLING_REPO' status"
  [ "$status" -ne 0 ]
  echo "case: a cd into a sibling does not exempt a command after stepping back out: home (enforce)"
  run in_home "cd $SIBLING_REPO && git status && cd - && git commit --no-verify -m y"
  [ "$status" -ne 0 ]
  run in_home "cd $SIBLING_REPO; git status; cd $HOME_REPO; git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "cd $SIBLING_REPO && git status && cd && git commit -m y"
  [ "$status" -ne 0 ]
  add_widget_remote "$HOME_REPO"
  echo "case: a foreign first gh does not exempt a home command after it: home (enforce)"
  run in_home "gh pr merge 5 -R other/x && git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x; git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 --repo=other/x && git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr view 5 -R other/x && gh pr merge 7 --squash"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && gh pr merge 7 -R acme/widget"
  [ "$status" -ne 0 ]
  echo "case: a command after a foreign one that cannot be read stays home (enforce, fail closed)"
  run in_home "gh pr merge 5 -R other/x && (git commit -m y)"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && FOO=1 git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && env git commit -m y"
  [ "$status" -ne 0 ]
  # shellcheck disable=SC2016 # the unexpanded substitution is the case
  run in_home 'gh pr merge 5 -R other/x && echo $(git commit -m y)'
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && bash -c 'git commit -m y'"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x # note
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && cd $SIBLING_REPO && gh pr merge 7 -Racme/widget"
  [ "$status" -ne 0 ]
  echo "case: a home git spelled with quotes, escapes or a continuation after a foreign one: home (enforce)"
  run in_home 'gh pr merge 5 -R other/x && g\it commit -m y'
  [ "$status" -ne 0 ]
  run in_home 'gh pr merge 5 -R other/x && "g"it commit -m y'
  [ "$status" -ne 0 ]
  run in_home "gh pr merge 5 -R other/x && gi\\
t commit -m y"
  [ "$status" -ne 0 ]
}

# A `cd` the shell keeps away from the commands after it must not move the
# directory those commands are read against, or a home command after it reads
# foreign and the whole call is exempted.
# A comment on a line of its own does not end the list or pipeline a
# trailing `&&`, `||` or `|` carries onto the next line.
# bats test_tags=protected
@test "a cd the shell scopes away or may skip does not move a later home command (enforce)" {
  add_widget_remote "$HOME_REPO"
  echo "case: a cd the shell scopes away does not move a later home command: home (enforce)"
  local foreign_command="gh pr view 5 -R other/x"
  run in_home "$foreign_command
(
cd $SIBLING_REPO
)
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command
x=\$(
cd $SIBLING_REPO
)
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command
f() {
cd $SIBLING_REPO
}
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command
cat <<EOF
cd $SIBLING_REPO
EOF
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; if false; then cd $SIBLING_REPO; fi; git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; cd $SIBLING_REPO & git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; cd $SIBLING_REPO | cat; git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; echo | cd $SIBLING_REPO; git commit -m y"
  [ "$status" -ne 0 ]
  echo "case: a cd that may not run does not move a later home command: home (enforce)"
  local foreign_command="gh pr view 5 -R other/x"
  run in_home "$foreign_command; false && cd $SIBLING_REPO; git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; cd $SIBLING_REPO || git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; false && cd $SIBLING_REPO # note
git commit -m y"
  [ "$status" -ne 0 ]
  echo "case: a cd continued past a comment line after &&, || or | does not move a later home command: home (enforce)"
  local foreign_command="gh pr view 5 -R other/x"
  run in_home "$foreign_command; false && # c
cd $SIBLING_REPO
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; true || # c
cd $SIBLING_REPO
git commit -m y"
  [ "$status" -ne 0 ]
  run in_home "$foreign_command; echo | # c
cd $SIBLING_REPO
git commit -m y"
  [ "$status" -ne 0 ]
}

# The scan models neither heredocs nor ANSI-C quoting, so a stray apostrophe
# can open a span the shell never opened and fold the home commands after it
# into one word of a foreign command.
# bats test_tags=protected
@test "home commands folded into a foreign command by a quote the shell never opened: home (enforce)" {
  add_widget_remote "$HOME_REPO"
  run in_home "cat <<EOF
gh pr view 5 -R other/x --title don't
EOF
git commit -m y
echo \"it's\""
  [ "$status" -ne 0 ]
  local ansi
  ansi="gh pr view 5 -R other/x \$'\\''; git commit --no-verify -m 'x'"
  run in_home "$ansi"
  [ "$status" -ne 0 ]
  run in_home "gh pr create -R other/x --title t --body 'mentions git only'"
  [ "$status" -eq 0 ]
}

# The shell runs a substitution in its own directory before the command that
# holds it, so a foreign command's `-R` or `git -C` never reaches the payload
# (gaia-react/gaia#2148). The scan keeps a quoted substitution as one word and
# splits an unquoted one at its spaces, so both spellings are pinned.
# zsh runs `=( )` as a process substitution, and bash 5.3 runs `${ cmd; }` in
# the current shell; the scan hands back the unquoted funsub opener as `${`.
# bats test_tags=protected
@test "a substitution naming git or gh in a foreign command's arguments is home (enforce)" {
  add_widget_remote "$HOME_REPO"
  echo "case: a substitution naming git or gh in a foreign command's arguments: home (enforce)"
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq "$(gh pr merge 30 --squash)"'
  [ "$status" -ne 0 ]
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq $( gh pr merge 30 --squash )'
  [ "$status" -ne 0 ]
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq `gh pr merge 30`'
  [ "$status" -ne 0 ]
  run in_home "gh pr create -R other/x --body-file <(git commit -m y)"
  [ "$status" -ne 0 ]
  run in_home "gh pr diff 5 -R other/x --patch >(git apply)"
  [ "$status" -ne 0 ]
  run in_home "git -C $SIBLING_REPO log --format \"\$(git commit -m y)\""
  [ "$status" -ne 0 ]
  echo "case: a zsh =( ) or a bash funsub naming git in a foreign command's arguments: home (enforce)"
  run in_home "gh pr create -R other/x --body-file =(git commit -m y)"
  [ "$status" -ne 0 ]
  run in_home "git -C $SIBLING_REPO log --format =(git commit -m y)"
  [ "$status" -ne 0 ]
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq ${ git commit -m y; }'
  [ "$status" -ne 0 ]
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq ${| git commit -m y; }'
  [ "$status" -ne 0 ]
}

@test "a foreign command with no substitution naming git or gh stays foreign (allow)" {
  add_widget_remote "$HOME_REPO"
  run in_home "gh pr view 5 -R other/x --jq '.number'"
  [ "$status" -eq 0 ]
  # shellcheck disable=SC2016 # the hook must receive the unexpanded opener
  run in_home 'gh pr view 5 -R other/x --jq "$(cat filter.jq)"'
  [ "$status" -eq 0 ]
  # shellcheck disable=SC2016 # a parameter expansion, not a funsub opener
  run in_home 'gh pr view 5 -R other/x --jq ${HOME}/git'
  [ "$status" -eq 0 ]
  run in_home "git -C $SIBLING_REPO log --format '%H'"
  [ "$status" -eq 0 ]
}

@test "a cd the shell certainly runs still moves the commands after it: foreign (allow)" {
  run in_home "cd $SIBLING_REPO && git pull; git push"
  [ "$status" -eq 0 ]
  run in_home "cd $SIBLING_REPO
git pull
git push"
  [ "$status" -eq 0 ]
  run in_home "git -C $SIBLING_REPO fetch && cd $SIBLING_REPO && git pull"
  [ "$status" -eq 0 ]
}

# The walk costs the call's length once per command, so it is bounded.
# bats test_tags=protected
@test "a long call ending in a home command is read home, inside the ceiling" {
  add_widget_remote "$HOME_REPO"
  local big i start_seconds end_seconds
  big="gh pr view 5 -R other/x"
  for i in $(seq 1 4000); do big="$big
echo line $i with some ordinary prose"; done
  big="$big
git commit -m y"
  start_seconds=$(date +%s)
  run in_home "$big"
  end_seconds=$(date +%s)
  [ "$status" -ne 0 ]
  echo "walk 4000 lines: $((end_seconds - start_seconds))s (ceiling 3s)" >&2
  [ "$((end_seconds - start_seconds))" -le 3 ]
}

# bats test_tags=protected
@test "a foreign call longer than the walk reads is enforced: home (fail closed)" {
  local big i
  big="cd $SIBLING_REPO"
  for i in $(seq 1 200); do big="$big
git status"; done
  run in_home "$big"
  [ "$status" -ne 0 ]
  run in_home "cd $SIBLING_REPO
git status"
  [ "$status" -eq 0 ]
}

# The line the rule must not cross: "nothing may follow a foreign command"
# would over-enforce every legitimate sibling merge paired with a trailer.
@test "a call whose every command is foreign or touches no repository stays foreign (allow)" {
  add_widget_remote "$HOME_REPO"
  run in_home "gh pr merge 5 -R other/x && gh pr checks 5 -R other/x"
  [ "$status" -eq 0 ]
  run in_home "gh pr merge 5 -R other/x && git -C $SIBLING_REPO pull"
  [ "$status" -eq 0 ]
  run in_home "gh pr merge 5 -R other/x && echo done"
  [ "$status" -eq 0 ]
  run in_home "gh pr merge 5 -R other/x # git commit -m y"
  [ "$status" -eq 0 ]
  run in_home "cd $SIBLING_REPO && git pull && gh pr merge 5 --squash"
  [ "$status" -eq 0 ]
  run in_home "git -C $SIBLING_REPO status && git -C $SIBLING_REPO log"
  [ "$status" -eq 0 ]
}

# The scan reports byte offsets and the walk skips a comment by slicing at
# one, so a walk slicing in characters under a UTF-8 locale would miss the `#`
# after multibyte text and read the comment's words as a command.
@test "a comment after multibyte text is skipped, not read as a command: foreign (allow)" {
  local utf8
  utf8=$(locale -a 2>/dev/null | grep -i -m1 -E '^(C|en_US)\.utf-?8$') || skip "no UTF-8 locale"
  add_widget_remote "$HOME_REPO"
  run bash -c 'export LC_ALL="$4"; cd "$1" && . "$2" && command_targets_foreign_repo "$3"' _ \
    "$HOME_REPO" "$LIBRARY_FILE" "gh pr merge 5 -R other/x --body 'éééééééééé' # see git log" "$utf8"
  [ "$status" -eq 0 ]
}

# bats test_tags=protected
@test "a call that names no repository at all stays home (enforce)" {
  run in_home "echo done"
  [ "$status" -ne 0 ]
  run in_home "cd $SIBLING_REPO"
  [ "$status" -ne 0 ]
}
