---
type: concept
status: active
created: 2026-07-23
updated: 2026-12-03
tags: [concept, worktree, claude, hooks, state]
---

# Worktrees

A git worktree is a second (third, fourth) working directory for one repository, each on its own branch, all sharing one `.git` underneath. Instead of stashing to switch branches, you keep several folders open and move between them. In GAIA a worktree is the default unit of work: you run several at once, as a matter of routine, and **GAIA behaves identically in every one.**

"Behaves identically" is the whole claim. Creating a worktree is one command and it works immediately, with no repair step and no knowledge of where GAIA keeps its files. Nothing done in one folder can corrupt, block, silently satisfy, or be misattributed to another. Every notification, status indicator, and maintenance flow works the same inside one. The main folder holds no privileged working state, only what is genuinely global.

Two facts make that hard, and everything below exists to handle them: GAIA must know **which tree an action belongs to**, and it must know **where the main checkout is**, and both answers have to be the same everywhere, in every checkout shape.

## For a feature author: the one rule

You almost never compute any of this yourself. If you are about to write "find the repo root" or "the list of shared `.gaia/local` folders," stop: those are the two mistakes this model exists to prevent, and each has one shared answer:

- **Never derive the main checkout by hand.** Do not write `dirname "$(git rev-parse --git-common-dir)"` or any cousin of it. Source the resolver and call it. It is correct in checkout shapes the hand-rolled idiom gets wrong.
- **Never hardcode what lives in `.gaia/local/`.** Do not restate the list of shared entries, or which folders are per-tree. Read the state registry. Every entry is declared once, with its scope and its key; the registry is the only list, and inside a linked worktree an Edit or Write to a child it does not know is denied rather than silently absorbed.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: only the first rule is backed by CI in this repo. `check-main-root-derivation.bats` fails the build on a hand-rolled main-checkout derivation in tracked source; it runs only from the release-excluded suites, so it guards maintainer changes rather than adopter ones. The registry rule has no check.
<!-- gaia:maintainer-only:end -->

Get those two right and your feature is worktree-correct for free. Get either wrong by hand and you have re-created the defect this model removed. The rest of this page is why those two things are enough.

## Which tree am I in?

A hook or script often needs to attribute an action to the tree it happened in: to write that tree's state, render that tree's status, or decide whether a guard should fire. The harness hands several candidate signals on each event, and all but one are traps:

- `session_id` is **shared** from a parent to its subagents, so it cannot tell them apart.
- `agent_id` is present for a worktree subagent but **absent on the main thread**, so it is not a tree key either (it answers a different question: *which agent*, not *which tree*).
- A worktree-creation event carries a working directory, but one that names the **dispatching** tree, not the tree being created.

Only the working directory the harness reports for the acting agent is reliably per-agent: each agent's own event carries its own tree's directory (on a tool call, the payload `cwd`; on the statusline event, `workspace.current_dir`). That is the source of truth for tree identity.

### The rule

1. Read the acting event's working-directory field.
2. If it is **absolute and resolves to a checkout**, the tree identity is that checkout's resolved root. It is authoritative on its own: no comparison against the process's own directory, no consulting `session_id` or `agent_id` to confirm it. Identity is the resolved, symlink-canonicalized root, so a tree reached through a symlink and through its real path are one identity, never two.
3. If the field is **unusable** (absent, relative, or absolute but not a checkout), fall back to the hook's own process directory, resolved the same way. The pair a guard compares (main's root and the acting tree's root) is always read from one source, never mixed across the two.
4. If neither resolves to a checkout, identity is **undeterminable**: the rule never invents a tree by defaulting to main or to any worktree, and each site takes its class's failure direction below.

Two properties are load-bearing and no consumer may relax them. **Absolute is required**, not merely preferred: the value flows into a bare shell `cd`, which option-parses a leading dash and could otherwise land in the home directory and pass a same-repo check spuriously. **Resolving to a checkout is required** beyond the leading slash: an absolute path that is not a checkout (say `/tmp`) is unusable and routes to the fallback.

### What "refuse, do not guess" means, per site

Undeterminable identity is one rule with a direction chosen per site, not a single blanket default. Every GAIA site that reasons about "which tree" is exactly one of these classes:

