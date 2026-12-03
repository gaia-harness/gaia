---
type: decision
status: active
created: 2026-11-05
updated: 2026-12-03
promoted_at: 2026-11-05T08:13:38Z
promoted_hash: sha256:cf8eb56c3735344b9960e004fee01598fec3ef8368da70e944859d1461fbbb2f
pr_number: 3316
tags: [promoted, decisions]
---
# Testing Trophy Doctrine

GAIA places tests by the testing trophy: write tests, not too many, mostly integration. The executors and the worthiness review both serve that rule, so a change writes the tests its behaviors need and no more. The rules themselves live in [`.claude/doctrine/testing.md`](../../.claude/doctrine/testing.md); this page keeps the reasons, and [[Test Layering]] keeps the reasons for each layer.

## Decisions

The doctrine replaces "every check lives at the lowest layer that can prove it". That axiom, together with references that asked for one test per behavior, led executors to write a unit test for nearly every function. In pre-release tuning builds, test work cost about as much generation as the feature code, and most of the builder's unit tests repeated what an acceptance test already proved. The trophy keeps what the old rule got right, that a browser is the most expensive layer, and drops the push of every check down to a unit test.

Three reasons carry the decision:

- **Route is the default.** Most behavior a user relies on crosses a route, so a route test proves it without a server or a browser, and a unit test is kept for logic the integration layer cannot cover cheaply.
- **Named tests only.** Naming a test per function invites a test per function. Writing only the tests a behavior needs keeps the count at what the requirements ask, and any other test worth having stays out of the tree. Test-first with the tdd skill is an opt-in tool, not a rule.
- **An independent read of every new test.** A test that cannot fail proves nothing, and its author shares its blind spots, so a fresh-context reader judges each one. Every changed test the worthiness selection names, strict included, is judged on honesty and worth ([[Worthiness Audit]]). The merge-time presence gate reads the same ledger, so a pull request adding such a test is denied at merge until a verdict is recorded for it ([[Worthiness Presence Gate]]).

