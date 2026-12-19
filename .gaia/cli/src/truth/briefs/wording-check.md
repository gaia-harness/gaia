# Check rewordings for lost meaning

Each input row proposes to replace `old` with `new` in `path`, in text that instructs Claude. You are the last check before a script makes the replacement. Change nothing under ROOT.

Each row has `id`, `path`, `line`, `kind`, `old`, `new`, `why`, and `claims`: factual statements already taken from that passage, each with its `id`.

## For each row

1. Read the passage with the section around it, and work out what it makes Claude do.
2. List every fact, condition, exception and instruction `old` states, in `facts`. Include one entry for each of the row's `claims`, with its `claim_id`. For each, `kept_by` quotes the words of `new`, or of the text right beside it, that keep it. Leave `kept_by` empty when nothing does.
3. Search for the old wording elsewhere: a heading something links to, a label or a string a script or test matches must stay.
4. Decide:
   - `keep`: every fact is kept, and the new wording works better for Claude.
   - `amend`: the idea is right and the text is not. Give a corrected `new`, with no em dash, and list `facts` against it.
   - `reject`: a fact is lost, the gain is only taste, or the old wording has to stay.

`loss` says in one plain sentence what the change could lose, or "nothing". `reason` says why you decided as you did.

## Output

A JSON array, exactly one element per input row, in input order:

```json
{ "id": "W0007", "verdict": "keep", "reason": "...", "loss": "nothing", "new": "for amend",
  "facts": [{ "claim_id": "T00042", "fact": "the hook runs before every push", "kept_by": "before a push" }] }
```

Reply with the count of each verdict.
