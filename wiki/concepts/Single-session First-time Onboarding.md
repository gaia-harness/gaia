---
type: concept
status: active
created: 2026-10-26
updated: 2027-01-01
promoted_at: 2026-10-25T17:02:29Z
promoted_hash: sha256:29495eaffdd1397b43cc454b42ddef7b966e900aed7bb16f12c8ccf0eb16e936
pr_number: 3071
tags: [promoted, concepts]
---
# Single-session first-time onboarding

`npx create-gaia` onboarding runs in the one Claude session `create-gaia` opens, with no exit, no restart and no reload.

## Behavior

### How it works

1. `npx create-gaia <name>` scaffolds, installs and launches Claude with `/gaia-init` in the project folder (create-gaia is unchanged).
2. `/gaia-init` installs the React Doctor skill with `install-react-doctor.sh` at the end of Step 1, after the dependency and Chromium installs and before any step reads a file under `apps/web/` with a file tool. Claude Code lists the skills in `apps/web/.claude/skills/` the first time a session reads a file there, so the skill is available in the same session. The install records nothing.
3. Init records no `gaia setup` per-machine step: no per-machine reference read, no `mark-step`, no per-machine record and no `setup finalize`. Its one per-machine call is an unrecorded `gaia setup bootstrap-env` at the start of Step 9, because the commit's Quality Gate runs E2E and the dev smoke test, which need `apps/web/.env`.
4. Step 9 touches the machine-local `.gaia/local/setup-running` marker, then runs `gaia init finalize` (which deletes the `/gaia-init` skill) and commits. Step 10, in order: sends the `--event init` adoption ping; on `COMMIT_FAILED` removes the marker, prints a Required warning and stops before the handoff (a `--no-git` project stops here); prints the CODEOWNERS placeholder warning when the placeholder is present; prints the handoff line saying setup is now running; then reads `.claude/skills/setup-gaia/SKILL.md` whole and runs it from its `## Pre-flight: Worktree check` with `RECONFIGURE` empty.
5. From the handoff on, setup's own gates apply. Init's Automatic run mode covered init's questions only, and setup's repo connect question is always asked. Any halt in setup's phases, an auto-mode classifier denial included, tells the user to re-run `/setup-gaia`, never `gaia init resume`.
6. `/setup-gaia` alone records install-tools, install-plugins, chmod-statusline and bootstrap-env, and alone runs the first three; its bootstrap-env finds the `.env` init seeded and records it. Its install-tools probe finds React Doctor and records the step without reinstalling it; install-plugins installs typescript-lsp from the shell, which loads live in the running session.
7. While `.gaia/local/setup-running` is fresh (120-minute expiry), no session asks the setup question and the statusline hides its right side, so the user is never told to run the command already running. Setup's Pre-flight touches the marker after the worktree refusal; Phase 6 removes it after finalize; `## On failure: re-run` removes it on any halt. The marker is registered in `.gaia/state-registry.json` (machine markers and the rm whitelist).
8. Setup's closing is a sequence of separate lines: the done (or not-finished) line, the line "The sandbox is on now, in this session too." only when this run turned the sandbox on, which is its last Bash call, the line "If this session is in auto mode, press Shift+Tab to leave it, or start Claude with plain claude next time." printed unconditionally, a `/clear` suggestion to start the first feature with a fresh context, and a link to https://docs.gaiaharness.com/getting-started/onboarding/. No closing asks for a reload or a restart.

Stopping partway: before init finalizes, re-running `/gaia-init` resumes from `.gaia/init-state.json` and continues through Step 10's handoff. After finalize, the next session asks the setup question and `/setup-gaia` resumes at the first owed step. A fresh clone runs `/setup-gaia` on its own and gets the same closing; in a session that already read a file under `apps/web/` before setup installed React Doctor, the skill appears from the next session.

Supporting changes: the Droid-only React Doctor copy under `apps/web/.factory/` is gitignored and all statusline scripts are tracked as executable, so the tree is clean when setup connects GitHub. The command-chaining exception (one person-started command's own last step reads and runs another command's file; a plain-language ask still never starts a user-only command) is recorded in the skills wiki page. The `wiki.dead-paths` check treats `apps/web/.env` as machine-local, so a fresh project no longer grades B- in `/gaia-fitness` before `bootstrap-env` writes that file. The isolation policy's write lives in the isolation-question setup reference and its commit in the land step of Phase 5.5, keeping both commands under the 500-line cap CI enforces.

### The setup question

`.claude/hooks/setup-question-inject.sh` has Claude ask, on the first prompt of a session, whether to run `/setup-gaia` while it has never completed on this clone. Its header owns when it stays silent.

- It is a question and a warning, never a block: someone trying GAIA out must still be able to ask what the repository is.
- It asks once per session id, so a resumed session does not ask again and `/clear` does.
- Setup features still owed after an update do not justify a question. They stay a statusline nudge.
- Known limit: Claude Desktop also starts scheduled tasks, and no check is known to tell one from a session with a person. In a project that was never set up, a scheduled task gets the question.

### Verification

Doc guards pin the new sequence (inverted, not deleted, with scratch-copy negative controls): the Step 1 React Doctor step-order guard, the Step 10 subsection order ending on the setup read, the absence of per-machine work and restart wording in init, the closing lines verbatim, and the marker's touch and removal sites. Distribution scenario 05 pins the init CLI sequence. Two real fresh-config create-gaia runs with the change laid over the released bundle (claude-opus-5-5, Medium effort) confirmed React Doctor installed once before the first `apps/web/` read, setup running inline in the same session, typescript-lsp and React Doctor usable before and after `/clear`, and no fitness grade afterward. The Code Audit Team cleared in one round.

## Divergence

- The design had the auto-mode line print only when the session is in auto mode. Gating on Claude judging its own mode held in one of two real runs, so the line prints unconditionally with wording true in any mode.
- The fresh-project fitness grade fix (`apps/web/.env` as a machine-local path, with the CLI bundle rebuilt) and the closing's onboarding docs link were outside the original design.
