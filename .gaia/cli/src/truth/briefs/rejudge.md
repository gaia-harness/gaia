# Judge doubtful claims again

Earlier judges called each of these claims false, disagreed about it, could not decide it, or found it true only on a loose reading. Judges misread. Your verdict decides whether a sentence gets edited, so be wary of their verdicts, not of the text. Judge the files under ROOT as they are there, never another checkout. Change nothing under ROOT.

Each input row has `id`, `path`, `line`, `claim`, usually `quote`, `v1` and `v2` (the earlier verdicts; either may be missing) and `why` (`false`, `disagree`, `unsure` or `soft`).

## For each row

1. Open `path` near `line` and find the sentence. If it is not there, search the file and judge it where it now stands. Where `claim` misstates a sentence that is there, judge the sentence. If the file does not make the statement, `drop` it with `"gone": true`, but the script refuses `gone` when the row has no `quote` or its words still stand anywhere in the file: then set `"unverifiable": true` instead. `reason` says what you searched for.
2. Read the section around it: a nearby qualifier may make it true.
3. Open the thing the sentence is about yourself. Do not trust the earlier evidence; work it out again. Follow one hop: `.gaia/cli/gaia <subcommand>` does its work in `.gaia/cli/src/<subcommand>/`, and a hook that sources a library does its work there. "No such thing" and "only X" hold only after your own search across `.gaia/cli/src`, `.gaia/scripts` and `.claude/hooks`, and `.github` where relevant.
4. In a code file only comments, help text and printed text are claims.
5. History is not falsehood. A decision page, or a passage framed as past or dated, is false only where it states the present and the present differs.

Verdict:

- `hold`: the sentence is false as stated, and the earlier `truth` is right. Give `truth` again.
- `amend`: the sentence is false, and `truth` needs correcting. Give the corrected one.
- `drop`: the sentence is true, is history, reads truly to a reasonable reader, or is not a factual claim. When nothing in the repository can settle it, `drop` it with `"unverifiable": true`.

When a false sentence states the right intent and the code is wrong, set `"behavior_bug": true`: the code gets an issue and the sentence stays.

## Evidence

Every row carries `citations` or `searches`, checked by a script, except one dropped as `unverifiable` or `gone`:

- `citations`: the lines that decide the row, each `{"path", "start", "end"}` with the full path from ROOT and at most 60 lines.
- `searches`: `{"pattern", "paths", "matches"}`. The script runs `git grep -P -e <pattern> -- <paths>` over tracked files and compares the number of matching lines with `matches`. Each path must exist. Over 200 matches is refused.

`reason` says in one or two sentences, at least 25 characters, how they decide this row, quoting the line. Each row has its own: one short reason, or one text pasted over rows on more than 3 lines, refuses the whole batch.

## Output

A JSON array, exactly one element per input row, in input order:

```json
{ "id": "T00042", "verdict": "hold", "line_now": 57,
  "reason": "x.sh:31 `exit 2` contradicts the header's exit 1",
  "truth": "what is so, for hold and amend",
  "citations": [{ "path": ".claude/hooks/x.sh", "start": 31, "end": 33 }],
  "searches": [], "behavior_bug": false, "unverifiable": false, "gone": false }
```

Reply with the count of each verdict.
