#!/usr/bin/env bats
# The path classifier's release-bookkeeping arm: on a change the
# release-bookkeeping predicate accepts, every changed path is unlabeled, so the
# resolver prints no label; anything else, and any tree without the predicate,
# labels as before.
#
# Fixtures come from .gaia/tests/helpers/release-bookkeeping-fixture.sh. Every
# case builds its repository in $BATS_TEST_TMPDIR.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   bash .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-scope-release-bookkeeping.bats
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  LIBRARY_DIRECTORY="$REPO_ROOT/.claude/hooks/lib"
  RESOLVER="$REPO_ROOT/.gaia/scripts/resolve-audit-members.sh"
  . "$REPO_ROOT/.gaia/tests/helpers/release-bookkeeping-fixture.sh"
  command -v jq >/dev/null 2>&1 || skip "jq required"
  FIXTURE="$BATS_TEST_TMPDIR/fixture"
  mkdir -p "$FIXTURE/.gaia"
  git -C "$FIXTURE" init -q --initial-branch=main
  git -C "$FIXTURE" config user.email test@example.com
  git -C "$FIXTURE" config user.name Test
  git -C "$FIXTURE" config commit.gpgsign false
  # No class names any path, so every path is audited unless the arm clears it.
  mkdir -p "$FIXTURE/.gaia/audit"
  printf '{"schema": 1}\n' > "$FIXTURE/.gaia/audit/path-classes.json"
  git -C "$FIXTURE" add .gaia/audit/path-classes.json
  git -C "$FIXTURE" commit -q -m classes
  release_bookkeeping_seed_base "$FIXTURE"
  git -C "$FIXTURE" checkout -q -b release main
}

# classify_with <library-directory> <path>...: "<path>\t<label>" lines (an empty
# label is out of scope), the context armed against main the way every
# consumer arms it.
classify_with() {
  bash -c '
    library="$1" root="$2"; shift 2
    . "$library/audit-scope.sh" || exit 9
    audit_scope_init "$root" || exit 9
    audit_scope_release_context "$root" main
    for path in "$@"; do
      printf "%s\t%s\n" "$path" "$(audit_label_for_path "$path")"
    done
  ' _ "$1" "$FIXTURE" "${@:2}"
}

classify() {
  classify_with "$LIBRARY_DIRECTORY" "$@"
}

# track_predicate_on_main: commits the installed predicate onto the base so the
# release branch inherits it unchanged, then returns to the release branch.
track_predicate_on_main() {
  git -C "$FIXTURE" checkout -q main
  git -C "$FIXTURE" add .gaia/scripts/release-bookkeeping-check.sh
  git -C "$FIXTURE" commit -q -m "track predicate"
  git -C "$FIXTURE" checkout -q release
  git -C "$FIXTURE" rebase -q main
}

resolve_members() {
  "$RESOLVER" --root "$FIXTURE" --base "$(git -C "$FIXTURE" merge-base main HEAD)"
}

lines_of() {
  printf '%s\n' "$@"
}

@test "a bookkeeping release: every changed path is unlabeled, and the resolver prints no label" {
  release_bookkeeping_install_predicate "$FIXTURE"
  release_bookkeeping_apply "$FIXTURE"
  run classify package.json apps/web/package.json CHANGELOG.md .gaia/VERSION .gaia/manifest.json
  [ "$status" -eq 0 ]
  [ "$output" = "$(lines_of $'package.json\t' $'apps/web/package.json\t' $'CHANGELOG.md\t' \
    $'.gaia/VERSION\t' $'.gaia/manifest.json\t')" ]
  # A path the release did not change keeps its label on the same armed branch.
  [ "$(classify a.sh)" = $'a.sh\taudited' ]
  run resolve_members
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

# bats test_tags=protected
@test "the arm stays off unless the predicate accepts: a release that also changes source, and a tree without the predicate" {
  local row
  for row in source-change-refused no-predicate-adopter-clone; do
    echo "case: $row"
    git -C "$FIXTURE" reset -q --hard main
    rm -f "$FIXTURE/.gaia/scripts/release-bookkeeping-check.sh"
    case "$row" in
      source-change-refused)
        release_bookkeeping_install_predicate "$FIXTURE"
        release_bookkeeping_apply "$FIXTURE" extra
        [ "$(classify package.json a.sh)" = "$(lines_of $'package.json\taudited' $'a.sh\taudited')" ]
        ;;
      no-predicate-adopter-clone)
        release_bookkeeping_apply "$FIXTURE"
        [ ! -e "$FIXTURE/.gaia/scripts/release-bookkeeping-check.sh" ]
        [ "$(classify package.json)" = $'package.json\taudited' ]
        ;;
    esac
    run resolve_members
    [ "$status" -eq 0 ]
    [ "$output" = audited ]
  done
}

@test "the predicate runs only on a change that moves .gaia/VERSION" {
  local calls="$BATS_TEST_TMPDIR/predicate-calls"
  mkdir -p "$FIXTURE/.gaia/scripts"
  printf '#!/usr/bin/env bash\nprintf "called\\n" >> %q\nexit 1\n' "$calls" \
    > "$FIXTURE/.gaia/scripts/release-bookkeeping-check.sh"
  printf 'echo changed\n' > "$FIXTURE/a.sh"
  git -C "$FIXTURE" commit -qam "source only"
  classify a.sh >/dev/null
  [ ! -e "$calls" ]
  printf '1.1.0\n' > "$FIXTURE/.gaia/VERSION"
  git -C "$FIXTURE" commit -qam "bump"
  classify a.sh >/dev/null
  [ "$(cat "$calls")" = called ]
}

@test "a branch that loosens the predicate itself leaves every path in scope and the resolver names its label" {
  release_bookkeeping_install_predicate "$FIXTURE"
  track_predicate_on_main
  printf '#!/usr/bin/env bash\nexit 0\n' > "$FIXTURE/.gaia/scripts/release-bookkeeping-check.sh"
  git -C "$FIXTURE" commit -qam "loosen predicate"
  release_bookkeeping_apply "$FIXTURE" extra
  [ "$(classify a.sh)" = $'a.sh\taudited' ]
  run resolve_members
  [ "$status" -eq 0 ]
  [ "$output" = audited ]
}

@test "an accepting predicate clears only the fixed bookkeeping set, never another changed path" {
  mkdir -p "$FIXTURE/.gaia/scripts"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$FIXTURE/.gaia/scripts/release-bookkeeping-check.sh"
  track_predicate_on_main
  release_bookkeeping_apply "$FIXTURE" extra
  run classify package.json a.sh
  [ "$status" -eq 0 ]
  [ "$output" = "$(lines_of $'package.json\t' $'a.sh\taudited')" ]
}
