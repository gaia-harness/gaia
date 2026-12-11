---
type: concept
status: active
created: 2026-11-24
updated: 2026-12-10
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
- `usage_line_five_hour` and `usage_line_seven_day` (whole number from 1 to 100, optional, default 90): the usage line of the 5-hour and the 7-day window at or past which `/gaia-next` takes no job ([[GAIA Next]]). They read whatever the switch says, on, off or expired. A file holding only line fields is valid for the lines and reads as switch off. An unknown key anywhere in the file voids both lines, and they read 90. A line field that is not a whole number from 1 to 100 reads 90 and never makes the switch malformed.

## Turning it on and off

Run these in your own terminal from the main checkout's root. Never run them through Claude: not as a request to Claude, not as a `!` command, not as a typed prompt line. A typed-prompt recorder is ruled out on purpose: a `/loop`, `ScheduleWakeup` or `CronCreate` prompt is Claude-authored and fires `UserPromptSubmit` like a typed one, with no field that tells them apart.

On for 8 hours (change `8` to set the length, and `may_merge` to `true` to let the run merge). It merges into an existing file, so a line field stays:

```
f=.gaia/local/protected/autonomy.json && mkdir -p .gaia/local/protected && { [ -f "$f" ] || echo '{}' > "$f"; } && jq --argjson hours 8 'del(.audit_extra_units_per_pr, .audit_units_pool) + {enabled: true, expires_at: (now + $hours * 3600 | todate), may_merge: false}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Off. It removes the switch fields and the two retired audit keys, and keeps any line field:

```
f=.gaia/local/protected/autonomy.json && jq 'del(.enabled, .expires_at, .may_merge, .audit_extra_units_per_pr, .audit_units_pool)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
```

Set a usage line (change the field name and the number). It creates the file as `{"usage_line_five_hour": 80}` when there is none:

```
f=.gaia/local/protected/autonomy.json && mkdir -p .gaia/local/protected && { [ -f "$f" ] || echo '{}' > "$f"; } && jq 'del(.audit_extra_units_per_pr, .audit_units_pool) | .usage_line_five_hour = 80' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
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

## Version skew

A checkout still running an older reader (a linked worktree branched before this reader, an adopter not yet updated, a revert) reads a file carrying a usage line field as malformed, so switch off. Write the line fields only once every checkout using the switch runs this reader; removing them restores an older reader's live switch.

