---
type: concept
status: active
created: 2026-11-24
updated: 2026-12-31
tags: [concepts, autonomy, commands]
---

# GAIA Next

`/gaia-next` runs one GAIA job per run and says when no work remains, so a `/loop` can drive GAIA. `.claude/loop.md` holds the one line ``Run `/gaia-next`.``: a bare `/loop`, or `/loop` with only an interval, runs that file in place of both the built-in prompt and the user's own `~/.claude/loop.md`, and re-reads it each iteration. The command is model-invocable on purpose: a scheduled fire runs only skills Claude may invoke itself, so `disable-model-invocation` would leave `/loop` unable to run it.

## The queue

`.gaia/scripts/gaia-next.sh pick` picks the job, reading state and changing none; its header owns the output shapes. The context band check runs before every tier below, and the usage pause check runs after it (`## Ending`). The order:

1. **A park on the default branch or a detached HEAD**: interactive runs only. An unattended run denied on the default branch has no work branch, so `.gaia/scripts/autonomy-park.sh` saves its `## Parked` section and marker in the default branch's run folder instead, with no push and no comment. The run reads that section, resumes with the user, and removes the marker once the question is settled. The marker's head never releases it, since the default branch moves under every merge. A second park there while the marker stands is refused, so a park cannot replace a saved question that is still open. A park on a detached HEAD has no branch either: it saves the same way in its session's `session-<session id>` run folder, with the tree's path, and is offered next.
2. **An open pull request** you authored whose branch exists in this clone. Tending it means fixing failing checks and acting on review comments, then driving it through [[PR Merge Workflow]]. The job runs in the linked worktree holding the branch, or one `gaia-next.sh worktree` adds, never in the main checkout: the main-checkout hop guard would deny checking the default branch back out.
3. **A stopped debt fix**: a claimed issue whose local debt branch has never had a pull request in any state (open, closed or merged), as `.gaia/scripts/debt-stuck-fixes.sh` reports it. `/gaia-debt <n>` resumes the branch (`.claude/skills/gaia/references/debt/resume.md`). A fix whose branch exists only on the remote is not offered, and its claim stays live while that branch exists. Check the branch out to make it offerable, or release the claim by hand.
4. **The top tech-debt issue**, from `/gaia-debt`'s own ordering and backlog pass, run as `/gaia-debt <n>`. On a repository not confirmed private, the command first moves past a security-class issue, which `/gaia-debt` does not fix there, and reports only how many it left out. It also passes over an issue `/gaia-debt` handed back unfixed at its staleness screen and names it, until the issue or its cited file changes (the header of `.gaia/scripts/debt-backlog.sh` owns the rule).

Each job resumes from its own saved state (the branch and its audit state), so a stopped pull request or debt fix (with a local branch) is picked up by the next run. The stopped debt fix has a tier of its own because the backlog pass excludes its `in-progress` issue and, while the fix branch exists, the stale-claim reconcile counts the claim live and never releases it.

## Skips in an unattended run

In an unattended run ([[Autonomy Switch]]; `autonomy_session_headless` in `.gaia/scripts/autonomy-lib.sh` reads every session other than an interactive terminal `claude` session as one, the desktop app and IDE extensions included), the picker skips, printing one `gaia-next: skipped <item>: <reason>` line per skip:

