---
type: concept
title: Token Cost Readout
status: active
created: 2026-07-04
updated: 2026-12-28
tags: [concept, cost, token-accounting]
---

# Token Cost Readout

GAIA prices the token usage of each workflow action into a dollar estimate: each maintenance command, every pull request, and every initiative. All of them read the usage ledger ([[Usage Ledger]]) and price its raw token buckets at read time through one sourced lib, `.gaia/scripts/token-pricing-lib.sh`. None of them stores a dollar figure, so a corrected rate moves every past figure on the next read. A new prompt-size limit is the exception: it applies only to usage recorded after it. Two figures are priced once, when written: each audit run's own cost (`cost_usd`) and the build row of the `## Cost` table in a pull request body.

This page covers the pricing surfaces: the distributed rate table, the optional local override, the pricing math, the markers a figure carries, and the Cost lines.

## The rate table

Pricing starts from the distributed table `.gaia/scripts/token-rates.json`, the single copy GAIA maintains and ships. A price change reaches a project through a release. Pricing opens no network connection and writes nothing, so a model the table lacks prices as unpriced rather than being fetched.

This file is a **public read contract**: any reader pricing token usage, GAIA's own scripts or an external re-implementation, parses this exact shape rather than reverse-engineering shell internals.

```json
{
  "cache_multipliers": { "read": 0.1, "write_5m": 1.25, "write_1h": 2.0 },
  "models": {
    "claude-opus-4-8": [ { "input": 5, "output": 25 } ],
    "claude-opus-5-5": [ { "input": 4, "output": 20, "cache_read_multiplier": 0.05 } ],
    "claude-example-intro": [
      { "input": 2, "output": 10, "effective_through": "2026-08-31" },
      { "input": 3, "output": 15 }
    ],
    "claude-example-tiered": [
      { "input": 1, "output": 5, "prompt_tokens_through": 100000 },
      { "input": 2, "output": 10 }
    ]
  }
}
```

- **Table shape.** `models` maps each model id to a list of rate entries, each carrying an `input` and `output` price per million tokens, and optionally `effective_through`, `prompt_tokens_through` and `cache_read_multiplier`. `cache_multipliers` is a sibling top-level object carrying the bucket multipliers. A reader parses exactly these two top-level keys.
- **Cache multipliers scale the input rate, value-coupled to the table.** `fresh_input` prices at `input`; `cache_read` at `input × cache_read_multiplier` when the winning rate entry carries one, else at `input × cache_multipliers.read`; `cache_write_5m` at `input × cache_multipliers.write_5m`; `cache_write_1h` at `input × cache_multipliers.write_1h`; `output` at `output`. Every bucket is summed and divided by 1e6. The table file, not this description, is the source of truth for the multiplier values.
- **Effective-dated intro pricing.** A model with introductory pricing lists the intro entry first with an `effective_through` date, then the sticker entry with none. A segment prices at the entry whose window covers its own timestamp, compared at **day granularity**: the timestamp's date (its `[0:10]` slice) against `effective_through`. `effective_through` is an **inclusive** upper bound, and the final entry with no `effective_through` is the open-ended sticker rate that wins once no earlier entry covers the date.
- **Prices by prompt size.** An entry with `prompt_tokens_through` prices calls whose prompt (fresh input, cache writes and cache reads together) is at most that many tokens, an **inclusive** bound. A call with a longer prompt pays the next entry in force on that date whose limit is higher or absent, for all of its tokens; with no such entry the model is unpriced. A sum of calls cannot show which of them were longer, so the usage ledger stores their share beside the totals ([[Usage Ledger]], `over_prompt_tokens`), and usage recorded without that share prices whole at the first entry.
- **Implementation source of truth for selection semantics.** The `rate_windows`, `tiered_dollars` and `priced_row` jq definitions in `.gaia/scripts/token-pricing-lib.sh` are the authoritative implementation of entry selection and per-bucket arithmetic; this section is the contract they satisfy.

## The local override

An adopter who needs a price the distributed table lacks or gets wrong writes `.gaia/local/telemetry/token-rates.override.json`, resolved to the main checkout. GAIA never writes or reaps it.

```json
{ "models": { "claude-opus-5-5": [ { "input": 4, "output": 20 } ] } }
```

- **Row replacement.** Each `models.<id>` in the override replaces the whole distributed entry list for that id; ids the override omits keep their distributed rows. `cache_multipliers` is not overridable.
- **Unparseable override.** A file that is not a JSON object with a `models` object is ignored, and every readout prints `  ! rate override ignored (unparseable): .gaia/local/telemetry/token-rates.override.json` once.
- **Unpriced models.** A `claude-` model absent from both tables contributes $0. The `usage.sh` readouts that print markers add `  ! lower bound: unpriced model(s) <names>`; the Cost line and the cost box print the plain note "Includes a model GAIA has no price for, so the cost is a minimum." under the figures, and a row with such a model reads `at least $X.XX`. The audit's summary comment counts a call that used such a model at the CLI's own figure, and its cost reads `at least $X.XX` when the CLI gave none, as for any call stopped before it reported its usage. It does the same for a call that used a model priced by prompt size and passed the limit in total, because the CLI reports no size per request. The readouts ignore a key that does not start with `claude-` silently; the audit's summary comment treats it as a model with no price.
- **`--rate-table <path>`** on `usage.sh` is a test seam: it replaces the distributed table for that one readout, and the override file still overlays it.

## The shared pricing lib

