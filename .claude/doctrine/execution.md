# Execution doctrine

This session is on a working branch or in a linked worktree. A running command's own instructions win where they differ. The model table: `wiki/concepts/Workflow Doctrine.md`.

## Roles and git

- Only the main thread runs git that changes state: stage, commit, push, branch. A sub-agent runs read-only git at most.
- A sub-agent either investigates, read-only, or edits files. Before the gate, another one checks the edits against the written plan.
- The main thread runs the Quality Gate (`wiki/decisions/Quality Gate.md`) once per commit, after that check and before the commit.
- To open, merge and clean up this branch's pull request, follow `.claude/skills/gaia/references/work-lifecycle.md` (`## 7. Merge (when asked)` and `## 8. Cleanup`).

## Inline floor

Do small work, tight edit-run-fix work and anything that needs the user yourself: a sub-agent cannot ask the user. A sub-agent never starts another. The pre-merge audit is `gaia audit run`, never an agent.

## Run folder

`.gaia/local/runs/<branch>/`, slashes nesting: `feat/<n>-<slug>` uses `.gaia/local/runs/feat/<n>-<slug>/`. A detached HEAD uses `.gaia/local/runs/session-<session id>/`. It holds:

- `STATE.md`: facts, a status checklist with the item count expected from each dispatch, and one `NEXT:` line. At most 4 KB, rewritten in place.
- `<role>-<round>-<slug>.json`: one for each dispatch.
- `log.md`: append only, with `printf '...\n' >> <absolute path>/log.md`. Never read it.

In a worktree, `.gaia/local` is the main checkout's, and Edit, Write, heredocs, pipes and compound commands are refused there. Write the file in the session's scratchpad directory, copy it in with one plain command, `cp <scratch file> <main checkout absolute path>/<file>`, and read it back. The one-line `printf >>` also passes. Send command output to the scratchpad and copy it in the same way.

## Resume

Read `STATE.md` and list the folder. Dispatch again whatever has no result file.

## Initiative linking and research

Once per branch, run the key line's `usage.sh link` command, unless the branch name already carries the issue number. How a research write binds: `wiki/concepts/Workflow Doctrine.md` (`## Research attribution`).
