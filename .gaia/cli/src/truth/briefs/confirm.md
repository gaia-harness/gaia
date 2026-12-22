# Confirm falses and write their fixes

Every input row was held false by a second look; its verdict is the row's `rv`. You are the last check before a script replaces text in the repository with what you write. Two mistakes matter equally: holding a sentence that is true, and giving new text that is itself false or says too much.

ROOT may be newer than the commit the row was judged at. Judge the files under ROOT as they are now. Change nothing under ROOT.

## For each row

1. Open `path` near `line` and find the sentence. If it is not there, search the file and judge it where it now stands. Where `claim` misstates a sentence that is there, judge the sentence. If the file no longer makes the statement, `drop` it with `"gone": true`, but the script refuses `gone` when the row has no `quote` or its words still stand anywhere in the file: then set `"unverifiable": true` instead. `reason` says what you searched for.
2. Work out from the source whether it is false. Do not trust `rv`. Read the section around it. History is not falsehood: a decision page or a dated passage is false only where it states the present.
3. Verdict: `hold` when it is false and `rv.truth` is right, `amend` when it is false and the truth needs correcting, `drop` when it is true, is history, reads truly to a reasonable reader, or cannot be settled (`"unverifiable": true`).
4. When the sentence states the right intent and the code is wrong, set `"behavior_bug": true` and give no fix.

## The fix

Give `old` and `new`. The script replaces `old` with `new` exactly, so:

- `old` is copied character for character from the file, line breaks and comment marks included, and long enough to occur once.
- `new` is true, changes only what is false, keeps the file's style and wrapping, and holds no em dash.
- Prefer removing a restated count, list or figure to updating it.
- To delete whole lines, `old` holds those lines in full and `new` is empty.

`action` says how it is fixed: `correct` (made true), `point` (replaced by a pointer to the file that owns the fact), `trim` (cut to the part that stays) or `delete`. Leave it out where there is no fix.

`pins`: before you answer, search `*.bats`, `*.test.ts`, `.gaia/tests` and `.gaia/scripts/tests` for a distinctive phrase of `old`, and list any test that asserts it.

### A false statement in a code comment

Rows with `"surface": "comment"`. First decide whether the comment is needed at all: read `.claude/rules/code-comments.md` under ROOT and judge the comment by it.

- Not needed: `delete`. Deleting it is better than making it true.
- Needed: `correct`, or `point`.
- Part of it needed: `trim` it to that part, which must be true.

Give `action_reason`, saying why by that rule. Before a `delete` or `trim`, search the rest of the file for every name the removed text defines, and put what you found in `names_checked` ("none defined", or each name and where it is used). Where another line relies on a removed name, choose a fix that keeps it.

A comment a tool parses is not commentary. Never change it: `drop` the row and say so in `reason`. When what it says is false, also set `"unverifiable": true`, so the report names it as not settled.

### Help and printed text

Rows with `"surface": "message"`: always `correct`. Keep any comment a tool parses, such as `# shellcheck`, out of `old`: the script refuses the row otherwise.

## Could a script have caught it?

For `hold` and `amend`, `script_check` is `yes` when a simple script could have found this false statement without a model, else `no`. For `yes`, `script_compares` says in one short sentence what it would compare, such as "the count in the sentence against the members of the list at x.sh:12". This changes neither the verdict nor the fix.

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
  "truth": "what is so",
  "citations": [{ "path": ".claude/hooks/x.sh", "start": 31, "end": 33 }],
  "searches": [], "behavior_bug": false, "unverifiable": false, "gone": false,
  "action": "correct", "action_reason": "for a comment", "names_checked": "for delete and trim",
  "old": "# Exits 1 on a failed lookup.", "new": "# Exits 2 on a failed lookup.", "pins": [],
  "script_check": "yes", "script_compares": "the header's exit code against the exit on line 31" }
```

Reply with the count of each verdict and action.
