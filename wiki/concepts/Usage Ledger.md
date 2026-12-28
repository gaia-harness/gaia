---
type: concept
title: Usage Ledger
status: active
created: 2026-09-30
updated: 2026-12-28
tags: [concept, cost, usage, data-contract]
---

# Usage Ledger

The usage ledger records every assistant usage message in the repo's Claude Code transcripts (the main checkout and every worktree; sessions, sub-agent sidecars, and workflow sidecars) so what an idea cost, from first research to merged pull request, can be read back later. Transcripts are pruned after 30 days, so capture is incremental: spend is recorded while the transcript still exists, and the ledger outlives it.

It is the only cost store: every figure GAIA prints for a workflow run, a pull request, or an initiative is read from it, except an audit run's own cost, which the audit prices from its own model calls. A retired `cost.jsonl` may remain on disk from an earlier release; nothing reads or writes it. `.gaia/scripts/usage-flush.sh` and `.gaia/scripts/usage.sh` are the source of truth for what is written and read; this page documents what they do, and where the two disagree the scripts win.

## Stores

Everything lives under `.gaia/local/telemetry/` of the main checkout, resolved through the shared main-root resolver (see [[Worktrees]]). The state registry (`.gaia/state-registry.json`) classifies each file; see [[Local Working State]].

| File | Holds |
| --- | --- |
| `usage.jsonl` | `segment`, `binding` (start, close, research, declare), `cursor`, and `activity` rows. Segment and cursor rows carry the optional `act` field (activity facts); readers honor `activity` rows, and no writer ships. |
| `links.jsonl` | `edge`, `unlink`, and `merge` rows |
| `usage-cursors.json` | A regenerable cache of the latest cursor per transcript file and per session and role, so a recorded transcript that moved to another folder is still known. Only the flusher writes it, once per run that recorded something or found an entry missing or stale. It is a hint for which files have nothing to parse; offsets and high-water marks come from the session's own cursor rows. |
| `token-rates.override.json` | The optional, hand-written price override; see [[Token Cost Readout]]. GAIA never writes it. |
| `usage-branch-memo.json` | A regenerable cache of branch-name derivations, the segment model list, and per-store read offsets. The readouts write it without the ledger lock (temp file then rename). Deleting it only costs the next readout time; it never holds an attribution decision. |

Row shapes, abridged:

```json
{"schema_version":1,"kind":"segment","key":"branch:fix/foo","session_id":"<sid>","inherit":false,
 "first_ts":"<iso>","last_ts":"<iso>","messages":12,
 "by_model":{"claude-opus-5-5":{"fresh_input":0,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":0}},
 "agent_type":"main","act":{"b":<epoch ms>,"o":[...],"c":[[<start s>,<length s>]]}}

{"schema_version":1,"kind":"cursor","act":{"b":<epoch ms>,"o":[...]},"session_id":"<sid>",...}

{"schema_version":1,"kind":"activity","session_id":"<sid>","agent_id":"<id>","cover":["<iso>","<iso>"],
 "act":{"b":<epoch ms>,"o":[...]}}

{"schema_version":1,"kind":"binding","type":"research","session_id":"<sid>","ts":"<iso>",
 "ref":"research:<slug>","source":"transcript"}

{"schema_version":1,"kind":"binding","type":"close","session_id":"<sid>","ts":"<iso>",
 "ref":"command:gaia-debt-<UTC stamp>-<4 hex>","workflow":"gaia-debt","source":"record-command","effort":"high"}

{"schema_version":1,"kind":"edge","child":"<ref>","parent":"<ref>","source":"link-command","ts":"<iso>","session_id":"<sid>|null","sidechain":false}

{"schema_version":1,"kind":"merge","pr":123,"key":"branch:fix/foo","merged_at":"<iso>","source":"gh-pr-merge","ts":"<iso>","session_id":"<sid>|null"}
```

