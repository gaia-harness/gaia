---
paths:
  - 'apps/web/eslint.config.mjs'
---

# Lint Config Lift (maintainer-only)

Maintainer repo only; never ships. The shipped `apps/web/eslint.config.mjs` carries no customization: it only spreads `@gaia-harness/lint`'s configs and passes their options. An edit that adds rules, files or overrides beyond that is a local trial only:

1. Trial the change in `apps/web/eslint.config.mjs` until `bash .gaia/scripts/frontend-lint-delta.sh --root . --working-tree` passes and the code it targets is no longer flagged or broken.
2. Lift it into the `gaia-harness/lint` repo with a test and a changeset (patch preferred, minor if needed, never major without the maintainer's say-so), and open its PR. Merge it on the coordinator's MERGE GO, then the `chore: version packages` PR that releases it (that repo's `.github/workflows/release.yml`) on a second MERGE GO; confirm the new version with `npm view @gaia-harness/lint version`. That version PR needs no PR review: it releases the lint package from its own repository, which the merge gate does not cover.
3. Bump the `@gaia-harness/lint` pin in `apps/web/package.json` and delete the local block before the gaia PR merges.
