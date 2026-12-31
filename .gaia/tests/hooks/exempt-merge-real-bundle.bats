#!/usr/bin/env bats
#
# The merge gate (.claude/hooks/pr-merge-audit-check.sh) and the worthiness gate
# (.claude/hooks/worthiness-presence-check.sh) with this checkout's real `gaia`
# bundle answering `gaia audit exempt`. bypass-audit-stamp.bats and
# worthiness-presence-check.bats cover each hook against a stub; only here does
# a change to the command's arguments or output reach the hooks.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/exempt-merge-real-bundle.bats < /dev/null

# bats file_tags=installed-dependencies

bats_require_minimum_version 1.5.0

TEST_PATH="apps/web/app/components/Foo/tests/index.test.tsx"

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/require-node-typescript.sh"
  mgf_init
  require_node_typescript "$MGF_REPO_ROOT"
  write_builtin_descriptor "$REPO"
  WORTHINESS_HOOK="$MGF_REPO_ROOT/.claude/hooks/worthiness-presence-check.sh"
  mkdir -p "$REPO/.gaia/cli"
  printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "$MGF_REPO_ROOT/.gaia/cli/gaia" > "$REPO/.gaia/cli/gaia"
  chmod +x "$REPO/.gaia/cli/gaia"
  # The worthiness gate runs the signal helper from the acting tree.
  ln -s "$MGF_REPO_ROOT/.gaia/scripts/test-signals" "$REPO/.gaia/scripts/test-signals"

  # The test the pull request edits is already on the base branch.
  git -C "$REPO" checkout --quiet main
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  git -C "$REPO" push --quiet origin main
  git -C "$REPO" checkout --quiet -B feature main
}

# test_source <comment> <number>
test_source() {
  printf 'import {expect, test} from "vitest";\n// %s\ntest("renders a label", () => {\n  expect(1 + 1).toBe(%s);\n});' "$1" "$2"
}

@test "a pull request that rewords a comment in a test passes both merge hooks with no audit record, review or verdict" {
  mgf_commit "$TEST_PATH" "$(test_source 'the label' 2)"
  mgf_record 12 false "docs: comment" "$TEST_PATH"

  mgf_run_merge "gh pr merge 12 --squash"
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { echo "$output"; return 1; }
  grep -qF -- "description=skipped: comments, docs or class names only" <<<"$(mgf_post_lines)" || return 1

  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { echo "$output"; return 1; }
}

# bats test_tags=protected
@test "one changed value beside the reworded comment makes both merge hooks deny" {
  mgf_commit "$TEST_PATH" "$(test_source 'the label' 3)"
  mgf_record 12 false "docs: comment" "$TEST_PATH"

  mgf_run_merge "gh pr merge 12 --squash"
  grep -qF -- 'has no audit record for its head' <<<"$output" || { echo "$output"; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || return 1

  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  grep -qF -- 'renders a label' <<<"$output" || { echo "status=$status out=$output err=$stderr"; return 1; }
}
