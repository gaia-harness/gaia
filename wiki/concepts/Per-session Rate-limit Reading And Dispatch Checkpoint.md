---
type: concept
status: active
created: 2026-11-24
updated: 2027-01-01
promoted_at: 2026-11-24T12:58:43Z
promoted_hash: sha256:3c5b253e636ca89a358253e66dccc981d931e21912a2589e3f6c2875ebde7c1e
pr_number: 3805
tags: [promoted, concepts]
---

# Per-session rate-limit reading and dispatch checkpoint

GAIA's usage mod writes each session's 5-hour and 7-day rate-limit windows to that session's own reading file, and a main session dispatching an Agent, Task or Workflow at or above its own warning band is handed its own reading and a pointer to the policy for acting on it. A limit reset or an account switch shows at once, an idle session's old figure never moves a reading, and nothing ever blocks a dispatch.

## Behavior

### The per-session reading

- **One file per session.** `<main checkout>/.gaia/local/cache/shared/rate-limits/<session_id>.json`, reached from every linked worktree through its `.gaia/local` symlink, and only for a UUID-shaped session id (`gaia_is_session_id` in `.gaia/scripts/session-id-lib.sh` is the one UUID rule). It holds `version` 2 and, for `five_hour` and `seven_day` only, `used_percentage`, `resets_at`, `changed_at`, `confirmed` and a `history` of changes capped at 48 entries.
- **The usage mod.** `.claude/skills/gaia-usage/` is the only writer of a reading. Claude Code loads it from that folder in the terminal, in headless runs and in Claude Desktop, and hands it the account's figures after a turn and when a window moves. It runs `rate-limits.sh write` when a figure differs from the last one it stored, or when that store is a few minutes old, after the turn's own work, and a failure is silent: the next measurement tries again. The web app holds a generated copy, since Claude Code loads a mod only from the folder a session starts in ([[Package Descriptor]]).
- **No reading.** A session has none until Claude Code has its first figures (at the latest after the first response), none without a Claude subscription, and none when Claude Code does not load the mod: an untrusted folder, a mod turned off, an organization's policy, or a Claude Code too old for mods. `/setup-gaia` warns when it does not load. In Claude Desktop, a session in a worktree loads the mod from the main checkout's `.claude/skills`, as a normal one does.
- **The write.** `gaia_rate_limits_write` in `.gaia/scripts/rate-limits-lib.sh`, which that command calls, writes only the named session's file, atomically (`<file>.tmp.<pid>`, then `mv -f`), in one jq process. The jq program text lives in `.gaia/scripts/rate-limits-programs-lib.sh`.
- **Writer rules per window.** A session's first reading of a window is stored unconfirmed. A reset time more than 600 seconds from the stored one replaces the window and its history. In the same window a different figure replaces the stored one in either direction, appends one history entry and is confirmed. An equal figure rewrites nothing, so an idle session repeating an old figure never moves its file. A refused reading exits 2 with `rate-limits: invalid reading` and leaves the file untouched.
- **Latest-change choice.** Per window, over the 32 most recently modified UUID-named files, each parsed on its own. An entry counts only when its file is version 2 and it passes `valid_entry` in `.gaia/scripts/rate-limits-programs-lib.sh`. Unexpired beats expired, confirmed beats unconfirmed, the newest `changed_at` wins among confirmed and the oldest among unconfirmed, then the lower session id.
- **Display.** The statusline never writes a reading. It shows the figures Claude Code hands it. A window missing from them comes from the session's own file, and until Claude Code hands it any, it shows what the reader below prints for the session. An expired window renders `reset`.
- **Reader.** `bash .gaia/scripts/rate-limits.sh read` prints one line per window with its band word, reset time, countdown, burn-rate projection, how long ago the figure changed and ` unconfirmed` when it is, or `no reading`, and always exits 0. When `CLAUDE_CODE_SESSION_ID` names a session with a valid reading file it prints only that file's windows, since another session's file may belong to another account sharing the cache; otherwise it prints the latest-change choice per window. `GAIA_RATE_LIMITS_NOW` and `TZ` pin the clock for tests. `bash .gaia/scripts/rate-limits.sh windows` prints the session's own windows, never another session's, as tab-separated records for the `/gaia-next` usage pause; the script's header gives the record shape.
- **Bands.** `.gaia/scripts/rate-limits-lib.sh` owns every band value and the tier map. The 5-hour window bands on the standard set on every plan. The 7-day window bands on the set of the account's plan tier, and a missing, unreadable or unmapped tier gets the standard set.
- **Tier.** The tier is one string key of Claude Code's profile, read lazily: only when the chosen whole 7-day figure reaches the lowest 7-day warning of any set, so the statusline path never opens the profile. Nothing else from the profile, and neither the tier string nor a band-set name, reaches output, a file or a log.
- **State.** The state registry has a live row for the readings folder with 7-day age retention. The earlier single shared file and its temporaries are registry residue, which `residue-sweep --apply` deletes once the folder exists.

### The write guard

`.claude/hooks/block-audit-loop-write.sh` refuses a session's own Write, Edit, MultiEdit, Bash or Monitor call that writes, moves or deletes a session reading or a checkpoint marker, runs `rate-limits.sh write`, loads its library and calls `gaia_rate_limits_write`, or changes the account tier the bands read. Reads stay allowed. The hook's header lists the spellings it covers and its limits.

### The dispatch checkpoint

- **Hook.** `.claude/hooks/rate-limit-checkpoint-inject.sh`, PreToolUse on `Agent|Task|Workflow`. It reads only the dispatching session's own reading, never another session's. It is silent in a sub-agent (the payload carries `agent_id`), with no reading, for a window below its band or expired, and when the session already heard that band of that window. Otherwise it emits one `additionalContext` with a `Rate-limit checkpoint: <name> <band> band (<P>%), resets <when>.` line per qualifying window, the reader's lines and `Policy: .claude/doctrine/rate-limit-checkpoint.md`. It always exits 0 and never blocks.
- **Marker.** `<main checkout>/.gaia/local/cache/rate-limit-checkpoint/<session_id>.json` records, per window, the `resets_at` and the band last spoken. A fall to a lower band lowers the marked band silently, so the next climb speaks again. A reset time more than the same-window slack (`GAIA_RATE_LIMITS_SAME_WINDOW_SECONDS`, `rate-limits-lib.sh`) from the marked one starts from clear.
- **Cost.** The hook runs at most two jq processes: the report program and, only past the tier threshold, the profile read. It fails open on a bad own file or an unwritable marker folder.
- **Doctrine.** `.claude/doctrine/rate-limit-checkpoint.md` owns the policy by band word and says when a large fan-out step runs the reader itself.

## Divergence

- **Hook timing.** Every path with a reading (below-warning, band-marked, firing, tier read) pays the libraries, the full root resolution and one jq, and the tier read pays a second jq for the profile, so all of them take more than 50 ms.
  <!-- gaia:maintainer-only:start -->
  Budgets and figures: `wiki/concepts/Workflow Doctrine.md` `## Measurements`.
  <!-- gaia:maintainer-only:end -->
- **Reset bounds.** The writer keeps the window-length bounds on a reset time: a reset later than now plus the window's longest length plus the same-window slack is refused, and one earlier than now minus the longest length is ignored.
