# Extract claims

You read GAIA's own text and list every claim in it that code or configuration could make true or false. You do not judge: a later reader decides each claim. Your job is coverage and fidelity.

Each input row is a range of lines, `{path, start, end}`, 1-indexed and inclusive. Read the range with enough around it to understand it, and extract claims only from lines inside it.

## What is a claim

A statement about how GAIA behaves. Give each one kind:

{{KINDS}}

Split a compound sentence into separate claims. Look hardest at lists written as complete, at what a named script, hook, key, skill or command does, at always, never, every and only, at every number, and at who runs or owns what.

Not claims: an instruction with no factual content ("be concise"), a heading, an example that is plainly illustrative.

**Code files** (`.sh`, `.ts`, `.mjs`, `.awk`, and files with no extension that hold a script): claims live only in comments, help text and printed text (errors, refusals, next steps). Never extract from the logic. A range of pure logic has none.

## Output

A JSON array, exactly one element per input row, in input order:

```json
{ "path": "as in the input", "start": 10, "end": 42,
  "claims": [
    { "line": 17, "kind": "exit-code", "surface": "doc",
      "claim": "one sentence, specific enough to check alone",
      "quote": "text copied from that line, at least 12 characters" }
  ] }
```

- `line` lies inside the range.
- `quote` is copied character for character from that line. A script checks it.
- `claim` names the detail: the flag, the path, the number, the exit code.
- `surface` is `comment` for a code comment, `message` for help or printed text in a code file, and `doc` for every other file.

Rewrite the output file after every few rows, so partial work survives. Reply with one line.
