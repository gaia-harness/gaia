# shellcheck shell=bash
# File-wide: the patterns are read by the files that source this one.
# shellcheck disable=SC2034
#
# The bats mark patterns, the one definition of the marked sets: CI's sharder,
# the mark guards, the selection replay and the suites that test them source
# this file and restate none of the patterns. Defines the patterns only.
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# The whole-tree mark, in its two spellings: a file tag marks every test in the
# suite, a test tag marks the one test below it.
verify_whole_tree_file_mark_pattern='^# bats file_tags=([^,]*,)*whole-tree(,|$)'
verify_whole_tree_test_mark_pattern='^# bats test_tags=([^,]*,)*whole-tree(,|$)'
verify_whole_tree_mark_pattern='^# bats (file|test)_tags=([^,]*,)*whole-tree(,|$)'

# The installed-dependencies mark, file-level only: a suite whose tests read the
# installed node_modules carries it, and the change-scoped legs run such a suite
# in full on a dependency bump.
verify_installed_dependencies_mark_pattern='^# bats file_tags=([^,]*,)*installed-dependencies(,|$)'
