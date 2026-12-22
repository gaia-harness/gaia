---
type: concept
status: active
created: 2026-11-24
updated: 2026-12-13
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

`.gaia/scripts/autonomy-lib.sh` is the authoritative reader, which every unattended behaviour sources. The gate, sweep and session-start hooks also check the file themselves, to exit early when the switch cannot be live, and the gate and sweep to tell whether it is off when a library will not load.

- `autonomy_active [directory]` returns 0 when the switch is live for the checkout holding `directory`.
- `autonomy_field <name> [directory]` prints one validated field of a live switch, and nothing, with status 1, when it is off.
- `autonomy_usage_line <five_hour|seven_day> [directory]` prints one usage line, a whole number from 1 to 100, and `90` for every other case: no file, a misplaced file, a non-object, an unknown key, or an absent or invalid field. It never looks at the switch fields.

Expiry is read against the clock on every call, never cached at session start. Each of these reads as **not autonomous**, the same answer, never an error that stops a session:

- no file, or `enabled: false`, or `expires_at` in the past
- a malformed file: not one JSON object, an unknown field (the two usage line fields are known), a missing required field, a wrong type, or a timestamp in any other form or naming an impossible date
- a symlinked file or `protected` folder, a symlinked `.gaia` or `.gaia/local` in the main checkout, a missing `jq` (what the gate and the sweep then refuse: [[#Self-governing files]]), or a directory whose main checkout can't be resolved (what the sweep then refuses: the same section)

## Version skew

A checkout still running an older reader (a linked worktree branched before this reader, an adopter not yet updated, a revert) reads a file carrying a usage line field as malformed, so switch off. Write the line fields only once every checkout using the switch runs this reader; removing them restores an older reader's live switch.

The reader does not know the keys `audit_extra_units_per_pr` and `audit_units_pool`, so a file holding either reads as switch off and both usage lines read the default `90`. The On and usage-line commands under [[#Turning it on and off]] drop them too.

## The SessionStart notice

`.claude/hooks/autonomy-session-start.sh` shows the person and Claude that the session is unattended, with `expires_at` and `may_merge`, whenever the switch is live at session start. It is silent otherwise.

## The question gate

`.claude/hooks/autonomy-gate.sh` keeps an unattended run from stalling on a prompt. While the switch is live it denies every `AskUserQuestion`, and the denial tells Claude what to do instead:

- **Take the recommendation.** A question with exactly one option ending ` (Recommended)` is answered with that option.
- **Park.** A question whose header is on the human-only list, a question with no recommended option or more than one, and a question whose recommended option is a merge (a label whose first word is `Merge`, in any case) while `may_merge` is not `true`: Claude runs `.gaia/scripts/autonomy-park.sh` with the reason code the denial names, and stops. On the default branch, or on a detached HEAD (in the `session-<session id>` run folder, with the tree's path), the park saves its state and marker without a push or a comment, and an interactive `/gaia-next` offers it before its queue, the default branch's park first ([[GAIA Next#The queue]]). A second park in that folder while the first's marker stands is refused, and the denial then has Claude leave the step undone and name what needs a human in its final message.

The human-only list is `.gaia/autonomy-human-only-headers.json`.

`.gaia/autonomy-park-reasons.json` defines each park reason code and what it requires. `autonomy-park.sh` refuses with exit 2, before it checks any input, a caller whose environment holds `GAIA_AUDIT_CHILD=1`. The audit driver sets it on every model child it starts, so a model child cannot park an audit. A caller that carries it reports what blocked it in its reply, even when a hook's denial tells it to park.

### Self-governing files

Under the switch, a change to a file that governs the harness itself parks the run. A prompt would stall the run, and letting the change stand would let the run rewrite its own guards. The set lives in `.gaia/autonomy-protected-paths.json`: `root` globs apply at the repository root, `package` globs under each package the registry lists. A path resolves to the checkout holding it, so a linked worktree's copy is in the set too. The set holds every file a protected file sources or executes, transitively, and the git hooks under `.githooks/`. It also holds every file `gaia audit` reads or runs to judge a change: its prompts, checklists, scripts and agent definitions, and [[Machinery Threat Model]]. The driver loads them from the merge base, agent definitions included (passed on the command line), so a branch's edit to those files never judges that branch, and the set keeps an unattended fix from merging a weakened copy for the next audit. Each audit child runs in the audited root but loads the merge base's `CLAUDE.md`, `.claude/rules` and project settings and hooks, never the audited tree's.
<!-- gaia:maintainer-only:start -->
GAIA's own repo keeps the entries only it has under a third key, `maintainerRoot`, read like `root`; the release strips it, since the shipped set may not name a release-excluded path. `.gaia/tests/hooks/autonomy-protected-closure.bats` fails on a callee the set misses.
<!-- gaia:maintainer-only:end -->

Two hooks hold the set. The sweep reads a command only to let the bare park command through, and judges every other call by its effect.

- **The edit arm** (`.claude/hooks/autonomy-gate.sh`): an Edit, Write, MultiEdit or NotebookEdit path in the set is denied with the park command, so the write never happens.
- **The sweep** (`.claude/hooks/autonomy-sweep.sh`): judges what a call did to the set on disk, before every tool call, after every Bash call, and at the session's edges. The first call under each `expires_at` and `may_merge` pair of a live switch file (a usage line edit starts no new one) records every tree's HEAD and its uncommitted protected content, so the human's uncommitted work is trusted. Where explained commits later change a file that work covers, the trusted content is the two merged; when they do not merge, it is the human's work, which a restore names in its refusal. A recording that reaches its time bound keeps what it has, parks, and a later call records the rest. A change no commit explains is saved to git's object database, the trusted content is restored, and the run parks: the refusal names the saved blob and the command that reapplies it, and names a staged blob it unstages the same way. The saved blobs and the recorded copies are named under `refs/gaia/autonomy-saved/`, so git's gc keeps them until the next switch epoch's recording drops the earlier names. What a restore saved or unstaged is also named under `refs/gaia/autonomy-restored/`, which only a human removes, so its reapply command keeps working past the epoch. Until the park runs, every call but a read and the park command is refused; a hold an earlier epoch left is dropped when the next epoch is recorded. A merge, rebase, cherry-pick or revert in progress explains the protected content it wrote, whether it stopped on a conflict elsewhere or ran with `--no-commit`, unless a commit to that path is unexplained; one whose result git cannot compute explains nothing, and a protected path it left conflicted parks without a restore, unless it stands on disk and in the index as the epoch's recording had it. The per-machine, gitignored react-doctor skill (`.claude/skills/react-doctor/` in any package), which `install-react-doctor.sh --refresh` rewrites, is not swept, nor is an untracked editor or OS artifact (a swap, backup or lock file, `.DS_Store`), but a file git tracks is. A call whose working directory is in another repository is swept against the tree holding the hook. When the sweep cannot load a library it needs or resolve the main checkout, it still lets the bare `git merge --abort` (or rebase, cherry-pick, revert) through, so a conflicted library can be backed out. A branch carrying an unexplained commit to the set is parked without a push. The hook header states what counts as explained. While the switch is live, `.githooks/pre-commit` also runs the sweep to refuse Claude's commit of a protected change, so one call cannot commit and push it before a sweep sees it; a human's own commit is never refused. A commit git makes without that hook (`revert`, `cherry-pick`, `am`) is held by the next sweep, which can come after a push made in the same call.

A worktree session's sweep also covers the main checkout, once per call at PreToolUse: a write into the main checkout during a call is caught at the next call's PreToolUse, as a background writer's is, or at Stop and SubagentStop, which sweep the main checkout too. So a human who edits a protected file in the main checkout during an unattended run parks an unattended worktree lane: the next worktree session to make a call or stop restores the edit (its content kept as a blob) and parks, and the others find main restored and go on. A local commit of the edit is treated the same way. Turn the switch off before editing a protected file there, or commit and push the edit to the default branch before any session's next call.

Any error the sweep cannot verify past (a failed git call, an unreadable baseline) refuses the call and parks. With the switch file present and `jq` missing, every call but a read is refused, since without `jq` the switch cannot be read and reading it as off would turn the gate off. The refusal says to leave the step undone and stop, not park: the park needs `jq` too. A library the gate or the sweep cannot load refuses only while `jq` reads the switch as live, so a broken library never holds a session whose switch is off or expired. The exception is a tree whose own `.gaia/local` does not answer (it answers when it resolves to a directory and is a symlink, as a linked worktree's is, or sits in the main checkout): there the switch cannot be found when `main-root-lib.sh` will not load, so the gate refuses the calls it judges and, in a git checkout, the sweep every call but a read and the bare abort, as it does when the main checkout will not resolve.

Two residuals stay, by design:

- A protected file a Bash call changes stays changed for the rest of that call; the next sweep restores it.
- A rewrite of the project settings reaches the hook registrations about a second after the write. The sweep blocks the change on `ConfigChange`, but the next call may still run on the old hooks.

### The decision log

`<main checkout>/.gaia/local/protected/autonomy-log.jsonl` records every option the gate told Claude to take, every merge the merge gate allowed (header `Unattended merge`), every change the sweep restored (header `Protected change restored`) and every commit it held (header `Protected commit held`), one JSON object per line: `time`, `session_id`, `branch`, `header`, `option`. The gate and the merge gate write their entry before they let the action through, so the record never depends on Claude, and a failed write parks or denies instead. The sweep's entry is best effort: its park does not depend on it. The log is main-anchored, so every worktree's decisions land in one file, and it sits in the protected folder, so Claude cannot rewrite it.

## The merge

With `may_merge` not `true`, `.claude/hooks/pr-merge-audit-check.sh` denies every `gh pr merge` while the switch is live and the run parks with reason `merge-ready`; with `true`, the audit gate decides as it does attended ([[PR Merge Workflow#4. Merge]]).

## The guard and its accepted residuals

`.claude/hooks/block-audit-loop-write.sh` guards everything under `.gaia/local/protected/` by placement, so it denies Claude's Edit, Write, MultiEdit, Bash and Monitor writes that name the switch, in the main-checkout and worktree spellings. The guard stops drift, not an adversary. What machinery in general defends against: [[Machinery Threat Model]]. The sweep does not check this folder, since hooks write there during a run, so these stay open on purpose for it:

- a path held in a variable
- `cd` into the folder, then a relative name
- a `..` hop that skips the guard's pre-filter
- `eval` and `bash -c` wrappers
- a script Claude writes that never names the file

None of them reaches the rest of the protected set while the switch is live: the sweep judges the effect on disk ([[#Self-governing files]]). The sweep's own baseline is also held in git under `refs/gaia/`, so removing or rewriting it refuses and parks.

`NotebookEdit` is not a write path: it refuses any file that is not `.ipynb`.