| Site class | Example | On undeterminable identity |
|---|---|---|
| Non-destructive path guard | the worktree write-guard | **fail open**: allow the action (blocking a legitimate edit on an identity it could not confirm is the worse, cheap-to-notice failure, and the guard is defense-in-depth) |
| Per-tree writer / reaper | the backstop reaper's tree-gone pass, the worthiness ledger | **refuse to act**: no-op rather than writing or deleting one tree's state as another's, which is the worse failure (`GAIA_TREE_KEY_UNRESOLVABLE` is the diagnostic where one is emitted) |
| Destructive removal guard | the `rm -rf` guard | **fail cautious**: a wrong destructive action is unrecoverable, so an unreadable registry loses the scratch carve-outs and the target falls to the absolute-path deny. It derives no tree identity; it is one of several guards that do not fail open. |
| Read-side scope gate | the statusline's nudge gate | **fail open, render**: a surface that goes dark on an identity it could not confirm tells the developer nothing, and the failure is cheap to notice. Its state reads stay main-anchored regardless of the gate's answer. |
| Main-anchored surface or state (exempt) | the notebook (research), the PR-artifact capture | does not derive tree identity; anchors to main by design. |
| Digest-keyed shared state (exempt) | the audit branch-own-digest clearance markers | does not derive tree identity; keyed by the branch-own digest, one shared store |

The exempt classes are named so their absence reads as deliberate, not an oversight. The deriving classes never choose their own default; the direction above is the rule.

### The signal is measured, not promised

The harness documents the working-directory field only as "the directory at invocation": it never promises the per-agent scoping the rule depends on. So the day the harness changes that unpromised behavior, every site that reads it would break silently and at once.

The defense today is the fallback and the per-site failure directions above: a dropped, relative, or non-resolvable working directory routes to the hook's own process directory and the site keeps guarding. The *per-agent* property (that two concurrent agents each see their own tree) is exercised by the N-worktree concurrency harness. A dedicated single-event contract test (one that pins the assumed shape and fails loudly naming the field as the broken contract, turning a silent repo-wide regression into one attributable failure) is specified and not yet built.

## Where is the main checkout?

Almost everything GAIA does needs one path: the root of the project's main working tree. Worktree creation puts new trees under it; the linker points shared state at it; the cost ledger records into it; the janitor sweeps inside it; the statusline reads from it. There is **one resolver per language**, and everything calls its own: bash sites source `main-root-lib.sh`, instruction prose invokes it as a script, the Node CLI calls its TypeScript counterpart rather than paying a subprocess on a hot path. Two implementations, one per language, is the deliberate position; a third copy in either is not. The shell resolver is the one that answers correctly in every shape below.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: a CI check scans tracked source outside the two resolvers for the ingredients of a hand-rolled derivation (`--git-common-dir`, a worktree-suffix path trim, a first-record read of `git worktree list --porcelain`) and fails the build on a match. It runs from the release-excluded suites, so it guards maintainer changes.
<!-- gaia:maintainer-only:end -->

The naive idiom ("the main checkout is the parent of git's common directory") is wrong outside an ordinary clone. In a submodule, git's directory lives in the superproject, so the idiom hands back a path inside `.git`. In a `--separate-git-dir` checkout it does the same. Nothing errors, because the paths are guarded by silent presence checks, so the wrongness is invisible until GAIA writes a ledger or links shared state into git's own storage. The resolver answers correctly in every shape git can describe:

1. **Am I in a linked worktree?** Compare the absolute git directory against the absolute common directory (both physically resolved). They differ only inside a linked worktree. Correct in every shape, including submodules, unlike the `dirname(common) != toplevel` test, which reads a plain submodule checkout as a worktree.
2. **Not in one** → the working tree that owns the target directory (correct for ordinary clone, submodule, and separate-git-dir alike).
3. **In one** → the main working tree git records: `core.worktree` resolved against the common directory (the submodule case), otherwise the common directory's parent (the ordinary case).
4. **Neither recorded, or the candidate does not validate** → the shape is **underivable**: exit non-zero, print nothing on stdout, write one named reason to stderr identifying the shape and the git directory it saw.

