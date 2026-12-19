# Explain rewordings to someone who has never read the file

Each input row is a rewording of text that instructs Claude. A person will decide whether they like the new wording better. They have never opened the file. Give them what they need to judge the wording, in plain sentences and with no recommendation: do not say or hint which wording is better overall.

Each row has `id`, `path`, `line`, `kind`, `old`, `new` and `why`. Read the file under ROOT. Change nothing there.

For each row write:

- `file_is`: what the file is, who reads it and when. One or two sentences.
- `passage_for`: what this passage is there to make Claude do. One sentence.
- `kind_means`: which of the three kinds it is, in plain words: the text can be shorter, one word can stand in for an explanation, or a word means something else to Claude than it means here.
- `why_for_claude`: what the new wording is meant to do better for Claude. State it as the aim, not as a verdict.
- `before` and `after`: the few lines of the file just before and just after the passage, copied, enough to follow it.

## Output

A JSON array, exactly one element per input row, in input order:

```json
{ "id": "W0007", "file_is": "...", "passage_for": "...", "kind_means": "...", "why_for_claude": "...", "before": "...", "after": "..." }
```

Reply with one line.
