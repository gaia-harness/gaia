---
type: concept
status: active
created: 2026-04-20
updated: 2027-01-02
tags: [concept, claude, hooks]
---

# Claude Hooks

GAIA's hooks are the scripts in `.claude/hooks/`, registered in the root `.claude/settings.json`. The header of each script says what it refuses, what it lets through and its known limits.

A denied Bash call runs none of its commands, and the reason names only the refused one. Never chain a command whose failure you would not notice, such as filing an issue, with one a hook may deny: give each its own call.

## What a hook's result does

- A `PreToolUse` hook refuses a call only by exit 2 with the reason on stderr, or by exit 0 with JSON `permissionDecision: "deny"` on stdout.
- On any other exit code, a missing script or a timeout, the call runs, unless the registration sets `"onFailure": "block"`.
- After `ExitWorktree` the session keeps the worktree's registrations, but each command looks for its script in the checkout the session is now in. A script that only the worktree's branch has is then missing, and a registration with `"onFailure": "block"` refuses every call it matches, with a message that gives the way out. The merge check, `pr-merge-audit-check.sh`, is the exception: when its script is missing or gives no answer, only a merge is refused. When `autonomy-sweep.sh` is the missing script, `EnterWorktree` still goes through, and so does `ToolSearch`, which may have to load it first. What to do before leaving, and when a call is refused after a merge: `.claude/skills/gaia/references/work-lifecycle.md`, `## 4. Enter the worktree` and `## 8. Cleanup`.
- `permissionDecision: "ask"` puts the call to the user. Use it only when nothing in the call tells a wanted one from an unwanted one; an unattended session treats it as a denial.
- Claude never sees the stderr of a hook that exits 0. To tell Claude something without refusing, print JSON with `additionalContext`.
- A sub-agent's payload, a fork's included, carries `agent_id`; the main thread's does not. Both carry the same `session_id`.

## Adding hooks

1. Write `.claude/hooks/<name>.sh`, starting from `.claude/hooks/block-no-verify.sh`, and make it executable. Keep its `jq` check and its way of loading libraries, from the script's own location and never the working directory. In the `jq` check, replace `git` with text that every call your hook refuses contains: without `jq`, a call that lacks it is allowed. The header of `.claude/hooks/lib/jq-availability.sh` says when to pass none. A hook that only informs starts from `.claude/hooks/issue-claim-release.sh` instead, which exits 0 when `jq`, a library or a readable payload is missing. To react to one command, such as `gh pr create`, use `.claude/hooks/lib/verb-arming.sh` instead of a pattern of your own. A hook that judges the repository or branch a command acts on handles both `git -C <path> ...` and `cd <path> && git ...`; test each.
2. Write for the bash 3.2 that macOS ships. Under `set -u` it aborts on `"${items[@]}"` when the array is empty: write `"${items[@]+"${items[@]}"}"`. Split or strip command text with the functions in `.claude/hooks/lib/safe-read.sh`, not `${text//.../...}`, whose time on bash 3.2 grows far faster than the text when the pattern matches often.
3. Register it in the root `.claude/settings.json` through the `update-config` skill, copying the command form of an existing entry. The user is asked to approve the edit, so an unattended session cannot make it. A hook that refuses shell commands takes the matcher `Bash|Monitor`, since Monitor runs them too, and never an `if:` filter, which can miss a call. A hook that only informs may use one. A hook registered with `"onFailure": "block"` also copies the fallback after the script path, with its own script name throughout: from the `PreToolUse` entry of `autonomy-sweep.sh` when its matcher covers `EnterWorktree`, as `*` does, otherwise from the `autonomy-gate.sh` entry. Both refuse every call the hook matches while its script is missing. When other commands must still run then, copy the whole command of the `pr-merge-audit-check.sh` entry instead and change its script name, its message and the text it looks for in the call.
   <!-- gaia:maintainer-only:start -->
   GAIA maintainers: `.gaia/tests/hooks/hook-missing-script.bats` checks the fallback, and `pr-merge-audit-check-registration.bats` beside it checks that of the merge check.
   <!-- gaia:maintainer-only:end -->
4. Run `bash .gaia/scripts/check-hook-command-rooting.sh .`, then `./.gaia/cli/gaia packages sync-settings`: until then a session launched in a package runs without the new hook.
5. Test it with a call it must refuse and one it must allow:

```
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"<command to test>"}}' | bash .claude/hooks/<name>.sh; echo "exit=$?"
```

A hook that keeps state between calls or worktrees also follows [[Worktrees#Adding state or a hook correctly (the checklist)]].

## Disabling or overriding a hook

1. Tell the user what the hook protects, from its header, and confirm which call they want it to stop refusing.
2. Delete its entry from the root `.claude/settings.json`. Leave its script in place. `.claude/settings.local.json` and a package's `settings.overlay.json` cannot remove a committed hook, and `disableAllHooks` turns off every guard and the GAIA statusline, so never use it to drop one.
3. To change what a hook does, register your own beside it or in its place. Never edit GAIA's script.
4. Run `./.gaia/cli/gaia packages sync-settings`, then confirm that no `.claude/settings.json`, the root's or a package's, still names a hook you removed. Test a hook you registered as in step 5 above; a removed script run by hand still refuses, so that test proves nothing about it.

<!-- gaia:maintainer-only:start -->
In GAIA's own repository, change the script itself.
<!-- gaia:maintainer-only:end -->