A candidate is accepted only after it **validates**: it is a real directory, the toplevel git reports for it equals the candidate itself (physically resolved), and the common directory git reports for it is the one the resolution started from. Validation is what separates "fails loudly" from "silently returns a path inside somebody's git storage," so an ambient work-tree override cannot stand in for the repository's own layout.

There is **one output form** everywhere: a single line, one trailing newline, an absolute path with symlinks resolved, no trailing slash, no `..`, byte-identical to git's toplevel from that root. Consumers string-compare the answer (the write-guard denies on exact equality; the statusline resolves two roots), so the form is load-bearing.

A resolution failure does not decide the caller's behavior; the caller does. A fail-open guard keeps allowing; a silent reader or linker stands down and exits 0; a hard-requirement script propagates the named reason and aborts. The resolver keeps its reason off stdout so a fail-open caller can read the exit status alone without leaking a diagnostic on every guarded tool call. The worktree-detection **predicate** ("am I in a linked worktree") ships as a second entry point on the same implementation, so a site that needs a boolean does not resolve a root to get one.

## What lives in `.gaia/local/`, and how worktrees share it

GAIA enters lifecycle worktrees only through `EnterWorktree`. A tree made with a plain `git worktree add` under `.claude/worktrees/` gets the backstop that steers the session into it, and its cleanup is `### Worktree entered by path or in an earlier session` in `.claude/skills/gaia/references/work-lifecycle.md`.

A Code Audit Team member dispatched into a worktree made with plain `git worktree add` writes its marker, findings sidecar, and scope file into that worktree's real `.gaia/local/audit/`. Provisioning moves those files into main's `audit/` one by one before it backs the directory up, leaves any same-named file in main untouched, and logs the collision.

`.gaia/local/` holds GAIA's per-machine working state: audit results, cost tracking, caches, ledgers. It is gitignored in full and ships nothing to adopters. Research lives in the notebook; see [[Notebook]].

A linked worktree also gets one `.notebook` symlink to the main checkout's `.notebook/`, made by the same linker (`link-worktree.sh`) and gated on `.notebook` being gitignored.

A linked worktree's `.gaia/local` is a **single symlink to the main checkout's** `.gaia/local`, not a real directory holding a hand-maintained set of individually-symlinked entries. One consequence is that there is no shared-entry list to keep in sync, and no per-path guard exemptions: the whole directory is main's, so those collapse to one fact. The other consequence is the load-bearing one: state that must stay **per-tree** does not get its isolation from having its own physical directory. Under one symlink, a bare `worthiness-ledger/` resolves to one shared path for every tree. So per-tree state is isolated by an **explicit tree-identity key** instead of by the filesystem, and the classification below is what says which entries need it.

### The four scopes

Every entry is exactly one of these. The scope answers where it lives and who owns it once the whole directory resolves to main:

- **shared**: a durable store multiple trees co-write, whose entries must coexist. Correct only with a content or identity partition key, a cross-tree lock, or (for a singleton) an idempotent overwrite. *Examples:* the audit clearance markers (keyed by branch-own digest); the findings and rerun sidecars (keyed by base-sha **plus branch**, so two trees off one main tip do not overwrite each other); the telemetry cost ledger (a cross-tree file lock plus self-identifying rows); the debt count cache (idempotent overwrite of a repo-global fact).
- **per-tree**: durable state belonging to exactly one tree that must not bleed across trees. Addressed at a sub-path carrying the resolved-checkout-root tree key the identity rule defines; the resolver supplies the key, the registry declares which entries need it. *Examples:* the worthiness ledger; the forensics drop zone.
- **main-only**: a single canonical value owned by the main checkout, or a transient main-anchored coordination store holding no durable per-tree data. A worktree reads it or writes into main's one copy; it does not co-write a partitioned dataset. A coordination store may still carry a key: that partitions coordination records, it does not make the store a co-written dataset. *Examples:* the notebook; the PR-artifact capture; the project id; the update-preference file.
- **ephemeral**: transient scratch, regenerable or discardable, self-pruned by its own producer, with the backstop reaper aging out what the producer leaves. Keyed by session or a uuid, or an idempotent-overwrite cache whose concurrent write is harmless. Needs no tree key and no preservation. *Examples:* the audit mutation scratch; react-perf run output.