The reader does not know the keys `audit_extra_units_per_pr` and `audit_units_pool`, so a file holding either reads as switch off and both usage lines read the default `90`. The On and usage-line commands under [[#Turning it on and off]] drop them too.

## The SessionStart notice

`.claude/hooks/autonomy-session-start.sh` shows the person and Claude that the session is unattended, with `expires_at` and `may_merge`, whenever the switch is live at session start. It is silent otherwise.

## The question gate

`.claude/hooks/autonomy-gate.sh` keeps an unattended run from stalling on a prompt. While the switch is live it denies every `AskUserQuestion`, and the denial tells Claude what to do instead:

- **Take the recommendation.** A question with exactly one option ending ` (Recommended)` is answered with that option.
- **Park.** A question whose header is on the human-only list, a question with no recommended option or more than one, and a question whose recommended option is a merge (a label whose first word is `Merge`, in any case) while `may_merge` is not `true`: Claude runs `.gaia/scripts/autonomy-park.sh` with the reason code the denial names, and stops. On the default branch, or on a detached HEAD (in the `session-<session id>` run folder, with the tree's path), the park saves its state and marker without a push or a comment, and an interactive `/gaia-next` offers it before its queue, the default branch's park first ([[GAIA Next#The queue]]). A second park in that folder while the first's marker stands is refused, and the denial then has Claude leave the step undone and name what needs a human in its final message.

Without `jq` the gate cannot read the switch, and the park script cannot run, so the gate refuses every `AskUserQuestion` unless the switch file is absent; the refusal has Claude leave the step undone and say that `jq` must be installed.

The human-only list is `.gaia/autonomy-human-only-headers.json`.

`.gaia/autonomy-park-reasons.json` defines each park reason code and what it requires. `autonomy-park.sh` refuses with exit 2, before it checks any input, a caller whose environment holds `GAIA_AUDIT_CHILD=1`. The audit driver sets it on every model child it starts, so a model child cannot park an audit. A caller that carries it reports what blocked it in its reply, even when a hook's denial tells it to park.

### Self-governing files

Under the switch, a write to a file that governs the harness itself parks too. A prompt would stall the run, and allowing the write would let the run change its own guards. The set lives in `.gaia/autonomy-protected-paths.json`: `root` globs apply at the repository root, `package` globs under each package the registry lists. A path resolves to the checkout holding it, so a linked worktree's copy is in the set too. The set includes the gate's own data files, the libraries the gate sources directly (the hook libraries under `.claude/hooks/`, `main-root-lib.sh` and `autonomy-lib.sh`), and `audit-loop-state-lib.sh`, though not every library that one sources. The set also holds every file `gaia audit` reads or runs to judge a change: its prompts, checklists, scripts and agent definitions, and the libraries those scripts source. The driver loads them from the merge base, agent definitions included (passed on the command line), so a branch's edit to those files never judges that branch, and the set keeps an unattended fix from merging a weakened copy for the next audit. Each audit child runs in the audited root but loads the merge base's `CLAUDE.md`, `.claude/rules` and project settings and hooks, never the audited tree's. The gate reads Edit, Write, MultiEdit and NotebookEdit paths, and Bash and Monitor commands as far as the shared write parsers go. A glob or brace word in a command is expanded from the session's working directory and each match checked. A directory named literally counts when a file inside it would. A matched directory counts when a protected path can lie under it, and so does a matched checkout root, `.claude/worktrees`, or a protected folder in a linked worktree. A `cp` or `mv` that is the whole command is judged by what lands in its matched destination folder, whether or not that folder holds protected paths. A relative glob or brace word in a command that holds `cd`, `pushd`, `popd` or `env -C` anywhere (or a `$'...'` string with a hex, octal or Unicode escape, which can spell one), and matches nothing protected from the session's directory, counts as a part the gate could not read. A brace word past the pattern cap counts as protected. A glob or brace word holding a `$` expansion, a command substitution or a leading `~` the shell would expand parks when it names a guarded spelling; one with a `**` segment on a bash without globstar (3.2) parks when it names a guarded spelling or another of its patterns reaches a protected path. Otherwise either counts as a part the gate could not read. A Bash or Monitor command with no write in its text, and no assigned variable that could assemble one, is cleared ahead of the full statement-by-statement reading (`.claude/hooks/lib/autonomy-clearance.sh`, whose header states the conditions); every other command gets that full reading. A Bash or Monitor command the gate stops reading at its assignment or expansion caps, or holding a part it could not read, and in which no reading finds a protected write, is denied without parking: the denial has Claude redo the change with Edit or Write.

### The decision log

`<main checkout>/.gaia/local/protected/autonomy-log.jsonl` records every option the gate told Claude to take and every merge the merge gate allowed (header `Unattended merge`), one JSON object per line: `time`, `session_id`, `branch`, `header`, `option`. Each hook writes its entry before it lets the action through, so the record never depends on Claude. A failed write parks or denies instead. The log is main-anchored, so every worktree's decisions land in one file, and it sits in the protected folder, so Claude cannot rewrite it.

## The merge

With `may_merge` not `true`, `.claude/hooks/pr-merge-audit-check.sh` denies every `gh pr merge` while the switch is live and the run parks with reason `merge-ready`; with `true`, the audit gate decides as it does attended ([[PR Merge Workflow#4. Merge]]).

## The guard and its accepted residuals

`.claude/hooks/block-audit-loop-write.sh` guards everything under `.gaia/local/protected/` by placement, so it denies Claude's Edit, Write, MultiEdit, Bash and Monitor writes that name the switch, in the main-checkout and worktree spellings. The guard stops drift, not an adversary. These stay open on purpose:

- a path held in a variable
- `cd` into the folder, then a relative name
- a `..` hop that skips the guard's pre-filter
- `eval` and `bash -c` wrappers
- a script Claude writes that never names the file

`NotebookEdit` is not a write path: it refuses any file that is not `.ipynb`.