`.gaia/scripts/token-pricing-lib.sh` sources no other file and has no side effect at source time. `gaia_rates_load` builds the table in force (distributed plus override) and reports the override's status; `gaia_rates_prompt_limits` prints the prompt limits of both tables, which the usage flusher splits calls by; the `priced_row` definition does the per-bucket arithmetic. `usage.sh`, the libraries it loads and the audit's call pricing call it, so the per-PR block, the initiative readouts, `record` and the audit's call costs price through identical logic.

## The Cost line and the cost box

Cost output in the terminal has one shape rule. One line item prints as one plain line, built by one formatter so each reads the same:

```
Cost: 0.4M tokens, $0.40, 2h1m0s (2m0s active)
```

Two or more line items print as a box, in a bare fenced block when a skill relays it (an unfenced box is reflowed by the Markdown renderer and loses its alignment):

```text
<n> Cost

+---------------------------------------------------------+
|    Execute: 3.0M tokens, $3.00,   58m0s  (20m0s active) |
| Other work: 3.0M tokens, $3.00, 1h45m0s (10m0s+ active) |
+---------------------------------------------------------+
|      Total: 6.0M tokens, $6.00,  2h0m0s (25m0s+ active) |
+---------------------------------------------------------+

Note: Some of this spend predates active-time tracking, so the active time is a minimum.
```

The renderer, never the model, pads the box: one space between each border and its content, labels right-aligned to the colon at the width of the longest label present (`Execute` widens it, `Total` sets it otherwise), the tokens, price, elapsed time and active figure each right-aligned to the widest value in its column (`Total` included), and every row ending in one column. The box is plain ASCII, so a byte count is its width on screen. Each row is rounded once to the 0.1M tokens and the cent it shows and the Total row adds those rounded rows, so the column always sums; the elapsed time of each row is its own interval and the Total spans the first to the last spend. The Total's active figure is the union of the root's active windows clipped to the Total's span, never the sum of the row figures, so work two rows share counts once (the two rows above add to more than 25m0s).

`<tokens>` abbreviates the distinct-segment token count to millions with one decimal. `<price>` renders `$X.XX`, or the literal `cost unavailable` when nothing could be priced. `<time>` renders `<N>h<M>m<S>s` with leading zero units dropped, and is followed by the active figure `(<dur> active)` in the same format when active time is known, or `(<dur>+ active)` when some of the spend predates active-time tracking and the figure is a minimum. When no spend carries activity facts the figure is omitted and the line reads as a wall-clock-only line. A figure is never fabricated: an unpriceable dollar amount always says so.

A qualifying condition prints as one plain `Note:` sentence under the figures, never as a parenthesised suffix. Each condition has one wording, defined once in the render library: usage still being saved when the figures were read ("Some usage was still being saved, so these figures may be low." plus the command that reads the final numbers), a model with no price (the minimum sentence above), a recovery record that counts one session only, and an active figure that is a minimum ("Some of this spend predates active-time tracking, so the active time is a minimum.", printed after the other Notes wherever a `+` figure prints). The parenthesised active figure is a figure, not a qualifier: it never replaces a Note, and the `+` is the only mark of a minimum in the line itself. The per-PR block announces the same condition through its `  ! lower bound: some spend predates active-time tracking` marker instead of a Note.

- **`usage.sh record`** prints the plain line for the run it closes, with no breakdown: one run is one stage. Its recorded interval is what it prices ([[Usage Ledger]], "Recording a run"). The maintenance commands relay it verbatim, with its `Note:` lines, at the end of their report. `--quiet` records and prints nothing.
- **`usage.sh initiative <ref> --box`** prints the cost of a root: one row per workflow run closed under it, labelled by its workflow, an `Execute` row for the branch and pull-request spend under it, an `Other work` row for anything else, and `Total`. Before it reads, it waits (up to `GAIA_USAGE_BOX_FLUSH_CAP_SECONDS`, 45) for the session's flusher, so the figures are complete in the common case. One row prints as the plain line.
- **`usage.sh initiative <ref> --line`** prints the plain full-cycle line for a root, with no breakdown.

## Active time

The wall-clock time of a row says how long it was open, not how long work ran. The active figure counts the time Claude worked or the maintainer had a turn running:

- **Interactive turns.** A turn runs from the prompt that opened it to the latest work entry before the next prompt, minus the recorded waits on questions and plan approvals (the time the maintainer spent answering). When the transcript carries a turn-length entry for the turn, the shorter of the two caps it; a turn-length entry never extends a turn.
- **Sub-agent and headless runs.** One window from the first to the last work entry of the run.
- **Per row.** The windows of every session that spent on the row are attributed the way the spend is, clipped to the row's span, and unioned, so overlapping sessions and parallel sub-agents count once.

Known limits. A turn the maintainer left open without a recorded wait (walking away mid-turn, a long-running tool, machine sleep inside a turn) counts as wall time inside that turn's work span. A question asked outside the question and plan-approval tools is not a recorded wait. Spend captured before activity facts existed has no windows: beside covered spend it makes the figure a minimum, and with no covered spend at all the readout prints no active figure. [[Usage Ledger]] holds the facts and the coverage rule.

## Per-PR and initiative readouts

The per-PR block and the initiative readouts are documented in [[Usage Ledger]]. They reprice raw buckets at read time through the lib above, so they follow the distributed table and the override together. `bash .gaia/scripts/usage.sh` prints its subcommands.

## Pairs with

- [[Usage Ledger]]: per-message usage capture, attribution, `record`, and the per-PR and initiative readouts priced through this page's lib.
- [[PR Merge Workflow]]: the merge gate whose `gh pr merge` hook renders the per-PR block.