The one genuinely-close pair is **shared vs main-only**, since both resolve to main. The distinguishing test is whether the store holds *durable co-written data from multiple trees that must coexist* (shared) or *a single value or transient coordination* (main-only). The line between **per-tree and ephemeral** is durability: per-tree must persist for its tree and be addressable by tree; ephemeral is thrown away.

### The registry, and what it does with the unknown

There is **one file** declaring every `.gaia/local/` entry: its scope, a plain-language reason, and, for a shared entry, its key. Everything that needs that information reads this registry; nothing keeps its own copy. That is the whole product: the registry is the only list, so "someone forgot to update one of the hand-written lists" has nowhere left to happen, and drift from the registry is reported rather than silently absorbed. The directory is deliberately discoverable, so a human or an adopter may keep their own folder there; a machine on one GAIA version may carry a folder a different version owns; and enumerating an allowlist to police what may exist is the hardcoded-list reflex this whole model removes.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: because the directory is gitignored and empty on a fresh CI checkout, enforcement is limited to what a checkout without it can still see. One CI check (`.gaia/scripts/check-main-root-derivation.sh`) scans tracked source for hand-rolled main-root derivation outside the resolver.
<!-- gaia:maintainer-only:end -->

### Keys and guards

One coupling follows from the single symlink and is worth an author's attention: **the write-guard does not see per-tree stale writes.** A checkout-boundary guard catches a stale pre-switch path writing one tree's state into another's only while per-tree entries are non-exempt. Once the whole directory legitimately resolves to main, the guard cannot tell a correct per-tree write from a stale one. The per-tree isolation boundary sits inside `.gaia/local`, at the tree key, where a checkout-boundary guard structurally cannot reach. Under this model **the key is the isolation.**

The checkout-root `.env` / `.env.*` secret files are symlinked into each worktree separately; they sit outside `.gaia/local` and are not part of this model, but the linking survives it.

## The runtime's own isolation, and its two arms

Everything above is GAIA's model: which tree an action belongs to, and where main is. The Claude Code runtime enforces a **separate** rule of its own on any session working inside a linked worktree, requiring that every operation be verifiably confined to that worktree, and that rule has **two arms**. Which one applies depends on how the session got into the tree: the **main-thread arm** holds a session switched in with `EnterWorktree`, the **dispatched-agent arm** holds a subagent given a working-directory override, a Code Audit Team member or any other agent dispatched into a tree. The arms apply the same tests at different thresholds, so a command a dispatched agent runs without trouble can be refused outright on the main thread, and a refusal seen under one arm says nothing about the other, in either direction.

**The refusal wordings belong to the Claude Code runtime, and this page observes them rather than enumerating them.** Nothing in this repository emits these strings and nothing here can list them, so each test below carries one observed wording as an illustration rather than as a catalogue entry, taken under whichever arm it was observed; the same test under the other arm reads `session` where the quotation says `agent`, or the reverse. Each was observed in September 2026. Successive passes over this section have each met a wording it did not carry, so read what follows as behavior seen, never as a closed set, and expect a refusal whose exact words are not here.

### The tests

**The general whole-command test** refuses a command it cannot verify as a whole even when that command performs no git operation at all: a `python3 <<'PY' … PY` heredoc whose only occurrence of `git` is literal data inside the payload trips it. Naming no git therefore buys a member spec nothing. What it reads is the command as a whole rather than a fixed list of constructs, so what it admits depends on what else the command does: a bare heredoc, pipe, or `&&` chain runs, and that same heredoc composed into a longer command can be refused. It names git operations regardless of whether the refused command has any:

> This agent is isolated in the worktree `<path>`, but this command is too complex to verify that it stays inside the worktree. Refusing to run it - a worktree-isolated agent's git operations must target its own worktree. Split it into plain, separate commands and run them from `<path>`.

