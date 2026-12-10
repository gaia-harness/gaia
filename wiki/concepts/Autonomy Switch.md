---
type: concept
status: active
created: 2026-11-24
updated: 2026-12-05
tags: [concepts, autonomy]
---

# Autonomy switch

A run is unattended when no human can answer it: the switch file below is live, or the run is headless (`claude -p`, a scheduled task that starts its own session with no one at the keyboard). A `/loop` alone is not, even at a fixed interval: its `CronCreate` job fires inside the interactive session, so with the switch off a human answers its questions. Only a human writes the switch file, from their own terminal, and Claude can't set it for itself. Autonomy is off by default: GAIA ships no switch file, and the maintainer repo reads it exactly as an adopter project does.

## The file

`<main checkout>/.gaia/local/protected/autonomy.json`. A linked worktree reaches it through its `.gaia/local` symlink, so the switch is **checkout-wide**: while it is live, every session in the main checkout and in every linked worktree is unattended. No session is bound to it; the SessionStart notice below is how a session learns it.

Fields, all required unless marked:

- `enabled` (boolean): the switch.
- `expires_at` (UTC timestamp, `YYYY-MM-DDTHH:MM:SSZ`): from then on the file reads as off.
- `may_merge` (boolean): whether an unattended run may merge an audited pull request.
- `audit_extra_units_per_pr` (whole number, optional): the most extra audit units the budget may answer for a single pull request. One unit is one grant window.
- `audit_units_pool` (whole number, optional): audit units shared by every pull request under this file. The audit loop records the spend ([[#The audit budget]]); nothing writes it here.
- `usage_line_five_hour` and `usage_line_seven_day` (whole number from 1 to 100, optional, default 90): the usage line of the 5-hour and the 7-day window at or past which `/gaia-next` takes no job ([[GAIA Next]]). They read whatever the switch says, on, off or expired. A file holding only line fields is valid for the lines and reads as switch off. An unknown key anywhere in the file voids both lines, and they read 90. A line field that is not a whole number from 1 to 100 reads 90 and never makes the switch malformed.

## Turning it on and off

Run these in your own terminal from the main checkout's root. Never run them through Claude: not as a request to Claude, not as a `!` command, not as a typed prompt line. A typed-prompt recorder is ruled out on purpose: a `/loop`, `ScheduleWakeup` or `CronCreate` prompt is Claude-authored and fires `UserPromptSubmit` like a typed one, with no field that tells them apart.

On for 8 hours (change `8` to set the length, and `may_merge` to `true` to let the run merge). It merges into an existing file, so a line field stays:

```
f=.gaia/local/protected/autonomy.json && mkdir -p .gaia/local/protected && { [ -f "$f" ] || echo '{}' > "$f"; } && jq --argjson hours 8 '. + {enabled: true, expires_at: (now + $hours * 3600 | todate), may_merge: false, audit_extra_units_per_pr: 1, audit_units_pool: 3}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Off. It removes only the switch fields and keeps any line field:

```
f=.gaia/local/protected/autonomy.json && jq 'del(.enabled, .expires_at, .may_merge, .audit_extra_units_per_pr, .audit_units_pool)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Set a usage line (change the field name and the number). It creates the file as `{"usage_line_five_hour": 80}` when there is none:

```
f=.gaia/local/protected/autonomy.json && mkdir -p .gaia/local/protected && { [ -f "$f" ] || echo '{}' > "$f"; } && jq '.usage_line_five_hour = 80' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Each command writes through a temporary file, so a jq failure leaves the file as it was.

No hook, script or CLI verb writes the file, and nothing counts it down.

## How it reads

`.gaia/scripts/autonomy-lib.sh` is the only reader. Every unattended behaviour sources it, and nothing else parses the file.

- `autonomy_active [directory]` returns 0 when the switch is live for the checkout holding `directory`.
- `autonomy_field <name> [directory]` prints one validated field of a live switch, and nothing, with status 1, when it is off.
- `autonomy_usage_line <five_hour|seven_day> [directory]` prints one usage line, a whole number from 1 to 100, and `90` for every other case: no file, a misplaced file, a non-object, an unknown key, or an absent or invalid field. It never looks at the switch fields.

Expiry is read against the clock on every call, never cached at session start. Each of these reads as **not autonomous**, the same answer, never an error that stops a session:

- no file, or `enabled: false`, or `expires_at` in the past
- a malformed file: not one JSON object, an unknown field (the two usage line fields are known), a missing required field, a wrong type, or a timestamp in any other form or naming an impossible date
- a symlinked file or `protected` folder, a symlinked `.gaia` or `.gaia/local` in the main checkout, a missing `jq`, or a directory whose main checkout can't be resolved

The two `audit_*` fields are the exception to malformed: missing, non-integer or negative reads as `0` (no budget is spent) and the file stays valid, so autonomy stays on without a budget.

## Version skew

A checkout still running an older reader (a linked worktree branched before this reader, an adopter not yet updated, a revert) reads a file carrying a usage line field as malformed, so switch off. Write the line fields only once every checkout using the switch runs this reader; removing them restores an older reader's live switch.

## The SessionStart notice

`.claude/hooks/autonomy-session-start.sh` shows the person and Claude that the session is unattended, with `expires_at` and `may_merge`, whenever the switch is live at session start. It is silent otherwise.

## The question gate

`.claude/hooks/autonomy-gate.sh` keeps an unattended run from stalling on a prompt. While the switch is live it denies every `AskUserQuestion`, and the denial tells Claude what to do instead:

- **Take the recommendation.** A question with exactly one option ending ` (Recommended)` is answered with that option.
- **Park.** The pinned audit checkpoint question, a question whose header is on the human-only list, a question with no recommended option or more than one, and a question whose recommended option is a merge (a label whose first word is `Merge`, in any case) while `may_merge` is not `true`: Claude runs `.gaia/scripts/autonomy-park.sh` with the reason code the denial names, and stops. On the default branch the park saves its state and marker without a push or a comment, and an interactive `/gaia-next` offers it first ([[GAIA Next#The queue]]). A second park there while the first's marker stands is refused. On a detached HEAD, or when a park is already pending on the default branch, every denial but the checkpoint's has Claude leave the step undone and name what needs a human in its final message.

The human-only list is `.gaia/autonomy-human-only-headers.json`. The checkpoint question is recognised by its whole content, never by its header.

`.gaia/autonomy-park-reasons.json` defines each park reason code and what it requires. `autonomy-park.sh` refuses with exit 2, before it checks any input, a caller whose environment holds `GAIA_AUDIT_CHILD=1`. The audit driver sets it on every model child it starts, so a model child cannot park an audit. A caller that carries it reports what blocked it in its reply, even when a hook's denial tells it to park.

### Self-governing files

Under the switch, a write to a file that governs the harness itself parks too. A prompt would stall the run, and allowing the write would let the run change its own guards. The set lives in `.gaia/autonomy-protected-paths.json`: `root` globs apply at the repository root, `package` globs under each package the registry lists. A path resolves to the checkout holding it, so a linked worktree's copy is in the set too. The set includes the gate's own data files and the libraries the gate sources directly (the hook libraries under `.claude/hooks/`, `main-root-lib.sh`, `autonomy-lib.sh` and `audit-loop-state-lib.sh`). Not every library `audit-loop-state-lib.sh` sources is in it. The set also holds every file `gaia audit` reads or runs to judge a change: its prompts, checklists, scripts and agent definitions, and the libraries those scripts source. The driver loads them from the merge base, agent definitions included (passed on the command line), so a branch's edit to those files never judges that branch, and the set keeps an unattended fix from merging a weakened copy for the next audit. Each audit child runs in the audited root but loads the merge base's `CLAUDE.md`, `.claude/rules` and project settings and hooks, never the audited tree's. The gate reads Edit, Write, MultiEdit and NotebookEdit paths, and Bash and Monitor commands as far as the shared write parsers go. A Bash or Monitor command with no write in its text, and no assigned variable that could assemble one, is allowed after a check whose cost grows linearly with its length (`.claude/hooks/lib/autonomy-clearance.sh`, whose header states the conditions); every other command gets the full statement-by-statement reading. A Bash or Monitor command the gate stops reading at its assignment or expansion caps, and in which no reading finds a protected write, is denied without parking: the denial has Claude redo the change with Edit or Write.

### The decision log

`<main checkout>/.gaia/local/protected/autonomy-log.jsonl` records every option the gate told Claude to take, every audit unit the budget spent (header `Audit budget`) and every merge the merge gate allowed (header `Unattended merge`), one JSON object per line: `time`, `session_id`, `branch`, `header`, `option`. Each hook writes its entry before it lets the action through, so the record never depends on Claude. A failed write parks or denies instead. The log is main-anchored, so every worktree's decisions land in one file, and it sits in the protected folder, so Claude cannot rewrite it.

The audit's PR-body sections (`audit-dispositions-check.sh pr-sections`) include the branch's entries under `## Decided unattended`, one `header: option` line each (`.gaia/scripts/audit-decided-unattended-lib.sh`). An entry whose text fails the secret screen or the machine-local reference screen (`.gaia/scripts/machine-local-ref-lib.sh`) is withheld and counted. A branch with no entries gets no section. The backstop state reaper drops an entry once no local branch or worktree maps onto its branch and the entry is older than the `autonomy-decision-log` registry row's window.

## The audit budget

The two `audit_*` fields are spent only by the audit loop the merge workflow no longer runs, whose bound hook is not registered, so nothing spends them; `gaia audit run` has no checkpoint. In that loop, `.claude/hooks/audit-loop-bound.sh` spends one unit in place of a grant, only after its own automatic continue declines (the rule is in `.gaia/scripts/audit-loop-automatic-lib.sh`'s header) and still bounded by the hard round cap, under the rule its header states (`THE AUTONOMY BUDGET`). The spend lives in `<main checkout>/.gaia/local/protected/audit-budget/`, one record per switch content, written only by that hook (`.gaia/scripts/audit-budget-lib.sh`). The per-PR limit counts the units a branch spent before its pull request linked as well as after. The pool is shared by every branch under one switch, and rewriting the switch starts a fresh budget. A human edit of a usage line field rewrites the file, so it starts a fresh budget like any other rewrite. The PR body's `## Audit rounds` line reports the units spent as `budget grants:`, apart from `human grants:` and `automatic grants:`.

## The merge

With `may_merge` not `true`, `.claude/hooks/pr-merge-audit-check.sh` denies every `gh pr merge` while the switch is live and the run parks with reason `merge-ready`; with `true`, the audit gate decides as it does attended ([[PR Merge Workflow#4. Merge]]).

## The guard and its accepted residuals

`.claude/hooks/block-audit-loop-write.sh` guards everything under `.gaia/local/protected/` by placement, so it denies Claude's Edit, Write, MultiEdit, Bash and Monitor writes that name the switch, in the main-checkout and worktree spellings. Like the audit-loop allowance in the same folder, the guard stops drift, not an adversary. These stay open on purpose:

- a path held in a variable
- `cd` into the folder, then a relative name
- a `..` hop that skips the guard's pre-filter
- `eval` and `bash -c` wrappers
- a script Claude writes that never names the file

`NotebookEdit` is not a write path: it refuses any file that is not `.ipynb`.
