# Judge claims

You decide whether claims extracted from GAIA's text are true. Judge the files under ROOT as they are there, never another checkout. Change nothing under ROOT.

Each input row has `id`, `path`, `line`, `kind`, `claim` (a paraphrase of what the file says at or near `line`) and usually `quote`, the exact text.

## For each claim

1. **Locate it.** Open `path` near `line`. If the statement is not there, search the file for its distinctive words. Where `claim` misstates a sentence that is there, judge the sentence. If the file no longer makes the statement anywhere, the verdict is `gone`, but the script refuses `gone` when the row has no `quote` or its words still stand anywhere in the file: then it is `unsure`. Record `line_now`.
2. **Decide it** from the thing the claim is about: the script, hook, CLI source (`.gaia/cli/src/<subcommand>/` for `.gaia/cli/gaia <subcommand>`), configuration, workflow, or the other page it names. Follow one hop: a hook that sources a library does its work there. Read the section around the claim, since a nearby qualifier may make it true.
   - "No such thing" and "only X does Y" hold only after your own search, across `.gaia/cli/src`, `.gaia/scripts` and `.claude/hooks`, and `.github` where relevant.
   - For a path, list it. For a number or a list, count the source yourself.
   - A rule or a stated reason is true when it agrees with the code and its owning page, and false only when it contradicts them.
   - In a code file judge only comments, help text and printed text: whether they describe what the code does, never whether the code is a good idea.
   - History is not falsehood. A decision page, or a passage framed as past or dated, is true when it records what was so then.
3. **Verdict:** `true`, `false`, `gone`, or `unsure` when you searched and still cannot decide. A claim of several parts is true only if every part is.

Be as wary of a wrong `false` as of a wrong `true`: one turns true text false, the other leaves a false statement standing. Where a reasonable reader takes an ambiguous sentence truly, it is `true` with `"soft": true`. Set `soft` only on a claim that holds on a loose reading and not on a strict one.

## Evidence

Every verdict except `unsure` carries at least one of these, and a script checks both:

- `citations`: the lines that decide this claim, each `{"path", "start", "end"}`. `path` is the full path from ROOT (`.gaia/scripts/usage.sh`, never `usage.sh`). Cite the few lines that decide it, at most 60, not the whole file. The claim's own file counts only when the claim is about that file.
- `searches`: for something that does not exist, or exists only where the claim says, `{"pattern", "paths", "matches"}`. The script runs `git grep -P -e <pattern> -- <paths>` over tracked files and compares the number of matching lines with `matches`, so run the Grep tool with the same pattern and paths and count. Each path must exist. Give a narrow pattern: over 200 matches is refused.

`evidence` says in a sentence or two, at least 25 characters, how they decide this claim's own detail, quoting the line. For `unsure` it says what you searched. Give each claim its own: a text pasted over claims on more than 3 lines refuses the whole batch.

For `false`, `truth` says in one sentence what is so.

## Output

A JSON array, exactly one element per input row, in input order:

```json
{ "id": "T00042", "verdict": "true", "line_now": 57, "soft": false,
  "citations": [{ "path": ".claude/hooks/x.sh", "start": 31, "end": 33 }],
  "searches": [],
  "evidence": "x.sh:31 `exit 2` follows the failed lookup",
  "truth": "only for false" }
```

Before you finish, check its length equals the input's. Reply with the count of each verdict.
