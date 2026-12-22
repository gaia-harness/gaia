---
paths:
  - '**/*.{ts,tsx,js,jsx,mjs,cjs}'
  - '**/*.{css,html}'
  - '**/*.{sh,bats,jq,awk,sed}'
  - '**/*.{yml,yaml}'
  - '**/*.tmpl'
  - '**/Dockerfile'
  - '.githooks/*'
  - 'apps/web/.claude/**/*.md'
  - '.claude/**/*.md'
  - '.github/**'
  - 'wiki/**/*.md'
---

# Working-Document IDs

Code, comments, test names, user-facing strings and prose never cite a SPEC, FLOW or plan id, an audit directive id, this project's own issues or pull requests, or a path under `.gaia/local/` or `.notebook/` that one machine generated. Write the behavior and its reason instead. When you edit a line that cites one, rewrite it the same way.

Allowed:

- placeholders (`SPEC-NNN`, `#<N>`) and fixture data
- a location GAIA's own tooling creates on every machine, such as `.gaia/local/debt/count.json`
- an upstream project's issue, beside the quirk it documents
- an open issue in an error message that would otherwise leave the reader no next step
- issue and pull request references in `wiki/meta/`, `CHANGELOG.md`, commit messages and pull request bodies
<!-- gaia:maintainer-only:start -->
- `UAT-`, `SEC-` and `TST-` prefixes in `.gaia/tests/`
<!-- gaia:maintainer-only:end -->
