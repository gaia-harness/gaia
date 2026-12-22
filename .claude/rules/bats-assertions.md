---
paths:
  - '**/*.bats'
---

# Bats Assertions

Run bats under bash 4 or later, as `.claude/doctrine/testing-shell.md` says: bash 3.2, the default on a Mac, skips a failing bare `[[ ]]`. A green run on a Mac does not prove Linux, where commands such as `date` take other flags.
<!-- gaia:maintainer-only:start -->
In GAIA's own repository, run `.gaia/scripts/bats5.sh <args>` instead of `bats`.
<!-- gaia:maintainer-only:end -->

## Asserting that something is absent

<!-- gaia-harden: promoted from recurring finding_class rule/bats-negation-under-set-e; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->

`! command` fails a test only as its last line, on every bash version. Write the bad case as a match that returns:

```bash
grep -qF -- "needle" <<<"$output" && return 1
true
```

The `true` is needed when that check ends the test: with no match, grep's own status would fail it.

## A test named for a set

Read the set from the file that owns it and check every member. Fail when the set comes back empty or with fewer members than its source holds.

<!-- gaia:maintainer-only:start -->
## Tag a whole-tree test

A test that runs over this repository's own files, such as every agent definition or every script, takes this line at column 0, directly above its `@test`. Without it, a pull request's CI runs the suite only when the suite names a changed file.

```bash
# bats test_tags=whole-tree
```

- Add a tag to an existing list with a comma: bats keeps only the last `test_tags` line.
- When every test depends on such files, or `setup`, `setup_file` or a helper lists the tracked tree, put `# bats file_tags=whole-tree` after the header comment and before `setup` instead.
- `.gaia/tests/whole-tree-mark-guard.sh` flags a missing tag, except on a path built at run time: tag that by hand.
- Waive a statement outside a test body with `# gaia-lint-ignore whole-tree-mark-guard: <reason>` on the line above it. The reason is one of two, and must be true: every test that depends on it carries the tag, or it does not list the tracked tree.
- A suite that writes fixture suites builds the tag line at run time: `printf '# bats %s\n' 'test_tags=whole-tree'`.

## Mark a guard's real deny case with `# bats test_tags=protected`

Tag the one test that drives a security, permission, enforcement-hook or data-loss guard to its real deny, never a mutant of the checker. `.gaia/scripts/check-protected-tests.sh` fails when a tagged test is removed, renamed or untagged. To do that on purpose, add a trailer to a commit on the branch: `Protected-Test-Removed: <suite path> :: <test name> -- <reason>`.
<!-- gaia:maintainer-only:end -->
