Bundle: {{BUNDLE}}
Output: {{OUTPUT}}
Scratch: {{SCRATCH}}
When `spec.md` lists accepted findings with a `(key: accepted#…)` and you raise a defect one of them already describes, set that finding's `id` to its key and give the accepted file as its `file`.
Once your findings are settled, read `## Holistic class assignment` in `.claude/hooks/lib/audit-member-protocol.md` and the `classes` list in `.gaia/finding-classes.json`, the project's own classes, each defined only by its name. When one class from either fits a finding's root cause, give that finding a `category` key holding the class exactly as written. When neither settles on one class, leave `category` out. The class only labels a finding: never add, drop, merge or re-grade one because of it.
