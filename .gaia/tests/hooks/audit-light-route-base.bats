#!/usr/bin/env bats
# audit-light-route.sh --first-dispatch --base <sha> measures the delta from
# the base the audit reviews, not from the resolved main reference.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   bash .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-light-route-base.bats < /dev/null
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq required"
  FIXTURE="$BATS_TEST_TMPDIR/fixture"
  mkdir -p "$FIXTURE/.gaia" "$FIXTURE/apps/web"
  cp "$REPO_ROOT/.gaia/audit-ci.yml" "$FIXTURE/.gaia/audit-ci.yml"
  printf '2.0.0\n' >"$FIXTURE/.gaia/VERSION"
  git -C "$FIXTURE" init -q -b feat
  git -C "$FIXTURE" config user.email t@example.com
  git -C "$FIXTURE" config user.name t
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m root
  ROOT_SHA="$(git -C "$FIXTURE" rev-parse HEAD)"
  printf 'one\n' >"$FIXTURE/apps/web/a.md"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m work
  # A commit on another line of history: never an ancestor of HEAD.
  git -C "$FIXTURE" checkout -q --orphan other
  git -C "$FIXTURE" commit -q --allow-empty -m other
  OTHER_SHA="$(git -C "$FIXTURE" rev-parse HEAD)"
  git -C "$FIXTURE" checkout -q feat
  git -C "$FIXTURE" update-ref refs/remotes/origin/main "$(git -C "$FIXTURE" rev-parse HEAD)"
}

@test "a --base that is not an ancestor of HEAD routes full anchor-unresolved" {
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/audit-light-route.sh" \
    --root "$FIXTURE" --first-dispatch --base "$OTHER_SHA"
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "$(printf 'full\tanchor-unresolved')" ] || return 1
}

@test "--base replaces the main reference as the anchor" {
  # The main reference shares no history with HEAD, so resolving it alone
  # cannot anchor; an ancestor --base must still get past the anchor step.
  git -C "$FIXTURE" update-ref refs/remotes/origin/main "$OTHER_SHA"
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/audit-light-route.sh" \
    --root "$FIXTURE" --first-dispatch
  [ "$output" = "$(printf 'full\tanchor-unresolved')" ] || return 1
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/audit-light-route.sh" \
    --root "$FIXTURE" --first-dispatch --base "$ROOT_SHA"
  [ "$status" -eq 0 ] || return 1
  [ "$output" != "$(printf 'full\tanchor-unresolved')" ] || return 1
}

@test "--first-dispatch routes full refusal-newer on a refusal recorded on a range tree" {
  head_tree="$(git -C "$FIXTURE" rev-parse 'HEAD^{tree}')"
  mkdir -p "$FIXTURE/.gaia/local/audit"
  jq -n --arg tree "$head_tree" \
    '{digest: "d1", member: "code-audit-frontend", provenance: "refused", tree: $tree, version: "2.0.0", sha: "x", review: "full"}' \
    >"$FIXTURE/.gaia/local/audit/d1.refused"
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/audit-light-route.sh" \
    --root "$FIXTURE" --first-dispatch --base "$ROOT_SHA"
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "$(printf 'full\trefusal-newer')" ] || return 1
}