A segment's `by_model` is the five-bucket shape the pricing lib reprices (`fresh_input`, `cache_write_5m`, `cache_write_1h`, `cache_read`, `output`). A model whose price rises with the prompt also holds `over_prompt_tokens`, which maps each limit to the same five buckets summed over only the calls whose own prompt was longer: `"over_prompt_tokens":{"100000":{"fresh_input":0,...}}`. That share is part of the totals beside it, so a reader that sums the five buckets needs no change. The limits come from the rate table and the local override in force when the row is written ([[Token Cost Readout]]); the field is absent when no call was longer and on rows written before the field existed. A `segment` carries raw facts only: no attribution is stored on it. A `cursor` row records how far a transcript file has been read and is appended in the same write as the rows it accounts for.

**Activity facts.** The `act` field on a `segment` or `cursor` row holds the raw facts the active-time figure is read from ([[Token Cost Readout]], "Active time"). A main transcript range that holds facts writes them once, on the range's first segment row, or on its cursor row when the range writes no segment; every other segment row of the range, and every sidecar segment, carries `"act":0`. The key's presence, with an object or `0`, marks the segment as covered. A reader builds the busy windows from the facts at read time, attributes them to rows through the same resolve as spend, and clips them to each row's span. Readers dedupe facts across rows by value or id, so a re-read never counts twice. The object's keys, all optional except `b`:

- `b`: the earliest fact timestamp of the range, in epoch milliseconds. Every other time is a whole-second offset from it.
- `e`: the entrypoint of the first line carrying one (`cli`, `sdk-cli`); `sdk-cli` marks a headless run, and a missing or unknown value reads as interactive.
- `o`: turn openers (a typed prompt or a dequeued notification), delta-encoded: the first element is the first opener's offset and each later element is the gap from the one before.
- `c`: work chunks, the span of assistant and tool-result entries between consecutive openers, as `[start, length]`.
- `w`: completed waits on the maintainer (a question or plan-approval tool call to its result), as `[start, length]`.
- `q` and `r`: a wait's start (`[tool_use_id, start]`) whose result lies outside the range, and a tool result (`[tool_use_id, end]`) whose call lies outside it; a reader joins them across rows by id.
- `d`: turn-length entries as `[end, duration]` in whole seconds.