**The threshold is where the arms part, and that difference is their whole practical content.** Routing a value through the shell, capturing a command substitution into a variable (`v="$(pwd)"`) or interpolating a shell variable into a path, reliably trips the main-thread arm; the same plain capture (`v="$(pwd)"; echo "$v"`) runs under dispatch. That matters to anyone driving a member spec's steps by hand from the main thread: the specs carry each printed value, the clearance writer's marker path among them, into the next command as a typed literal rather than a capture, which is a shape both arms admit. The arms share this test's predicate and not its threshold, and reading one arm's admitted shape as the other's stays the error this section opens on.

**The repair the message asks for does not cover every command it fires on.** Splitting into plain, separate commands repairs a compound, and for a compound it is the right advice: spell paths out in full and re-read a value rather than capturing it, since shell state does not survive between calls anyway. It repairs nothing when the refused command is already plain and its only mention of the VCS sits in a **text payload** the command carries, a `gh pr create --body-file -` reading a heredoc whose payload is a description containing the word as prose. What trips the test there is the content of an argument handed to another program, so the repair is to move the payload out of argv and into a file and pass the path (`--body-file <path>`), which runs.

**The git-specific whole-command test** refuses a compound that names `git`, in wording that tracks the general test's and names `git` where that one does not:

> This agent is isolated in the worktree `<path>`, but this command names git in a form too complex to verify that it stays inside the worktree. Refusing to run it - a worktree-isolated agent's git operations must target its own worktree. Split it into plain, separate commands and run them from `<path>`.

**What trips that test is `git` sharing a command with a command substitution, and the controls below separate it from what runs.** `AUDIT_ROOT="<literal path>"; git -C "$AUDIT_ROOT" rev-parse --show-toplevel` **runs**, so a variable in the `-C` operand is not itself the trigger, and neither is a compound that names `git`. `X="$(git rev-parse --show-toplevel)"; echo "$X"`, a nested `git` with no `-C` and no parameter-expansion default, is **refused**. So is `git -C <literal path> merge-base … > <file>; BASE="$(cat <file>)"`, whose substitution holds no `git` at all: the two only have to share the command. The token is matched as a substring, so a `.github/` path inside a substitution trips it too, while the same script invoked by its literal path as a plain command runs. A multi-command block trips the general test above however its `git` calls are spelled, so the repair is the one the message asks for: one plain command per call, each value a command prints typed into the next one as a literal.

**Two further tests refuse on the dispatched arm without naming a construct the refusal above does.** A command that feeds `git` its arguments from stdin (`xargs`, `parallel`) is refused because the repository it targets cannot be verified, and a command name computed at runtime inside a substitution (`D="$("$ROOT/.gaia/scripts/<script>.sh" …)"`) is refused because it cannot be shown not to be `git`. The `code-audit-*` member specs are written against all of them: every command that names `git` is plain, every root and value is typed literally, and the one derivation that needs a multi-command body, the review scope, runs as a single script invoked by its literal path (`.gaia/scripts/audit-resolve-scope.sh`), which the runtime does not look inside. The default member's disposition pipeline carries no exception: the eligibility set comes from that same scope-resolver call under `--eligibility`, which runs under dispatch confinement the same as everything else on this list.

**The per-construct test** refuses a payload whose quoting it cannot verify, a `printf` string carrying unescaped apostrophes for one:

> this command runs a string through `<construct>`, which can't be verified to stay inside the worktree

That wording is an observation under dispatch. Nothing here establishes what the main-thread arm does with the same payload, and its absence from an observation is not evidence that the arm lacks the test.

**Why the split is worth recording.** The member specs are written for dispatched members, and dispatched members are what execute them. Driving those same steps by hand from an `EnterWorktree` session hits the main-thread arm, and **that arm's threshold** is evidence about the hand-driven case only. Generalizing it to the specs reads a prescribed command as unrunnable while the audience it is written for runs it fine, which is a real conclusion to reach and a wrong one. The mirror-image error is just as available and reads the same way: a dispatched member **can** be refused, on any of the tests above, so meeting a refusal while dispatched is not grounds for dismissing it as an artifact of the hand-driven case. The arms share their tests and differ in threshold; a refusal under one still says nothing about the other, in either direction.

### The same rule seen from the Write tool

