---
paths:
  - '**/*.{ts,tsx,js,jsx,mjs,cjs}'
  - '**/*.{css,html}'
  - '**/*.{sh,bats,jq,awk,sed}'
  - '**/*.{yml,yaml}'
  - '**/*.tmpl'
  - '**/Dockerfile'
  - '.githooks/*'
---

# Code Comments

Default to no comment. Write one only for what the file cannot show:

- why a value is what it is, or why the simpler approach fails here
- what another file or a caller sends, expects or reads from an exit code
- a platform or version quirk
- what a check does not catch
- an order or invariant that spans the file

Never cut one of these until it is cryptic. Never write:

- a restatement of the line, signature or filename, a banner over one item, or an ASCII section rule
- history ("used to", "added in") or planned behavior
- a copy of a rule: point to it
- a number nothing in the repo reproduces
<!-- gaia-harden: promoted from recurring finding_class holistic/stale-figure; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->
- a bare count of a set that can grow ("the six subcommands"), test names included: name the members or point to what holds them, unless a test recounts it

Explain rather than name: a named file or symbol gets renamed. Before deleting a name from a comment, search the file for other references to it.

An exported symbol may take a one-line summary, and `@param` or `@returns` only for what the type cannot say (a unit, an ownership transfer, a mutation). Check these hardest: a wrong one shows at every call site.

Directives, pragmas, generated-region markers and anything else a tool parses are data: never reword or delete them.
