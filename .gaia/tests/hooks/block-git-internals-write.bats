#!/usr/bin/env bats

# Tests for .claude/hooks/block-git-internals-write.sh: an edit-tool write
# anywhere in git's own directory, or to a linked worktree's `.git` file, is
# denied; every other path passes.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  HOOK_ABSOLUTE_PATH=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)/block-git-internals-write.sh
}

run_write() {
  local json
  json=$(jq -n --arg tool "$1" --arg file_path "$2" '{tool_name: $tool, tool_input: {file_path: $file_path, content: "x"}}')
  invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
}

# bats test_tags=protected
@test "a write into .git or to a worktree's .git file is denied, from every edit tool" {
  local tool path
  local -a paths=(
    .git/config
    /repo/.git/config
    /repo/.git/hooks/pre-commit
    /repo/.git/hooks/sub/dir/script
    /repo/.git/worktrees/wt/config.worktree
    /repo/.git/worktrees/wt/commondir
    /repo/.git/worktrees/wt/gitdir
    /repo/.git/info/attributes
    /repo/.claude/worktrees/wt/.git
    /repo/.GIT/Config
  )
  for tool in Write Edit MultiEdit; do
    for path in "${paths[@]}"; do
      echo "case: $tool $path"
      run_write "$tool" "$path"
      assert_denied_by_json
    done
  done

  # The deny holds when grep answers "no match" for everything.
  local stub_directory="$BATS_TEST_TMPDIR/stub"
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/bin/sh' 'exit 1' >"$stub_directory/grep"
  chmod +x "$stub_directory/grep"
  for path in "${paths[@]}"; do
    echo "case: grep broken, $path"
    PATH="$stub_directory:$PATH" run_write Write "$path"
    assert_denied_by_json
  done

  # The deny holds when no temp file can be written. bash 5.1 and later feed a
  # short here-string through a pipe, so the path is longer than a pipe holds to
  # force the temp file.
  local long_name payload
  printf -v long_name '%080000d' 0
  # Arms the no-temp-file row: a here-string of this size must fail under it.
  run bash -c 'trap "" XFSZ; ulimit -f 0; cat <<<"$1" >/dev/null' _ "$long_name"
  [ "$status" -ne 0 ] || return 1
  payload=$(jq -n --arg file_path "/repo/.git/hooks/$long_name" \
    '{tool_name: "Write", tool_input: {file_path: $file_path, content: "x"}}')
  echo "case: no writable temp file"
  run bash -c 'trap "" XFSZ; ulimit -f 0; printf %s "$1" | bash "$2"' \
    _ "$payload" "$HOOK_ABSOLUTE_PATH"
  assert_denied_by_json
}

# bats test_tags=protected
@test "a payload the hook cannot read is refused with exit 2" {
  run bash -c 'printf %s "$1" | bash "$2"' _ \
    '{"tool_name":"Write","tool_input":{"file_path":".git/config' "$HOOK_ABSOLUTE_PATH"
  [ "$status" -eq 2 ] || return 1
  grep -qF -- "BLOCKED: block-git-internals-write.sh cannot read this call's hook payload" <<<"$output" || return 1
}

@test "a path that only resembles git's directory passes" {
  local path
  local -a paths=(
    /repo/.gitignore
    /repo/.gitattributes
    /repo/.github/workflows/ci.yml
    /repo/.githooks/pre-commit
    /repo/src/git/config
    /repo/docs/.git-notes.md
    ''
  )
  for path in "${paths[@]}"; do
    echo "case: $path"
    run_write Write "$path"
    assert_allowed_by_exit
  done
}