Confinement is not Bash-specific. Write and Edit apply it to `file_path`, and a path under a linked worktree's `.gaia/local/**` trips it (and `<wt>/.notebook/**` the same way): the single symlink resolves to the main checkout, so the target leaves the tree. The wording is different again, and its advice does not fit this case, because the path given already **is** the worktree path and there is no worktree copy to redirect to:

> This session is isolated in the worktree `<path>`. Edit the worktree copy of this file instead of the shared-checkout path.

The identical write from Bash succeeds. That asymmetry is the whole surprise, and it stays surprising until the shared confinement rule is visible behind both tools.

**`.claude/hooks/block-worktree-path-mismatch.sh` is not the source of that denial.** The hook exempts the path: `gaia_registry_classify cache/mutation-scratch` returns `ephemeral`, and the hook exits 0 for every scope but `per-tree`, so it allows the very call the runtime refuses. Attributing the refusal to the hook sends a reader to widen an exemption that is already correct, and to a fix that cannot change the outcome. The denial comes from the runtime's own isolation, and the way out is the tool, not the guard: write the path from Bash.

### The permission check on the links

Separate from isolation, Claude Code's permission check covers both the path a tool call names and the file it resolves to. A Bash `rm`, `mkdir` or `cp` on `<wt>/.gaia/local/**` or `<wt>/.notebook/**` resolves into the main checkout, which an `EnterWorktree` session treats as outside its working directories, so it prompts in default and auto mode alike, on the main thread and in every subagent, unless an allow rule matches both spellings. `permissions.additionalDirectories` does not carry over the switch.

`.gaia/scripts/link-worktree.sh` therefore merges `Edit` and `Read` allow rules for each linked state path, under both the main-checkout and the `.claude/worktrees/*/` spelling (a worktree created outside `<main>/.claude/worktrees/` gets no rule for its own link spelling, and the linker logs an `uncovered:` line saying so), into the main checkout's `.claude/settings.local.json`, the local settings file Claude Code reads inside a worktree. The rules hold this machine's absolute path, so the linker writes them only when git ignores that file, merges them into whatever it already holds, and leaves a file that is not a JSON object with an array `permissions.allow`, or that is a symlink, untouched. PreToolUse hook denies still apply over them, so the protected paths under `.gaia/local` stay guarded. The rules do not lift the isolation refusal above: Write and Edit there are still refused. Deleted rules return on the next provisioning.

## Ports per worktree

