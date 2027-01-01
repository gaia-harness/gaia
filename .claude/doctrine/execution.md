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

`.gaia/local/runs/<branch>/`, slashes nesting: `feat/<n>-<slug>` uses `.gaia/local/runs/feat/<n>-<slug>/`. The default branch and a detached HEAD use the session folder, `.gaia/local/runs/session-<session id>/`, with the id from `$CLAUDE_CODE_SESSION_ID`. It holds:

- `STATE.md`: see `### STATE.md`.
- `<role>-<round>-<slug>.json`: one for each dispatch.
- `log.md`: append only, with `printf '...\n' >> <absolute path>/log.md`. Never read it.

In a worktree, `.gaia/local` is the main checkout's, and Edit, Write, heredocs, pipes and compound commands are refused there. Write the file in the session's scratchpad directory, copy it in with one plain command, `cp <scratch file> <main checkout absolute path>/<file>`, and read it back. The one-line `printf >>` also passes. Send command output to the scratchpad and copy it in the same way.

### STATE.md

After every compaction a hook puts this file, as it is on disk, back in your context, cut at the end when it is too long. So keep it current, at most 4 KB, rewritten in place, in this order:

1. Limits set for the session, such as a cost cap, a stop point or something not to touch, and who set each.
2. The goal, and the decisions: made, with who made them, and open.
3. One `NEXT:` line.
4. What was checked and what it showed.
5. Where the files and outputs are, and each command, path or file layout the work uses more than once.
6. A status checklist, with the item count expected from each dispatch.

Create STATE.md at the first limit, decision or result that no other file holds. From then on, write each fact when it arises: a limit when a person sets it, a result when you find it. Bring the file up to date before a long wait. A rewrite keeps every limit and decision still in force, and keeps a `## Parked` section unchanged.

The hook reads only the STATE.md of the branch's run folder, or without one the session folder's. When the work keeps its state in another file, such as one in a research folder, name that file in this STATE.md, or in a short one in the session folder when there is none. When work moves from the session folder to a branch, copy the limits and decisions still in force into the branch's STATE.md.

## Resume

Read `STATE.md` and list the folder. Dispatch again whatever has no result file.

## Initiative linking and research

Once per branch, run the key line's `usage.sh link` command, unless the branch name already carries the issue number. How a research write binds: `wiki/concepts/Workflow Doctrine.md` (`## Research attribution`).
