# PR Merge

**Before the first `gaia audit run`**, read `wiki/concepts/PR Merge Workflow.md` (`#### Before the first audit: verify your own work`) and do what it says. Write the resume point (the same page, `#### Run it`) right before you start the run.
<!-- gaia:maintainer-only:start -->
In this repo that includes `bash .gaia/tests/verify-harness.sh branch`, once per pull request, as the last step before the push for the first audit, with everything committed. Nothing refuses the audit when you skip it.
<!-- gaia:maintainer-only:end -->

**Before any `gh pr merge`**, read that page and run its `## Run the audit`. Never merge from memory.

**When the user asks to turn the approval before a merge on or off** ("ask me before you merge"), or says that they now work alone or as a team, read and follow `.claude/skills/gaia/references/setup/merge-approval.md`.

<!-- gaia:maintainer-only:start -->
**CHANGELOG, mandatory here.** Decide before `gaia audit run` whether the change needs an entry under `## [Unreleased]`, and commit it before the verify above. At every merge, check that the entry is there and still true, and commit a correction only when the entry is missing or false. An entry is 1 to 3 sentences on what changed and why it matters to an adopter: no file, function or internal names. Keep anything the adopter must do with its literal command, breaking changes with a pointer, flags whose behavior changes, and version bumps that affect them.
<!-- gaia:maintainer-only:end -->