Every checkout owns stable dev, Storybook, and Playwright ports, so two trees never fight over one. The main checkout is slot 0 and keeps the default ports; each linked worktree holds a slot of its own, and its ports are the defaults offset by that slot. The slots cover the `apps/web/` package only; a backend beside it gets no slot, and [[Claude Integration Conventions#A backend and worktrees]] covers the choice that leaves.

**The ledger.** A slot ledger lives in main-anchored state (`.gaia/state-registry.json` declares it and its siblings, which hold the removal tombstones and the launch and session records). Because the ledger is main-anchored, every tree of the project sees the same assignments; a lock guards only the ledger's read-modify-write and is never held across a wait or a signal. The ledger cannot see another GAIA project's worktrees, so each assigned slot also takes a claim in a machine-wide directory every project shares (under `XDG_STATE_HOME`, else `~/.local/state`, at `gaia/ports/`), so two linked worktrees on one machine never share a slot; when that directory cannot be written, the ledger is the only guard. Main checkouts are not claimed, so every project's main checkout keeps the default ports. Provisioning assigns the lowest slot no ledger entry or live claim holds and whose ports no other tree's or unidentified server holds. A tree keeps its slot on every later entry, unless another project's live tree claims it, in which case the tree moves to the next free slot and its port file is rewritten. A claim naming a removed or recreated tree holds nothing. The logic is in `.gaia/scripts/worktree-ports-lib.sh`. Moving the base ports off 5173 and 6006 takes edits in three files that must agree: [[Customizing GAIA#Changing the base ports]].

**The port file.** Provisioning writes the slot's ports to `apps/web/.gaia-ports` on every entry, derived from the ledger, so an edit to it is overwritten. It lives beside the frontend config that reads it rather than in `.env` or `.gaia/local`: the linker symlinks every `.env` variant, and `.gaia/local` is one symlink shared by all trees, so a port file in either place would hand every worktree the same ports. The file is gitignored and kept out of the Docker build context. `bash .gaia/scripts/ports.sh` prints the tree's ports, and the Vite, Playwright, and Storybook entry points read the same file.

**Reclaim.** A slot is freed when its tree is no longer a registered worktree or its directory is gone. A locked worktree whose directory exists keeps its slot. A worktree recreated at the same path gets a fresh assignment, and `git worktree move` reassigns the moved tree's slot on its next entry.

**Refusals.** A linked worktree with no port file has no ports of its own and refuses `pnpm dev`, `pnpm storybook`, and `pnpm pw` rather than borrow main's, naming `bash .claude/hooks/provision-worktree.sh <worktree-path>` as the fix; `typegen` and `build` still run. A taken port is refused rather than drifted from: `pnpm dev` and the `pnpm storybook` launcher are strict. Only the launcher is strict about Storybook, so a direct `storybook dev` bypasses it and can drift to another port. Playwright reuses a server on its port only when that server belongs to its own tree, and refuses one that does not. Ownership is decided by the nearest enclosing `.git` of the listener's working directory, because GAIA's worktrees nest inside the main checkout and a path-prefix test would give every tree's server to main.

**Automatic cleanup.** Servers are stopped only on positive evidence, after re-verifying the process identity (start time, command, working directory, and that it still listens on the port) immediately before each signal. Two cases qualify: a server left running from a removed worktree, and a server recorded as launched by a Claude session that has since ended. The dev server and the Storybook launcher record themselves only when a Claude session launched them. Cleanup runs at worktree entry, at slot reclaim, and at a real session start (`startup` or `resume`); `/clear` and compaction stop nothing. A server a human started, a server started before these records existed, and a server on a port another live tree owns are never stopped automatically, so the ask-first rule applies to them. Apart from cleanup, the Quality Gate's dev smoke test (`.gaia/scripts/dev-smoke.sh`) stops the server it started and a dev server on this tree's dev port whose launch record names the current Claude session or its host process, both through the same verified stop, and refuses rather than stops any other holder of the port. The process logic is in `.gaia/scripts/server-process-lib.sh`.

**What Claude is told.** Worktree entry, session start, and `/clear` or compaction inside a linked worktree print one context line carrying the tree's ports and the ask-first rule. The rule for Claude's own behavior is `apps/web/.claude/rules/ports.md`.

## Choosing isolation

Work that closes an issue, a debt fix and ad-hoc committed work all isolate through `.claude/skills/gaia/references/isolation.md`, which owns the decision order, the prompt and the worktree-creation call. A worktree is renamed to its canonical branch name straight away ([[Naming Conventions]]). After the merge, `## 8. Cleanup` of `.claude/skills/gaia/references/work-lifecycle.md` removes the tree and deletes the branch.

## Kept worktrees

Post-merge cleanup runs `.gaia/scripts/worktree-removal-check.sh` before it removes a tree, and stops rather than discard work the tree still holds (its header names the conditions). When it stops, it records the tree in a main-anchored ledger that `.gaia/state-registry.json` declares. At every session start, `.claude/hooks/wiki-session-start.sh` lists the orphaned kept trees with why each was kept, how long since its last commit, and the removal commands, and prints nothing when there are none. Candidates are the ledger's trees plus each linked worktree whose upstream reads `[gone]`; the ledger covers the window before a fetch prune marks a kept tree's upstream gone.

A candidate is orphaned, and listed, only when all of these are confirmed; unknown on any of them means it is not listed:

- **Merged.** A ledger tree is merged by construction, because cleanup runs only after the merge. A `[gone]` tree is merged when its tip is on its remote's default branch, or when a cached `gh` lookup found a merged pull request whose head is that tip. A squash merge defeats the tip test, so the lookup confirms it; the lookup runs detached, at most once an hour, never on the session-start path, and with `gh` unavailable the tree stays unlisted until it can run. This is also what lists a kept tree whose ledger write failed. The reminder lists merged trees only: an abandoned or unmerged tree is out of its scope.
- **No live Claude session in it.** Worktree provisioning records which tree each session starts in or enters, and the reminder checks that session's host process, read from the record the ports hook keeps. A host that has exited releases the tree; one that cannot be read holds it. The ports dead-session reap deletes an exited session's host record, so it deletes that session's occupancy record in the same step, rather than leaving the tree reading as unreadable. Held trees are counted in one line instead of listed.
- **Not the starting session's own tree.**

Nothing detects a person working in a tree outside Claude, so the block tells Claude to remove a listed tree only when the user names it, and to confirm each one when asked to remove them all. A `[gone]` tree had no removal check run on it and, with the upstream gone, the check cannot count its unpushed commits, so its next step runs the check and compares the branch against the base before a plain `git worktree remove`; ledger trees, which the check already examined, keep the forced removal wording. The reminder never removes a tree. It drops a ledger line once git no longer lists its tree, and an occupancy record of a checked tree once its session has exited (the ports reap drops the rest). The logic is in `.gaia/scripts/kept-worktrees.sh`.

## What is permanent

The registry is the only list. Inside a linked worktree, `.claude/hooks/block-worktree-path-mismatch.sh` denies an Edit, Write, or MultiEdit to a `.gaia/local/` path that no registry entry recognizes, so drift written there surfaces rather than vanishing. Writes from the main checkout, or through Bash, are not checked. That is the defense an adopter clone carries.

Git's stash stack is shared state outside the registry: every worktree reads and writes one `refs/stash`, so a bare `git stash pop` in one tree can take another tree's entry. The destructive-git guard lets the stash write verbs act only on the current branch's entries ([[Git Workflow]]), and both reapers drop a spent branch's entries ([[Local Working State#Pruning]]).

Repo-root tooling is a separate hazard from anything the registry governs: a command with no notion of "tree" at all can still walk into one. The `format` script (`prettier --write` over a root-anchored glob) relies on Prettier's default ignore resolution, `.gitignore` plus `.prettierignore`, to stay off untracked and build-output paths, `.claude/worktrees/` included. Passing `--ignore-path` to that command replaces Prettier's ignore set rather than adding to it, which drops the implicit `.gitignore` read and lets the same glob descend into every live worktree; a `--write` there lands silently in another session's in-flight tree. The `format` script GAIA ships does not pass that flag; keep it that way when editing it.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: two enforcement mechanisms persist in this repo against re-creating the problem in the next cross-cutting feature.

1. The derivation scan: a hand-rolled main-checkout derivation in tracked source fails the build (`check-main-root-derivation.bats`).
2. The concurrency meter runs in CI (`meter-gate.sh`): two trees off the same base drive audit, PR, and merge cycles concurrently, some scenarios directly and some simulated, and nothing from one leaks into the other.

Both run from release-excluded suites, so they guard maintainer changes. The registry rule has no CI check; the path-mismatch hook above is its only enforcement.
<!-- gaia:maintainer-only:end -->

## Adding state or a hook correctly (the checklist)

- **New piece of `.gaia/local/` state?** Decide its scope from the four above (durable-co-written → shared with a key; durable-one-tree → per-tree; one-canonical or coordination → main-only; throwaway → ephemeral). Add its registry entry (scope, reason, and a key if shared) in the same change. Do not add it to any hand-written list; there are none to add it to.
- **Need the main checkout root?** Source the resolver and call it. Do not derive it. Keep your caller's failure disposition: a guard fails open, a reader stands down, a hard script aborts with the named reason.
- **Need to know which tree an event is for?** Read the acting event's working-directory field through the identity rule; pick your class's failure direction for undeterminable identity. Never key on `session_id` or `agent_id` for a tree.
- **Writing a hook that touches per-tree state?** Address it under the tree key, not a bare relative path. A bare `.gaia/local/<thing>` resolves to main's one copy for every tree.

## Cross-references

- [[Local Working State]]: the `.gaia/local/` folder, its pointer to the state registry, and the session-start janitor.
- [[Notebook]]: the main-anchored `.notebook/` that holds research.
- [[Claude Hooks]]: the hook surface and the per-agent working-directory measurement the identity rule rests on.
- [[PR Merge Workflow]]; the audit → PR → merge cycle the concurrency test drives, and the branch-own-digest clearance markers.
