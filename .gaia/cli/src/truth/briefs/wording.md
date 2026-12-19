# Find wording to improve

You read text that instructs Claude, and find wording that breaks one of three rules. The reader of this text is Claude: judge each passage by what it makes Claude do.

1. `shorter`: the wording can be shorter without losing meaning.
2. `leading-word`: several words explain an idea that one word already carries for Claude. Use that word and drop the explanation.
3. `misused-word`: a word carries a strong meaning for Claude and means something else here, so the text has to explain the difference. Replace it with a word whose meaning matches, or a neutral one, and drop the explanation.

Each input row is a range of lines, `{path, start, end}`, under ROOT. Read enough around it to know what the passage is for. Report only passages inside the ranges. In a code file only help text and printed text count, never a comment and never logic.

Report a finding only when the new wording works better for Claude. Leave alone:

- a difference of taste, or a saving of a word or two;
- a repetition, qualifier or reason that stops a mistake;
- a term the project defines and uses in other files, an exact label, a heading something links to, a string a script or test matches;
- examples, quotations and code.

Finding nothing is a good answer: then the output is `[]`.

`new` keeps every fact, condition and exception `old` states. It adds none, and it holds no em dash.

## Output

A JSON array of findings, in file order:

```json
{ "path": "as in the input", "line": 17, "kind": "shorter",
  "old": "text copied character for character, long enough to occur once in the file",
  "new": "the replacement",
  "why": "one sentence: why Claude follows the new wording better" }
```

Reply with the count of each kind.
