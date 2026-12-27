---
type: module
path: .claude/
status: active
purpose: Claude Code integration, rules, hooks, agents, skills
created: 2026-04-20
updated: 2026-12-28
tags: [module, claude, hooks]
---

# Claude Integration

GAIA ships with [Claude Code](https://claude.ai/) support out of the box. Everything in `.claude/` is checked in and shared with the team, except the `.local` / gitignored exceptions noted below.

## Layout convention

`.claude/` is split by lifecycle, not by feature:

- `settings.json`: committed; hooks, permissions, plugins
- `settings.local.json`: gitignored; personal overrides
- `agent-memory/`: gitignored scratch path created on demand by named agents; **not** a source of truth; durable knowledge belongs in the wiki
- `agents/`: sub-agent definitions
- `hooks/`: bash hooks invoked by `settings.json`
- `apps/web/.claude/instructions/`: parameterized runbooks dispatched by skills like `/gaia-init` or by a plain request, kept for reuse
- `rules/`: auto-attached guidance, path-scoped or always loaded
- `skills/`: user-invokable workflows, context-triggered guidance (the web app's own, scaffolders included, are in `apps/web/.claude/skills/`)

## Skills, not commands

Every GAIA workflow is a skill in `.claude/skills/<name>/SKILL.md`, typed as `/<name>` (`/gaia-debt`, `/gaia-cleanse`, `/gaia-wiki`). GAIA ships no file in `.claude/commands/`, but it protects and lints the command files a project keeps there. There is no `/gaia` router; most `gaia-*` skills read a playbook in `.claude/skills/gaia/references/`. For the current inventory, list the folder directly.

## Rules: auto-attached

Rules activate automatically; no need to invoke them. A rule with a path glob in its frontmatter attaches when Claude opens a matching file ([[Claude Integration Conventions]], section 4, says which reads count), and a rule without one always applies (root rules in `.claude/rules/`, frontend rules in `apps/web/.claude/rules/`). The set covers code conventions ([[Coding Guidelines]], [[Routing]], [[i18n]], [[API Service Pattern]], [[Storybook Stories]]), workflow ([[Git Workflow]], [[Quality Gate]], [[PR Merge Workflow]]), and harness discipline (`shell-cwd.md`).

For the current full rule list, list `.claude/rules/` and `apps/web/.claude/rules/`.

## Hooks: wired through `settings.json`

Hooks are bash scripts wired through `.claude/settings.json`. See its `hooks` keys for the covered event types.

### Blocking hooks (deny risky actions)

The header of each script in `.claude/hooks/` says what it denies and why. [[Claude Hooks]] covers adding, disabling and overriding one.

### Wiki coherence (a layered system)

> [!key-insight] Why GAIA owns the wiki hooks
> No hook commits wiki edits on its own.

The sync design is convergent: hooks never spawn `claude -p` sub-processes. No hook surfaces drift: the `🧠 /gaia-wiki` statusline nudge is the only signal, and the user's session reconciles the wiki via `/gaia-wiki`. See [[Wiki Sync]].

### Statusline (no hook)

`update-deps` and `update-gaia` are surfaced via the statusline, not a hook. Its right side, `.gaia/statusline/gaia-statusline-right.sh` (sourced by the `.gaia/statusline/gaia-statusline.sh` entrypoint), reads `.gaia/local/cache/shared/update-check.json` and right-aligns yellow `📦 /update-deps (X outdated, Y security)` and/or cyan `🚀 /update-gaia (X.Y.Z)` segments. Left-side rendering is delegated to the user's existing global `statusLine.command`; when there is none, `.gaia/statusline/gaia-statusline-left.sh` renders a default left side of project, branch, model with effort, a context bar whose colors come from the shared threshold lib, and the account's `🕔` 5-hour and `📅` 7-day usage. Every statusline render, whatever draws the left side, writes the payload's `rate_limits` windows to its own session's reading file through the writer in `.gaia/scripts/rate-limits-lib.sh`. GAIA's left side shows the session's own reading once it has one, and before then falls back, per window, to the reading that changed most recently across the checkout's sessions; a window absent from every source is not shown, and an expired window shows `reset`. Colors stay on the standard bands, and `.gaia/scripts/rate-limits-lib.sh` owns them and where the countdown to reset starts. `bash .gaia/scripts/rate-limits.sh read` prints each window with its band word, projection and how long ago it changed. With the user's own left side the reading is still written, but that command shows its own payload. A developer who has a global statusline chooses between the two in `/setup-gaia`, which records `statusline.left` (`gaia` or `user`) in `.gaia/local/settings.json`, GAIA's writable per-machine opt-ins file. `gaia` skips the global command and draws GAIA's bar; `user`, a missing key, or a file without version 1 or that does not parse keeps the global command. The choice is read from the main checkout, so every worktree shows the same left side. `/setup-gaia` warns (Phase 4.6) when the project's effective `statusLine` (a `.claude/settings.local.json` override, for example) bypasses `gaia-statusline.sh`, since that loses the nudges and the context readings. The `/update-gaia` slot holds one of four states, first match winning: cyan `01;36` `🚀 /update-gaia (pull <version>)` when origin's default branch carries a higher version than this checkout's `.gaia/VERSION` (which the render reads live, so the state clears the moment the file changes; the refresher also caches origin's version on its TTL), bright yellow `01;93` `⌛️ GAIA <version> in progress (@<login>)` when a teammate's update is open, cyan `01;36` `🚀 /update-gaia (resume <version>)` when the user's own claim is open (except the claim a finished run dropped, hidden for up to 6 hours while its update is not on the main checkout), and cyan `🚀 /update-gaia (<version>)` when a release is available. The render reads only the cache and that one version file, and never calls gh. The refresher caches the live update claims and the GitHub login on its TTL, so a claim opened or merged by a teammate can show up to one TTL late. The hot path never calls the network; a background refresher (`.gaia/scripts/check-updates.sh`, TTL 6h) keeps the cache fresh. The statusline fires it on every render, so it holds a single-flight lock under `cache/shared/`: a run that finds another in flight exits without work, and a lock left by a killed run is reclaimed once stale. The `X outdated` count derives from `gaia update-deps run`, so it counts only the plan the skill will apply and inherits the `minimumReleaseAge` cooldown (see [[pnpm]]) rather than every raw `pnpm outdated` hit, and the `Y security` count is the open advisory count the same background refresh takes from `gaia update-deps advisories`; either term is omitted when it is zero. The count reads the payload's `actionable_count`, which subtracts groups the operator snoozed in the `/update-deps` preview: each run groups the outstanding updates by patch / minor / major / non-semver and lets the operator skip specific companion groups. A skipped group lands in a gitignored local ledger (`.gaia/local/declined-updates.json`) and drops out of the count until a newer version ships or 14 days pass; the preview still offers it every run. The ledger is local to the clone; besides the count, it only default-skips the group in the preview. `/update-deps` busts the update-check cache once at decision time and again after a merged verdict, once cleanup has pulled the main checkout; the second zeroes nothing and makes the next check recount (header of `.gaia/scripts/update-check-bust.sh`).

The statusline is also the context-reading writer. Only it receives the main session's context window on stdin, so `.gaia/statusline/context-reading.sh` writes each session's reading to a per-session file under `.gaia/local/cache/shared/context/` on every render, whatever the left side is. The checkpoint line and the bar colors both come from `.gaia/scripts/context-checkpoint-lib.sh`, so the bar and the checkpoint cannot disagree. The bands sit below the point where Claude Code auto-compacts the session; only the statusline sees the model and the window together, so it resolves that point from the user's auto-compact settings and stores it in the reading for the hooks. The statusline also writes each session's effort reading to that directory, and `usage.sh record` reads it for the close rows ([[Usage Ledger]]); a human can set the line's token count, or turn the checkpoint off, for one machine by hand in `.gaia/local/protected/checkpoint-override.json` (see [[Project Config]]). Claude never writes that file: tool writes that name the context directory or anything under `.gaia/local/protected/` are denied by `block-audit-loop-write.sh`; so is a Bash command that runs the statusline or sources a context library and calls `gaia_context_write`.

The right side fits itself to the terminal width: each nudge sizes independently, shrinking through its own Large, Medium, and Small forms before collapsing to an icon (with a count, where the nudge has one), and falls back to a trailing `+N` for whatever still does not fit; the lowest-priority nudge still at its current size shrinks first. Claude Code does not re-run the statusline on a resize, so the `statusLine` block's `refreshInterval` re-runs it on a timer and the fit follows a resized terminal. The icon legend lives in [[Claude Skills]] § Statusline update indicators.

Inside a linked worktree the right side renders only the one blocking per-clone nudge, `⚙️ /setup-gaia (Required)`, and only while setup is incomplete on main; every other indicator, `update-deps` and `update-gaia` included, is a main-checkout task queue and stays dark from a worktree, rendering only from the main checkout. The post-completion `/setup-gaia` nudge for a pending setup choice is one of that queue: it stays dark from a worktree, since `/setup-gaia` refuses to run there.

<!-- gaia:maintainer-only:start -->
This repo runs the committed `settings.json` `statusLine`, the same command adopters get. The right side's maintainer-only `.gaia/cli/src` exemption lifts the gaia-init gate and treats setup as complete here, and the left segment resolves like any adopter's: the global statusline unless `.gaia/local/settings.json` chooses GAIA's bar.

The committed command runs the session checkout's own copy of `.gaia/statusline/gaia-statusline.sh`, so from a linked worktree it runs that tree's copy. The script anchors its state reads on the one shared main-checkout resolver: it takes the session cwd from the status payload, resolves the main checkout from it, and reads the shared caches there. GAIA's left side names the main repo folder, not the worktree folder, because it reads the resolved main checkout. `EnterWorktree` does not survive `claude --resume`: a resumed session returns to main, and a statusline command loaded at session start is not hot-reloaded on `EnterWorktree`.
<!-- gaia:maintainer-only:end -->

## Agents

The pre-merge audit is `gaia audit run` ([[Audit Driver]]), run before a PR merge per [[PR Merge Workflow]], which names the pull requests that take the PR review instead. It reviews and fixes in its own child sessions; the agent definitions it dispatches are on its trusted-machinery list, among them `audit-refuter`, the read-only check that tries to refute a Critical or Major finding.

`worthiness-evaluator` is an opus advisory agent that judges each changed test the worthiness selection names (the package descriptor's `emergentTests` and `unitTests` globs): every test on honesty and worth, strict included. It returns a keep / fix / delete verdict per test. It proposes only and edits no test or source file, writing its verdicts to the JSON file the dispatch names; every delete is human-gated. `gaia audit run` and the worthiness step dispatch it, and the verdicts feed the worthiness ledger that `worthiness-presence-check.sh` enforces at merge.

`security-test-writer` writes the tests of a security behavior an audit fix reports, apart from the code's author, and reports each one written or not writable. It edits only the test file it writes each test in, and never a non-test file.

## Skills

`.claude/skills/` holds workflow and context-triggered skills, and `apps/web/.claude/skills/` holds the scaffolders and the web app's context-triggered skills; list the folders directly for the current inventory.

Claude cannot start a skill with `disable-model-invocation: true` on its own: the user types it ([[Claude Skills]] names the one exception). Every other skill also activates when its `description:` matches the task (`skeleton-loaders` when a task adds a loading state), except a `name-only` skill, whose description is not in the listing ([[Claude Skills]]).

## settings.json

Registers its hooks (see the `hooks` key of `.claude/settings.json` for the current set). GAIA's shipped settings register no `WorktreeCreate` and no `WorktreeRemove` hook: the harness owns worktree creation and removal natively, under the same `.claude/worktrees/<name>/` layout, and the branch it cuts is named `worktree-<name>` with every `/` in `<name>` written as `+`. Worktree *provisioning* is a separate concern from creation, and it is GAIA's: `provision-worktree.sh` runs on session start and on worktree entry, re-links the shared state the registry declares and regenerates the worktree's typed routes, and is idempotent, so a worktree with broken links, or one made by a plain `git worktree add`, repairs itself on the next entry. Provisioning on entry rather than at creation is what lets it reach a worktree GAIA had no hand in making. Sets a `statusLine` command; the `enabledPlugins` key lists the enabled plugins.

The `permissions` key of `.claude/settings.json` holds the allow and deny lists. GAIA ships no `Read()` rule there: any such rule arms a bypass-immune approval breaker on every search and copy command, so read-side denial lives in the hook layer and, for sandboxed subprocesses, in `sandbox.filesystem.denyRead`. `Edit(<glob>)` is the write-side rule form: the file permission checks match only `Read(path)` and `Edit(path)` rules, and an `Edit` rule covers every file-editing tool (Write, Edit, MultiEdit, NotebookEdit), so a `Write(<glob>)` rule is accepted, never matched, and draws a startup warning naming the settings file it sits in. `block-sensitive-read.sh` delivers the whole tool tier, as heuristic defense-in-depth, not a sandbox. It never resolves a shell variable, so a protected path held in one is not followed. The OS-level sandbox is the tier that reaches an arbitrary subprocess, and GAIA declares its read boundary in `sandbox.filesystem.denyRead` rather than leaning on a permission rule to merge into it; those entries stay inert until a machine enables the sandbox, which GAIA does not do by default. Both permission lists are alphabetized; path globs are repo-relative (no leading `/`).

For the current verbatim contents of `settings.json`, read it directly.
