---
type: decision
status: active
date: 2026-10-08
created: 2026-10-08
updated: 2026-12-11
tags: [decision, hooks, performance]
---

# Per-call Bash hook cost cut

Every tool call pays for every hook registered on its matcher, so hook process count is a per-call tax. A typical Bash call runs about 14 hook processes and 12 `jq` processes, about 500 ms of summed hook wall time (Claude Code 2.1.293). Read and Grep calls each run one guard and one `jq`.

## Decisions

- **`if` gating on advisory hooks only.** Advisory hooks (artifact capture, the debt sentinel, the issue-claim release, the doctrine inject) carry an `if` rule in `.claude/settings.json`, so Claude Code spawns them only for matching commands. Deny guards never use `if`: they must run on every call. A Claude Code version that ignores `if` runs the gated hooks on every call, which costs time but loses nothing. A live probe pins which command shapes spawn each gated hook. Claude Code does not dedupe identical PostToolUse handlers, so a chain matching two of one hook's rules spawns it twice; the doctrine inject's per-session marker makes the second run inject nothing.
- **One payload read per hook.** `.claude/hooks/lib/hook-payload.sh` reads every payload field a hook needs with one `jq` call into shared globals. A hook calls the reader at line start so the jq-availability lint sees it. An empty payload exits 0; an unreadable one exits 2 in the guards and 0 in the advisory hooks.
- **One read-side guard.** `block-sensitive-read.sh` is the whole read-side guard for dotenv files and key, certificate and credential paths across Read, Grep, Bash and Monitor; an input matching both classes gets the dotenv reason. `block-secrets-write.sh` carries the dotenv write-path deny. `.claude/hooks/lib/git-segments.sh` holds the segment helpers: the two git deny guards share `gaia_collapsed_substitutions`, and they, `block-pattern-kill.sh` and `block-sensitive-read.sh` (through `lib/reader-operands.sh`) read a segment's command word with `gaia_segment_command_word_set`; `block-pattern-kill.sh`, `block-rm-rf.sh`, `block-fork-pr-checkout.sh` and `block-pr-reviewer-audit-read.sh` strip bytes with `gaia_delete_matches_set`; `block-main-destructive-git.sh` skips the checkout resolution on every git subcommand other than commit and push.

## Related

- [[Claude Hooks]]
