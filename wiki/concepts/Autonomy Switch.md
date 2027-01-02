---
type: concept
status: active
created: 2026-11-24
updated: 2027-01-03
tags: [concepts, autonomy]
---

# Autonomy switch

A run is unattended when no person can answer it: the switch below is live, or the run is headless (`claude -p`, or a scheduled task that starts its own session). A `/loop` in an interactive session with the switch off is attended, at a fixed interval too.

Only a person turns the switch on or off, from their own terminal. The same file holds their usage percentages, which `/gaia-limits` also sets. Claude never sets or changes the file, and never runs the commands below, whoever asks. GAIA ships without the file, so autonomy is off by default.

## The file

`<main checkout>/.gaia/local/protected/autonomy.json`. While it is live, every session in the main checkout and in every linked worktree is unattended.

- `enabled` (boolean).
- `expires_at` (UTC, `YYYY-MM-DDTHH:MM:SSZ`): the switch is off from then on.
- `may_merge` (boolean): whether an unattended run may merge an audited pull request.
- `usage_line_five_hour`, `usage_line_seven_day` (optional, whole number from 1 to 100, default 90): the red percentage of that usage window.
- `usage_yellow_five_hour`, `usage_yellow_seven_day` (optional, whole number from 1 to 100, default 75): the yellow one.

The four percentages count whether the switch is on or off. What they do, and the command that sets them: [[Usage Limits#The percentages]].

The first three are required. A file that is missing, expired, malformed or a symlink reads as off, and so does one with an unknown field, whose percentages then count as their defaults too. A checkout on a GAIA version from before one of these fields reads a file that has it as off.

Scripts read the switch only through `.gaia/scripts/autonomy-lib.sh`, whose header lists the functions.

## Turning it on and off

For the person, in their own terminal, from the main checkout's root. Not through Claude, not with `!`, not as a prompt.

On for 8 hours. Change `8` for another length, and `may_merge` to `true` to let the run merge:

```
f=.gaia/local/protected/autonomy.json && mkdir -p .gaia/local/protected && { [ -f "$f" ] || echo '{}' > "$f"; } && jq --argjson hours 8 'del(.audit_extra_units_per_pr, .audit_units_pool) + {enabled: true, expires_at: (now + $hours * 3600 | todate), may_merge: false}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Off:

```
f=.gaia/local/protected/autonomy.json && jq 'del(.enabled, .expires_at, .may_merge, .audit_extra_units_per_pr, .audit_units_pool)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

## The question gate

While the switch is live, `.claude/hooks/autonomy-gate.sh` denies every `AskUserQuestion` and says what to do instead:

- **Take the recommended option**, when exactly one option is marked ` (Recommended)`.
- **Park**: run the `.gaia/scripts/autonomy-park.sh` command that the denial gives, and stop. This is the answer when no option or more than one is recommended, when the header is in `.gaia/autonomy-human-only-headers.json`, and when the recommended option is a merge while `may_merge` is not `true`.

The reasons for a park are in `.gaia/autonomy-park-reasons.json`. A park on the default branch pushes nothing; the next interactive `/gaia-next` offers it first ([[GAIA Next#The queue]]).

### Sub-agents

A sub-agent never parks: a park ends the whole run, and only the main session decides that. Where the main session would get the park command, a sub-agent is told to stop and report what needs a human, and a park it tries is refused. Everything else that is denied, undone or held is the same for both.

When a sub-agent reports such a refusal, do one of these:

- **The report says a tree is held** (a change was undone, a protected path is conflicted, or the protected set could not be checked):
  - It is the tree you work in: park it, with the command your next refused call gives.
  - It is another tree, and the job cannot finish without the change: park your own tree, and name the held tree and the change in the detail: `bash .gaia/scripts/autonomy-park.sh --reason question --detail '<text>'`, with `--pr <n>` when your branch has a pull request. The detail can be posted on a pull request, so name the held tree by its path from the main checkout (`.claude/worktrees/<name>`), never by the absolute path the report gives. Never park the held tree: a sub-agent's branch is usually one `/gaia-next` does not look at.
  - It is another tree, and the job can finish without the change: finish, and name the skipped change in your final summary to the user. Nothing forces you to act on that report. The hold stays on that tree only, until the switch is off, expires or is set again. If the worktree is gone, it needs no park.
- **The report says the hold could not be written**: a later call in that tree may run instead of being refused with the park command. Before any other call, act as for a held tree; to park the tree you work in, run the command above. Say in the detail or the final summary that a human must make `.gaia/local` in the main checkout writable.
- **The call was only denied**: nothing changed. Finish the job without that step and name it in your final summary to the user, or park.

A `claude -p` child is a main session of its own, so it can park, except a model child of `gaia audit run`.

### Self-governing files

An unattended run must not change the files that govern GAIA itself: those in `.gaia/autonomy-protected-paths.json`. The gate denies the edit. A change made in any other way is undone by `.claude/hooks/autonomy-sweep.sh`, which saves the content first and names the command that brings it back. Either way the main session parks the run; for a sub-agent, see [[#Sub-agents]]. The sweep's header has the details.
<!-- gaia:maintainer-only:start -->
GAIA's own repo keeps the entries only it has under the key `maintainerRoot`, which the release strips. `.gaia/tests/hooks/autonomy-protected-closure.bats` fails when a protected file calls one that is not in the set.
<!-- gaia:maintainer-only:end -->

This holds for a person's edits too: one made in the main checkout during an unattended run is undone, and the session that finds it parks. Turn the switch off first, or commit and push the edit to the default branch before any session's next call.

### The decision log

`<main checkout>/.gaia/local/protected/autonomy-log.jsonl` has a line for each option taken, each merge allowed, and each change undone or commit held.

## The merge

With `may_merge` not `true`, every `gh pr merge` is denied and the main session parks the run as `merge-ready` ([[#Sub-agents]] for a sub-agent's). With `true`, the merge rules are the same as in an attended run ([[PR Merge Workflow#4. Merge]]), except that the merge hook asks nobody. It skips the approval that page's **Approval before a merge** describes. Where `project_mode` is `team` and `merge_approval` is `true`, or the hook cannot read them, it denies a merge that GitHub neither holds for a review nor shows as approved.

`--admin` merges past the rules GitHub has for the branch. The merge hook decides about it by who can answer, for a pull request in another repository too:

- **The switch is live:** it denies the merge, whatever the project's settings.
- **The switch is off and the session is not the terminal CLI** (`claude -p`, a scheduled task, Claude Desktop, an IDE extension): it asks, whatever the project's settings. With nobody present, Claude Code refuses the merge.
- **The switch is off, in the terminal CLI:** the project's settings decide ([[PR Merge Workflow#4. Merge]]); they do not cover another repository's pull request.

## The guard and its accepted residuals

`.claude/hooks/block-audit-loop-write.sh` denies Claude's writes under `.gaia/local/protected/`. It stops mistakes, not an attacker ([[Machinery Threat Model]]), so these ways around it stay open on purpose: a path in a variable, a `cd` into the folder, a `..` in the path, `eval` or `bash -c`, and a script that does not name the file.
