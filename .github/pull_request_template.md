## Summary

<!-- What does this change, and why? One or two sentences. Then, at the end of this section, one `Closes #<n>` line per issue the PR closes and a `Refs #<n>` or `Part of #<n>` line per issue it only touches. -->

## What changed

<!-- One bullet per area changed, past tense, with a bold lead word: "- **Merge gate.** The hook now ..." -->

## Type of change

- [ ] Bug fix (patch)
- [ ] New feature / skill / command (minor)
- [ ] Breaking change (major)
- [ ] Documentation / wiki only
- [ ] Dependency bump

## Checklist

- [ ] Quality gate is green locally: `pnpm typecheck`, `bash .gaia/scripts/frontend-lint-delta.sh --root . --working-tree`, `pnpm test`, `pnpm build`. Zero warnings.
- [ ] Updated `CHANGELOG.md` under `## [Unreleased]` if this change is user-visible.
- [ ] Updated or added wiki pages in `wiki/concepts`, `wiki/decisions`, or `wiki/modules` if this change affects a documented pattern.
- [ ] Verified the change does not break the first-run `/gaia-init` flow (if touching `.claude/`, language files, or branding paths).

## Notes for reviewer

<!-- Anything reviewers should pay attention to, edge cases, follow-ups, etc. -->
