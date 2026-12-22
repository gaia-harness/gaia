---
type: dependency
status: active
package: '@conform-to/react, @conform-to/zod'
role: form-validation
created: 2026-04-20
updated: 2026-12-22
tags: [dependency, forms]
---

# Conform

Form validation library that `ConformField` wires to the ui controls ([[Form Components]]). Pairs with [[Zod]] for the schema layer.

- `@conform-to/react`: `useForm`, `useInputControl`, `getFormProps`
- `@conform-to/zod`: `parseWithZod` for client + server validation

> [!warning] Use the `/v4` subpath
> Import from `@conform-to/zod/v4` (Zod v4 compatibility), not the root. Lint rejects the root import.

## Alternatives

[remix-forms](https://remix-forms.seasoned.cc/), [RVF](https://www.rvf-js.io/)

See [[Form Submit Flow]].
