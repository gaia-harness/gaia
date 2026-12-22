---
paths:
  - '**/*.bats'
  - '.gaia/scripts/**/*.sh'
  - 'apps/web/.playwright/**/*.ts'
  - '.claude/hooks/**/*.sh'
  - '.github/workflows/**/*.yml'
---
<!-- gaia-harden: promoted from recurring finding_class holistic/hollow-assertion; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->
<!-- gaia-harden: promoted from recurring finding_class holistic/unarmed-guard; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->
<!-- gaia-harden: promoted from recurring finding_class holistic/fail-open-discovery; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->

# Guards Must Be Able to Fail

Before relying on a test assertion, lint script, CI condition or hook check:

- Break what it guards and see it fail, then restore it and see it pass. Commit that case only as the guard's real deny-case input, never as a mutant of the guard or its checker.
- Make it fail when the list it examines is empty or shorter than its source.
- `git add` a new guard and its suite before the run that proves them: a guard that lists tracked files cannot see them until then.

The three stages where a guard loses its power to fail (discovery, arming, match region): `wiki/concepts/GAIA Scripts.md` ("Why a guard must be able to fail").
