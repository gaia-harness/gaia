---
paths:
  - 'app/routes/**/*'
  - 'app/pages/**/*'
  - 'app/route-tests/**/*'
---

# Route & Page Conventions

When writing or editing a form, read `apps/web/.claude/skills/react-code/references/conform-forms.md` first.

When editing routes or pages, fetch `wiki/decisions/Thin Routes.md` and `wiki/modules/Pages.md` for the canonical conventions (route thinness, page dir layout, loader meta pattern, i18n keys, Conform+Zod actions); group prefixes (flat `<group>.<name>` files): `wiki/modules/Routing.md`.

Before choosing a route's data-loading variant, writing a loader or action, or parsing or caching data, read `apps/web/.claude/skills/react-code/SKILL.md` (`## Data Loading`).

## Route tests

Which tests a route needs, at which layer, and how guards and security rows are proven: `.claude/doctrine/testing.md` (`## Guards and security rows`). How to write a route test: `.claude/doctrine/testing-react.md`.