- **A parked item**: its branch's run folder holds the parked marker that `.gaia/scripts/autonomy-park.sh` writes, and the branch head is still the head the marker records. A new commit on the branch releases it. An interactive run takes a parked item, resumes it with the user from the `## Parked` section of the run's `STATE.md`, and removes the marker `pick` names once the question is settled, which releases the item without a commit. A question the user leaves open keeps its marker. A park on the default branch or a detached HEAD is skipped too, but no commit releases it: it stands until an interactive run takes it and removes its marker, or, on a detached HEAD, until the reaper removes its idle `session-<session id>` folder (registry `runs` row).
- **A stuck pull request**: a `pr` job that ends with no progress is parked by the command's step 3, so the parked-item skip holds it and the pick reaches the backlog. In every run, the give-up skip below also skips it in the session that gave up on it.
- **A self-governing item**: a debt issue whose body names a path in the protected set the question gate enforces ([[Autonomy Switch#Self-governing files]]). No human is there to review an edit to those files, and while the switch is live the gate would deny it and park the run mid-work, so the item stays in the queue for an interactive run, which takes it. An unreadable set skips every such item.
- **A design-pass item**: a debt issue labeled `footprint:unknown`. Its design pass stops an unattended run at the first call only a person can settle and leaves the issue unchanged, so the picker would return it every wake; it stays in the queue for an interactive run.
## Skips in every run

A pull request or stopped debt fix whose branch's worktree `git worktree list --porcelain` reports as `locked claude session <branch> (pid N ...)` is skipped, interactive or not, with the pid in the skip line, so two sessions never drive one branch. It applies only while that pid is alive and is not this run's own process or one of its ancestors; a dead-pid lock is stale and does not skip the item, nor does a lock whose recorded `start` time differs from the live pid's own start time (the OS reused the pid).

A pull request whose job in this session ended with no progress, or with a person's `Stop here` to the audit's question, so that the command ran the give-up writer, is skipped in that session alone, interactive or not, with `gaia-next: skipped pr #<n>: this session gave up on it; a new commit or new activity on the pull request offers it again`. The session identity compared is `CLAUDE_CODE_SESSION_ID`, so any other session takes the pull request. Two things release it: a new commit on the branch (the pull request's head on GitHub moves, wherever it was pushed from) and new activity on the pull request (a comment, review or label moves its last-updated time); a CI rerun alone moves neither. `.gaia/scripts/gaia-next-give-up-lib.sh` owns the test (`gaia_next_give_up_skip`) and the record (`gaia_next_give_up_write`). The skip governs only the picker, so a human in that session can still ask Claude to tend the pull request directly.

## Untrusted input

`.claude/skills/gaia-next/SKILL.md` owns the untrusted-input rule. In an unattended run, `gaia-next.sh comments` withholds every comment whose author's repository permission is not `admin` or `write`, counting it by author without printing its body, so the run acts only on comments from people who could have pushed the change themselves. Every run leaves out what the audit wrote on its own [[Audit Driver#Finding threads|finding threads]] and every audit summary but the newest, and keeps a person's reply.

## Ending

- One job per run: when it finishes or stops partway, the run ends.
- An audit park with a person present asks the parked question first ([[PR Merge Workflow#Run it]]), and the run goes on when the person picks a rerun. Otherwise a park ends the run, and the next unattended run skips the parked item.
- A run in a session whose context reading is at or past the red band takes no job and hands off, and a `/loop` ends there too. The run saves its restart prompt at the session's save target (`.gaia/local/runs/session-<session id>/STATE.md` under the main checkout), so any launcher finds it by the ending session's id, and prints it for the human's `/clear` and paste. `.claude/skills/gaia-next/SKILL.md` `## 2. Pick the job` owns the steps and the prompt; `gaia_next_band_handoff` in `.gaia/scripts/gaia-next-handoff-lib.sh` owns the rule. Edge cases:
  - The check runs only at `pick`, so the iteration that crosses the band ends normally and the handoff prints at the next one.
  - A session with no reading (headless, scheduled) or with the checkpoint off never hands off.
  - When a job's skull stop and the loop handoff both print in one session, the later loop handoff prompt is the one to paste: it restarts the loop, and the stopped job resumes from its own saved state.
  - The check runs at `pick`, after step 1's checkout checks, so a run that step 1 ends (the main checkout dirty or on another branch) never reaches it and does not hand off.
- A run whose own 5-hour or 7-day usage reading is at or past its line (the lines: [[Autonomy Switch]]) takes no job, and a `/loop` stops and resumes once after that window resets. `.claude/skills/gaia-next/SKILL.md` `## 2. Pick the job` owns the steps; `gaia_next_usage_pause` in `.gaia/scripts/gaia-next-usage-lib.sh` owns the rule. Edge cases:
  - The check runs only at `pick`, so a job under way runs to its end.
  - A session with no usage reading of its own never pauses ([[Per-session Rate-limit Reading And Dispatch Checkpoint]] says when it has none).
- The loop ends when no work remains that the run may take: an empty queue, or one where every item is parked, skipped, handed back unfixed or left out as security-class. The command's step 3 owns how each kind of `/loop` continues or stops.
- A human may set a [/goal](https://code.claude.com/docs/en/goal.md) for one job in an interactive session, for example until a pull request is merged. GAIA never runs `/gaia-next` under `/goal`: a goal ends on a model's reading of the transcript, not on the picker's stop outputs (`none`, `handoff`, `pause`).

## Permission mode for an unattended run

An unattended run ([[Autonomy Switch]]) still meets prompts: the git classifier removes git prompts only. Test, lint and script commands outside the allow list in `.claude/settings.json` still prompt, and with nobody present a prompt stalls the run. Start an unattended session in auto mode:

```
claude --permission-mode auto
```

A classifier then approves or blocks each such call instead of prompting, and deny rules and GAIA's PreToolUse hooks, the question gate among them, still apply. Auto mode goes back to prompting after 3 blocks in a row or 20 in total, which stalls the run, so a run that keeps hitting blocks needs a human. `dontAsk` never prompts but denies every call the allow list does not name, so the run fails at its first test command. `bypassPermissions` approves every call with no check beyond the deny rules, the ask rules and hooks.
