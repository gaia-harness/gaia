# /gaia-cleanse verification round

Stage 1 judged each entry once, and nothing has checked it. A memory file that is deleted by mistake is gone: it has no git history. So before the report is applied, agents check every action against the wiki and the repository, and what they cannot confirm is dropped. Keeping an entry by mistake costs nothing.

## Ask, or run it

With somebody to answer, ask once with `AskUserQuestion`, header `Verify`: "Run the classification-verification round before the decision gate? It verifies Stage 1's classifications against ground truth and drops or corrects any action that would drive a wrong or destructive edit." Put the recommended option first, marked ` (Recommended)`.
- `Run the round`: "Parallel lenses (a fourth on a cross-file report) verify the classifications against ground truth; a mis-classified delete is dropped, others corrected. A few agents, a couple of minutes."
- `Skip the round`: "Proceed straight to the decision gate with the report as Stage 1 wrote it. Best when every action is a git-reversible shrink on an in-repo file with no cross-store conflict behind it."

Recommend `Skip the round` only when all three hold, else `Run the round`:

- every action is a shrink (`type: replace`) of a file in the repository, not of memory
- no action has `grounds: cross-file-duplicate`
- the Summary says `Conflicts: 0`; an action does not always say that a conflict is behind it

With nobody to answer, or on `--apply`, run it without asking.

On `Skip the round`, or when you cannot start agents (say `classification-verification unavailable, relying on the decision gate`), leave `audit_hardened: false` and go on.

## Dispatch the lenses

Say which lenses you start, by name. Dispatch one `general-purpose` agent per lens, all in one message. The fourth, XF, runs only when an action has `grounds: cross-file-duplicate`. Give each lens its own output file, and check it with `--report-key findings`. A lens without a usable file has not run: never set `audit_hardened: true` until it has. Each prompt is the text below plus that lens's paragraph:

> You check a GAIA knowledge-audit report at `<report path>`. The repository is `<repo root>`, project memory is `<memory_dir from the report>`. Change nothing but your output file. Look for actions that would make a wrong or destructive edit. Open what each action cites and confirm it; give `file:line` as evidence, and report nothing a reader could not confirm by opening one file. A deleted memory entry cannot be brought back, so when you cannot confirm the basis of a delete, report it. Severity: `critical` for an action that makes a wrong or destructive edit, `major` for one that is probably wrong, `minor` for the rest.
>
> Write this JSON to `<output file>` with the Write tool, and reply only with the number of findings:
>
> `{"dimension": "<lens>", "findings": [{"id": "<lens code>-NNN", "severity": "critical | major | minor", "title": "", "location": "<action id>", "issue": "<one sentence>", "evidence": "<file:line>", "recommendation": "<one sentence>"}]}`

- **CL, classification grounding.** For each delete or shrink of a duplicate, open the cited wiki lines: do they hold the same fact, with every caveat the entry has? For each stale entry, search the repository with other words than Stage 1 used: was the file or feature renamed rather than removed? Skip actions with `grounds: cross-file-duplicate`.
- **CF, conflict adjudication.** For each action that rests on a conflict, decide for yourself which source is right and whether the two really contradict each other. It is not a conflict when a rule with a `paths:` glob differs from the wiki, when the text is in a maintainer-only block, when two wiki pages differ, or when two instruction files differ. An action that edits a CLAUDE.md file, rule, skill, command or agent because of a conflict is a finding. Then go through the report's `## Step 2 coverage`: for each memory entry marked KEEP-LOCAL or NO-MATCH that prescribes or forbids an action, search the wiki for the settings, policies and defaults that action touches. An entry that contradicts one is a finding.
- **ES, edit safety.** For each promote and shrink: does the target, or the text left in place, hold everything the removed text said, apart from a line a conflict replaces? For each memory delete and delete-entry: does the wiki place its `reason` names exist? A stale entry names what is gone instead, which CL checks. An action that loses text, or whose place does not exist, is a finding.
- **XF, cross-file duplication.** For each action with `grounds: cross-file-duplicate`: the file at `owner_path` says the same as `before`, with the same detail; `after` keeps every detail of the copy's own case that the owner lacks; the file and the heading its pointer names exist; there is no pointer where the reader already has the owner loaded; and none of the `## Exceptions` in `.claude/skills/gaia/references/cleanse/cross-file.md` applies. Anything that fails is a finding.

**A second opinion on conflicts.** For each CF finding, dispatch one more `general-purpose` agent that decides the same conflict without seeing the first answer. It writes `[{"real": <true | false>, "right_source": "<file:line>"}]` to an output file of its own, checked with `--expect-count 1`. The action stays only when both say the conflict is real and name the same source as right. Otherwise drop it.

## Correct the report

Edit the report yourself:

- **One wrong action**: remove its block, or correct it when the lens gave the right target or reason. A delete or shrink that a lens could not confirm is removed. A lens that does not cover an action has not failed to confirm it.
- **A contradiction CF found on a KEEP-LOCAL or NO-MATCH entry**, once the second agent agrees: add the action that `.claude/skills/gaia/references/cleanse/research.md` prescribes for a conflict, and change that entry's coverage line to CONFLICT.
- **A whole class judged wrongly**, such as every stale entry being a rename: dispatch Stage 1 again with the findings added to its prompt (on a cross-file report the assembler, with the same verdict files), delete the first report once the new one exists under another name, and run this round once more on the new one. Only once.

Then set `audit_hardened: true`.