A segment is covered when it carries `act`, or when an `activity` row of the same session and source (the sidecar's `agent_id`, else the main thread) covers its `first_ts` to `last_ts`. Coverage is decided by the data, never by a date. A row holding both covered and uncovered spend prints its active figure as a minimum; a row with no covered spend prints no active figure.

**Agent fields.** Every segment carries `agent_type`: `main` for the main transcript, the `agentType` string of the `agent-<id>.meta.json` beside a sub-agent sidecar, or `unknown` when that file is missing or lacks it. A sidecar's segment also carries `agent_id`, the `<id>` of its `agent-<id>.jsonl` file name. A segment written before these fields existed has no `agent_type`; nothing backfills older segments.

**Evolution and writers.** The stores are append-only and never reaped; attribution is recomputed on every read. A new field is additive and never bumps `schema_version`; a change that removes or repurposes a field bumps it and is confirmed first, because external readers depend on the shape. A reader skips rows whose `schema_version` it does not know rather than failing. Every writer appends under the one ledger lock keyed on the main checkout's telemetry directory, so parallel worktree sessions never lose a row.


## How capture works

`.claude/hooks/usage-capture.sh` runs on `Stop` and on `SessionStart` (`startup|resume`). It does a cheap gate, launches the flusher detached, and returns; it reads no transcript itself. A Stop flushes that session; a SessionStart runs a bounded sweep over every candidate transcript whose size has grown past its cursor, which also backfills transcripts from before the hooks existed.

The flusher reads the session's ledger rows once per run and extends them with a tail read from a recorded line boundary, leaving a half-written row for the next read, so its cost does not grow with other sessions' rows. It parses outside the ledger lock, then takes the lock for a short commit that re-checks the cursor before appending (compare-and-swap), so two flushers racing over one file count each message once. A close binding that lands after the flusher prepared is a conflict too: the flusher re-prepares, so no committed segment straddles a close. On a lock timeout it appends nothing and leaves the file due for the next run; there is no unlocked fallback. The trailing, possibly still-growing group of a live transcript is held back until it is quiet, and a finished session is flushed whole.

The merge hook and `usage.sh record` each add a capped synchronous flush of their own session (see Recording a run and Readouts). Nothing runs without `jq`.

## Keys and attribution

Each usage message gets a raw key when it is written, from that line's own branch:

- A branch that is not the repo's default branch becomes `branch:<normalized branch>` (a branch name outside the key grammar becomes a hashed form).
- The default branch, an empty branch, and a detached `HEAD` become `session:<session id>`.
- An agent-isolation worktree's lines become `session:<session id>` flagged `inherit`, and resolve to the same session's own non-inherit key at read time.

Three things bind a session to a named effort rather than leaving it on its session key. A `Write` to a file under the main checkout's absolute `.notebook/research/` path binds the session to `research:<slug>`. `usage.sh declare` binds a session to `research:<slug>` or `init:<slug>` by hand. A maintenance-command invocation writes a `start` binding when the flusher sees the skill invoked or its slash command typed in the transcript, and `usage.sh record` writes the matching `close` binding; the spend between them binds to the close's `command:` ref.

**Pairing is latest-start-wins.** `usage_intervals` in `.gaia/scripts/usage-resolve-lib.sh` is the only implementation, per session and workflow:

1. A close carrying `start_ts` claims the start whose `ts` equals it. These pairs settle first and leave the candidate set, so a recovery never claims or supersedes a live run's start.
2. Each remaining close, in time order, claims the latest unclaimed start at or before it. A newer start supersedes an older unclaimed one, which is then never claimed. A close whose latest start is already claimed pairs with nothing and opens no interval.
3. The interval runs from the start's `ts` to the close's `ts`, keyed by the close's ref. It is half-open: a segment that begins at the close instant falls after it.

Resolution happens at read time: the latest research or declare binding at or before a segment's first timestamp wins (a declare wins a same-instant tie), a segment earlier than a session's first binding takes that first binding, and a branch key yields only to a `command:` interval. The precedence is implemented in `.gaia/scripts/usage-resolve-lib.sh`.

**`unattributed` means spend no binding reached**: a segment still resolving to its `session:` key.

## Initiatives

An initiative is a tree of refs (the ref grammar is `gaia_usage_valid_reference` in `.gaia/scripts/usage-lib.sh`) joined by lineage edges. Edges come from two places:

- **Derived** at read time from naming conventions alone (a debt branch to its issue, a branch named for an issue).
- **Explicit**, recorded by `usage.sh link`, by the PR-create hook (a `pr:` to its branch), and by `usage.sh record --pr` or `--issue` (a `pr:` or `issue:` to a command run).

`usage.sh unlink` writes a tombstone that suppresses a pair, derived or explicit, from then on. `link` refuses a link that would close a cycle.

Two figures come out of the graph and are kept apart. The **per-PR figure** is the spend on one pull request's branch between the previous merge and this one. The **initiative figure** is the spend of every node under a root, counting each segment once. Initiative figures overlap across roots (a PR sits under its issue and under its research), so they are never summed.

## Research location

`.notebook/research/<topic>/` (a directory per effort) or a loose `.md` file there is where GAIA looks for research (see [[Notebook]]). A `Write` to either, made to the main checkout's absolute path, binds the session's default-branch spend to `research:<topic>`. Research kept anywhere else is bound by running `usage.sh declare`. Only that absolute path binds; a path through a worktree's `.notebook` symlink does not.

## Commands

`bash .gaia/scripts/usage.sh` is the adopter-facing command. With no arguments it prints its usage, which is the list of subcommands and flags; this page does not repeat it. Writes refuse invalid refs and cycles without writing anything. Readouts always exit 0 and degrade to a marked figure instead of failing.

The close binding row's `effort` field is optional. It holds the effort level the statusline last saw for the session the row names, read when `record` ran, with no freshness limit. The key is absent when that session has no valid reading: no statusline render carried a level, or GAIA's statusline is not installed. `schema_version` stays 1.
## Recording a run

`bash .gaia/scripts/usage.sh record <ref> --workflow <w> [--pr <N>] [--issue <N>] [--start <iso>] [--json] [--quiet]` ends a maintenance-command run and prints its Cost line. `<ref>` is `command:<workflow>`, which is written under a unique run ref `command:<workflow>-<UTC stamp>-<4 hex>`. `--pr` and `--issue` write an edge from that number to the run ref. The workflow set is `GAIA_USAGE_START_SET` in `.gaia/scripts/usage-lib.sh`, which the flusher's start detection reads too.

`record` flushes the current session (`CLAUDE_CODE_SESSION_ID`) whole under `GAIA_USAGE_BOX_FLUSH_CAP_SECONDS`, the same wait and cap the box readout uses (a workflow close flushes every sidecar the run dispatched, which outlasts the merge hook's shorter cap), then appends the close binding under the ledger lock, deciding the pairing with the lock held so two closes never claim one start. The first stdout line is `Cost: <tokens> tokens, $<dollars>, <elapsed> (<active> active)`, the parenthesis omitted when no spend is covered by activity facts and `<active>+` when some of it is not, followed by `Note:` lines when the cap cut the flush, when a model is unpriced, when a recovery record counts one session only, or when the active figure is a minimum (the wording is in [[Token Cost Readout]]). The run's active figure is the union of every member session's windows clipped to the run's span, floored once. `active_seconds` is an integer, or `null` when no spend is covered; `active_lower_bound` is `true` when the figure is a minimum; `--json` prints `{"tokens","dollars","elapsed_seconds","active_seconds","active_lower_bound"}` instead and `--quiet` prints nothing on success. A box readout of a root is `usage.sh initiative <ref> --box`. Rendering is bounded by `GAIA_USAGE_RENDER_CAP_SECONDS`; past it a `! readout timed out` marker replaces the line, after the close is already written.

| Exit | Meaning |
| --- | --- |
| 0 | Recorded. |
| 1 | Not recorded. Either refused with nothing written (no session id, no unclaimed start, already recorded, the ledger lock timed out, or a setup failure), or an append failed and may have left some of the run's rows in `usage.jsonl` or `links.jsonl`, the last possibly cut short: check both before rerunning. One stderr line names the reason and any recovery command; no Cost line prints. |
| 2 | Usage error: bad ref, unknown flag, missing or disallowed `--workflow`, `--pr` or `--issue` on a non-command ref, `jq` absent, unreadable ledger. |

`record`, `represented`, `handoff` and `join` skip the other subcommands' `jq`-absent preamble, which prints the inactive line and exits 0, and exit 2 instead.

**A run continued in another session.** A start binding belongs to the session that wrote it, and `/clear` or a fresh launch mints a new session id. So a session handing a run off runs `bash .gaia/scripts/usage.sh handoff`, which flushes it and prints the join line for its newest open run, and the continuation prompt carries that line as its first step: `bash .gaia/scripts/usage.sh join --workflow <w> --session <sid> --start <iso>`. `join` writes the continuing session a start binding that names the run's origin, the session and start time of the run's first start, so a chain of handoffs binds every session to one run. The binding sits at the origin's start when the session holds no spend from before it, and at the join time otherwise. `handoff` prints a second line naming how the run closes (its `usage.sh record` command), and prints nothing when no recorded run is open. The context checkpoint runs it before printing its continuation prompt.

When `record` pairs a close with a start bound to an origin, or with an origin other sessions joined, it also closes each of those sessions under the same ref, so every readout attributes their spend to the run. The Cost line sums them and measures elapsed time from the origin's start. A session whose start an earlier `record` already claimed is left out, so nothing counts twice.

Every close row `record` writes, the recording session's and each bound session's, gets `"effort":"<level>"` from the per-session effort reading the statusline writes beside the context reading (`.gaia/local/cache/shared/context/<session id>.effort.json`). Each row takes its own session's reading, never the recording session's. A session the statusline never saw a level for records no `effort` key, and a failure reading it leaves the rows as they were: the exit status and the Cost line never change because of it. `CLAUDE_CODE_EFFORT_LEVEL` overrides every effort level and the row does not show it; see [[Workflow Doctrine]]. A joined session that invokes the workflow again before any close claims its join keeps the join's origin, so the re-invocation does not drop the origin session from the run. Once a close has claimed the join, a later start in that session begins a new run of its own.

**Recovery.** A session with no start of its own, joined or not, refuses a bare `record`. The refusal names both ways on: run the join line the continuation prompt carries, then record again, or rerun with `--start <iso>`, `<iso>` being the UTC time the run began. `--start` writes a start binding at `<iso>` and a close carrying `start_ts`, under one lock. Unless that start is an origin other sessions joined, the figure covers only the current session, and a `Note:` line under the Cost line says only this session is counted. A second call with the same `--start` reports already recorded.

**Cost of asking.** `record` waits at most the flush cap, the ledger lock timeout and the render cap. A cold readout on a 14.5 MB ledger takes about 3.0 s, and the ledger grows about 0.38 MB a day.

`bash .gaia/scripts/usage.sh represented <ref> --workflow <w>` asks whether a run is recorded. It exits 0 when `usage.jsonl` holds a close with that ref and workflow (a `command:<workflow>` ref matches any of that workflow's run refs), 1 when it does not, and 2 on a usage error, `jq` absent, or a missing or unreadable ledger. It prints nothing, reads only close rows, and builds no keys, branch map, or memo.

## Readouts and markers

- **Per-PR block.** A `gh pr merge` run as a Bash tool call prints the cost of the merged branch's spend in its merge window, in the shape every cost readout uses ([[Token Cost Readout]], "The Cost line and the cost box"): one figure, so the plain `Cost:` line. Its time runs from the first to the last spend, with the active figure beside it. A minimum is announced by the `lower bound: some spend predates active-time tracking` marker below, never by a `Note:` line. Of the markers below, `rate override ignored` prints above the line and the others under it. The hook reads the pull request once with `gh pr view` to confirm the merge, and records the merge boundary only when GitHub says `MERGED`. `usage.sh pr <N> --json` prints the figures behind the block unrounded, with the markers on stderr: tokens by bucket, sessions, span, the time of the first spend, `lower_bound`, `active_seconds` and `active_lower_bound`, the merge window, the coverage start, and the to-date spend of each root the branch sits under. The figure includes the audit sessions' recorded spend. The verdict record's `cost_usd` is the model cost of only the one audit run that wrote the record.
- **Initiative readout.** `usage.sh initiative <ref>` prints the spend of each node under each root of a ref. With `--line` it treats `<ref>` itself as the root and prints one plain full-cycle line, `Cost: <tokens> tokens, $<dollars>, <elapsed> (<active> active)`, with `Note:` lines under it when a model is unpriced or the active figure is a minimum; `--json` (with `--line` or `--box`) prints the figures as JSON, and every object carrying `elapsed_seconds` carries `active_seconds` and `active_lower_bound` beside it. The Total's active figure is the union over the root, never the sum of its rows. With `--box` it prints the cost box of the root: a row per workflow run closed under it, `Execute` for its branch and pull-request spend, and `Total` ([[Token Cost Readout]], "The Cost line and the cost box").
- **Reconcile.** `usage.sh reconcile` prints attributed against unattributed spend.
- **Coverage start.** The initiative and reconcile readouts, and a per-PR readout whose branch is unresolved, print the earliest recorded timestamp; `usage.sh pr --json` carries it as `coverage`. Spend before it was never captured.
- **Dollars** are repriced at read time from the raw buckets through the shared pricing lib (see [[Token Cost Readout]]), so a later rate-table change moves the figure. A prompt-size limit added later does not split the rows already written.

Some usage is priced too low with no marker: a long-prompt call recorded without its `over_prompt_tokens` share prices at the short-prompt rate, and a segment with no timestamp, or usage under a model id that does not start with `claude-`, adds no cost. Each of these markers appears when it applies:

| Marker | Meaning |
| --- | --- |
| `usage tracking inactive: jq not found` | `jq` is absent; nothing is read or written |
| `capture hooks not registered` | `usage-capture.sh` is not registered under both Stop and SessionStart |
| `unflushed: <n> file(s), <bytes> bytes not yet recorded` | Some transcript has bytes the ledger has not folded in yet. A per-PR readout names only transcripts of the sessions in its figure; the others name every session's |
| `Some usage was still being saved, so these figures may be low. ...` | The merge hook's capped flush did not finish before the figure was read; the sentence names the command that reads the final numbers |
| `merge not confirmed; boundary not recorded (record it: ...)` | No confirmed merge, or the merge row's write timed out; the marker carries the rerun command |
| `lower bound: branch spend may predate coverage start` | The branch's earliest spend is within a day of coverage start |
| `lower bound: unpriced model(s) <names>` | The rate table had no window that covers a model's usage (its date or its prompt size), or a `prompt_tokens_through` that is not a number |
| `rate override ignored (unparseable): <path>` | The local price override exists but is not a JSON object with a `models` object; the distributed table prices alone |
| `lower bound: some spend predates active-time tracking` | The per-PR block's active figure is a minimum: some of its spend carries no activity facts. The line, box and record readouts print the matching `Note:` instead. |
| `readout timed out after <n>s; rerun: ...` | The merge-time render hit its cap |

The merge hook bounds itself. `GAIA_USAGE_MERGE_CAP_SECONDS` caps the flush and the `gh` read, and `GAIA_USAGE_RENDER_CAP_SECONDS` caps the render; the defaults and their measurements are in the header of `.gaia/scripts/usage-merge.sh`. When `usage-merge.sh` exits non-zero the hook prints `[PR cost] unavailable: ...` with the rerun command rather than going quiet. `GAIA_USAGE_HOOKS_DISABLE=1` turns the merge hook's usage work off, which the suites that run the real hooks use.

**Honest limits.** A merge that does not go through a Bash tool call (the CLI through `execFile`, an auto-merge that lands later, the web UI) prints no block. Its spend is still captured; `usage.sh link --merge` records the boundary afterward, and the marker above names the exact command. The per-PR window opens at the previous recorded merge of the same branch, so a missing boundary widens the next window rather than losing spend.

## Design choices

The `unflushed` marker of the per-PR readout names only sessions already in its figure, which leaves two accepted limits:

- A session recorded so far only on another branch, now spending on this one, is not named until its next flush, so the figure can be low with no warning until then.
- A session with no ledger row yet cannot be tied to a pull request, so `usage.sh pr` does not name its transcript.

## Privacy

No usage data leaves the machine except what the audit publishes to the pull request: the `## Cost` table in its body, with the cost and time of the build and of each audit run, and the audit's own cost and time in its comment and its `GAIA-Audit progress` status. Pricing opens no network connection; the ledger's only network reach is the one `gh pr view` read at merge.

## Pairs with

- [[Token Cost Readout]]: the rate table, the local override, and the Cost line the readouts and `record` print.
- [[Local Working State]]: where the stores sit under `.gaia/local/`.
