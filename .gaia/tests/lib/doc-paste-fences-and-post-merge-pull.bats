#!/usr/bin/env bats
#
# Doc-conformance suite for the post-merge cleanup, owned by the shared
# work-lifecycle reference: it hands the pull to the cleanup script, whose own
# suite proves that it pulls only a main checkout on the default branch, and it
# never forces a pull.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  REFERENCES='.claude/skills/gaia/references'
}

# section <file> <heading prefix>: prints the section whose heading line starts
# with the prefix, up to the next heading of the same or a higher level. Lines
# inside a fence are never read as headings, since a `# comment` in a bash
# fence would otherwise end the section early.
section() {
  awk -v want="$2" '
    /^[[:space:]]*```/ { fenced = !fenced }
    !found && !fenced && index($0, want) == 1 {
      found = 1; match($0, /^#+/); level = RLENGTH; print; next
    }
    found && !fenced && /^#+ / { match($0, /^#+/); if (RLENGTH <= level) exit }
    found { print }
  ' "$1"
}

# fence_bodies <info string>: reads text on stdin and prints the lines inside
# every fence opened with exactly that info string, at any indentation.
fence_bodies() {
  awk -v info="$1" '
    !open && $0 ~ ("^[[:space:]]*```" info "$") { open = 1; next }
    open && /^[[:space:]]*```[[:space:]]*$/ { open = 0; next }
    open { print }
  '
}

# --- b. the pull after a merge -------------------------------------------------

cleanup_runs_the_script() {
  local cleanup
  cleanup="$(section "$1/$REFERENCES/work-lifecycle.md" '## 8. Cleanup')"
  fence_bodies bash <<<"$cleanup" | grep -qxF -- 'bash .gaia/scripts/merge-cleanup.sh --pr <N>' || return 1
  fence_bodies bash <<<"$cleanup" | grep -qF -- 'git pull' && return 1
  grep -qF -- 'Never force a pull, and never stash' <<<"$cleanup"
}

# bats test_tags=whole-tree
@test "the cleanup hands the pull to its script, and never forces one" {
  cleanup_runs_the_script "$REPO_ROOT"
}
