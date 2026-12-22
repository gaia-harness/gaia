# Forms

Copy the wiring from `app/components/form/tests/composed-form.tsx`, the tested example of every ui control, the checkbox and radio groups, a list with add and remove, and the submit button.

- Schema: the service's input schema, or `schema.ts` in the page folder. The action and `onValidate` share it, and a page cannot import from a route file.
- Action: pass only `submission.value` to the service. For an error only the server knows, return `submission.reply({fieldErrors: {email: ['emailTaken']}})`.
- A message is a key in `errors.validation` in the language files. `ConformFieldError` translates it and shows any other text as written.
- A control with its own state, such as a date picker, reads and writes through `useInputControl`, never `useState`.
- Server-only validation: leave out `onValidate` and `constraint`, and mark each required control with `aria-required` (a radio group on its `RadioGroup`, a checkbox group in its legend text).
