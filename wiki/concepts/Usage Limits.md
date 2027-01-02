---
type: concept
status: active
created: 2026-11-24
updated: 2027-01-02
promoted_at: 2026-11-24T12:58:43Z
promoted_hash: sha256:3c5b253e636ca89a358253e66dccc981d931e21912a2589e3f6c2875ebde7c1e
pr_number: 3805
tags: [promoted, concepts]
---

# Usage limits

GAIA's mod, `.claude/skills/gaia-mod/`, watches the account's 5-hour and 7-day usage windows. When one fills up it shows a message and the work goes on. At 99% Claude saves its work and pauses, and goes on by itself after the reset.

## What a person sees

At a window's red percentage, a message stands above the prompt, in the terminal and in Claude Desktop. It is meant to show in VS Code too, which nobody has tried yet:

> You've used 91% of your 5-hour limit. At 99%, Claude will save its work and pause until 15:51.
> `Save and stop now` `Keep going`

The progress of an audit this session runs stands above it ([[Audit Driver#While it runs]]).

Claude also says it in the chat, once for each window until the window starts over (`## The pause`), because Remote Control shows no row. The person can answer there, in any words.

| Choice | Button | In the chat | What happens |
| --- | --- | --- | --- |
| Nothing | | | The work goes on. At 99% Claude saves and pauses, and starts again after the reset. |
| Keep going | yes | yes | The same, without the message. |
| Save and stop now | yes | yes | Claude finishes the step, saves, and waits for the person. Nothing starts it again. |
| Don't pause | | yes | Claude works on past 99%, for instance on paid credits. |

`Don't pause` holds for this session until that window resets, and `Keep going` until the window starts over. `Don't pause`, asked for while no window is at its line, holds for every window. `Save and stop now` holds until the person presses a nudge, writes once the turn has ended, or asks Claude in a running turn to go on. When both windows are at their line, the message names the one that resets last.

## The percentages

Each window has two, from 1 to 100:

- **Yellow** (75 by default) only colors the window in the status bar.
- **Red** (90 by default) colors it red and shows the message. From there on `/gaia-next` takes no job ([[GAIA Next Usage Pause]]), and an audit does not start without a check (`.claude/doctrine/rate-limit-checkpoint.md`, `## Before an audit`).

The person types `/gaia-limits` to see them, and for example `/gaia-limits 5-hour 75 90` to set yellow and red. Claude cannot run it, and in a headless session it shows them but changes none. They are four optional fields of the autonomy file, which [[Autonomy Switch]] describes. When yellow is not below red, red wins. With red at 99 or 100 the message and the pause come together at 99%.

## The pause

- **How Claude hears of it.** With the result of its next tool call, so the running turn is not cut off. When only background agents work, the mod sends a message of its own. When a turn ends at 99% with no tool call left, the session stays asleep, and the next turn starts with the pause.
- **Going on.** The mod compares the clock with the reset every 30 seconds, so it also works after the computer slept, and it starts Claude once.
- **What ends the automatic start.** Only the person: something they write while Claude rests in the pause, Stop, `/clear`, `/resume`, or closing Claude Code. When they write, Claude says that it will not start by itself. A message from another session, a finished agent or a hook's text neither ends it nor is a reason to work before the reset.
- **Words written while a turn runs**, such as the one that saves, leave the pause and the start as they are, unless the person asks to work on or to stop.
- **Once until the window starts over.** After the person goes on by hand, Claude does not pause again until that window starts over: it resets, or its figure is under its yellow percentage while no pause stands, as after a move to a larger plan.
- **An autonomous session** ([[Autonomy Switch]]) that stays open pauses and goes on in the same way.
- **A headless run** ends with its turn, so nothing could start it again. When it starts an agent or a workflow while the 5-hour window is at red, it is told to save and stop. The mod stops it at nothing else.

What Claude does on each of these: `.claude/doctrine/rate-limit-checkpoint.md`.

Nothing watches the limit while only an audit runs, because its model calls are sessions of their own. And a window can jump past 99% in one answer, above all on a small plan.

## The reading

- **One file per session.** `<main checkout>/.gaia/local/cache/shared/rate-limits/<session_id>.json`, reached from every linked worktree through its `.gaia/local` symlink, and only for a UUID-shaped session id (`gaia_is_session_id` in `.gaia/scripts/session-id-lib.sh` is the one UUID rule). It holds `version` 2 and, for `five_hour` and `seven_day` only, `used_percentage`, `resets_at`, `changed_at`, `confirmed` and a `history` of changes capped at 48 entries.
- **The mod** is the only writer of a reading. Claude Code loads it from its folder in the terminal, in headless runs and in Claude Desktop, and hands it the account's figures after a turn and when a window moves. It runs `rate-limits.sh write` when a figure differs from the last one it stored, or when that store is a few minutes old, after the turn's own work, and a failure is silent: the next measurement tries again. The web app holds a generated copy, since Claude Code loads a mod only from the folder a session starts in ([[Package Descriptor]]).
- **No reading.** A session has none until Claude Code has its first figures (at the latest after the first response), none without a Claude subscription, and none when Claude Code does not load the mod: an untrusted folder, a mod turned off, an organization's policy, or a Claude Code too old for mods. `/setup-gaia` warns when it does not load. Without figures there is no message and no pause. In Claude Desktop, a session in a worktree loads the mod from the main checkout's `.claude/skills`, as a normal one does.
- **The write.** `gaia_rate_limits_write` in `.gaia/scripts/rate-limits-lib.sh`, which that command calls, writes only the named session's file, atomically (`<file>.tmp.<pid>`, then `mv -f`), in one jq process. The jq program text lives in `.gaia/scripts/rate-limits-programs-lib.sh`.
- **Writer rules per window.** A session's first reading of a window is stored unconfirmed. A reset time more than 600 seconds from the stored one replaces the window and its history. In the same window a different figure replaces the stored one in either direction, appends one history entry and is confirmed. An equal figure rewrites nothing, so an idle session repeating an old figure never moves its file. A refused reading exits 2 with `rate-limits: invalid reading` and leaves the file untouched. A reset later than now plus the window's longest length plus the same-window slack is refused, and one earlier than now minus the longest length is ignored.
- **Latest-change choice.** Per window, over the 32 most recently modified UUID-named files, each parsed on its own. An entry counts only when its file is version 2 and it passes `valid_entry` in `.gaia/scripts/rate-limits-programs-lib.sh`. Unexpired beats expired, confirmed beats unconfirmed, the newest `changed_at` wins among confirmed and the oldest among unconfirmed, then the lower session id.
- **Display.** The statusline never writes a reading. It shows the figures Claude Code hands it. A window missing from them comes from the session's own file, and until Claude Code hands it any, it shows what the reader below prints for the session. An expired window renders `reset`.
- **Reader.** `bash .gaia/scripts/rate-limits.sh read` prints one line per window: its percentage, `at its <red>% line` when it has reached red, its reset time, countdown and burn-rate projection, how long ago the figure changed, and ` unconfirmed` when it is. Without any it prints `no reading`. It always exits 0. When `CLAUDE_CODE_SESSION_ID` names a session with a valid reading file it prints only that file's windows, since another session's file may belong to another account sharing the cache; otherwise it prints the latest-change choice per window. `GAIA_RATE_LIMITS_NOW` and `TZ` pin the clock for tests. `bash .gaia/scripts/rate-limits.sh windows` prints the session's own windows, never another session's, as tab-separated records for the `/gaia-next` usage pause; the script's header gives the record shape.
- **State.** The state registry has a live row for the readings folder with 7-day age retention.

## The write guard

`.claude/hooks/block-audit-loop-write.sh` refuses a session's own Write, Edit, MultiEdit, Bash or Monitor call that writes, moves or deletes a session reading, runs `rate-limits.sh write` or `write-levels`, or loads its library and calls `gaia_rate_limits_write`. Reads stay allowed. The hook's header lists the spellings it covers and its limits.
