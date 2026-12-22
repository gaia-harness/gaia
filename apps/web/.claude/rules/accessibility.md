---
paths:
  - 'app/components/**/*'
  - 'app/pages/**/*'
---

# Accessibility

## Core Requirements

- **Keyboard navigation**: all interactive elements must be reachable and operable via keyboard (Tab, Enter, Escape, Arrow keys)
- **Alt text**: all `<img>` elements need descriptive `alt` (or `alt=""` for decorative images)
- **Form labels**: a form control sits in `ConformField` (`~/components/form/conform-field`), and a group is composed with `ConformFieldError`; see `apps/web/.claude/skills/react-code/references/conform-forms.md`. A raw ui control carries no automatic label or error wiring, so one outside a form field needs a `Label` or `aria-label`
- **Color**: pair color with text or an icon (WCAG 1.4.1 Use of Color)
- **Focus management**: when opening modals/dialogs, move focus into them; on close, return focus to trigger
- **Focus visibility**: the indicator is the ring (`ring-ring` on the control, set to 3:1 contrast in both themes), so never remove it with `outline-none` unless a ring replaces it

## ARIA

- Prefer semantic HTML (`<button>`, `<nav>`, `<main>`) over ARIA roles
- Use `aria-label` when visible text is insufficient
- Use `aria-live="polite"` for dynamic content updates (toasts, status messages)
- Use `aria-expanded`, `aria-controls` for disclosure widgets

## Fixing a violation

- Fix it from axe's message, then re-run the story in both the `storybook` and `storybook-dark` projects.
- When a role token's own value fails contrast, the fix is the value in `app/styles/theme.css`, not the class that uses it. Ask before changing it.
- When it comes from a vendored `components/ui/` file (`apps/web/.claude/rules/shadcn-ui.md`), report it upstream and work around it where the control is used.
- The story check does not cover landmarks or the page heading. The page story's landmark check does: `.claude/doctrine/testing-react.md` (`## Components, pages and stories`).
