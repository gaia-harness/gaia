# Single Source of Truth

Every fact has one definition. Everything else imports it, derives from it, or points to it.

## Code

- Before you write a list of constants, a type, a schema, a lookup map or a helper, search the source and tests for its values, not its name, and reuse what you find. Tests, mocks and shell are no exception.
- Derive every other shape from the source, so a new member reaches all of them. A shell value or helper that two scripts need lives in one sourced library.
- A literal set that must stay a copy carries `sanctioned copy of <path>#<name>`, and one that deliberately holds fewer values carries `subset of <path>#<name>`: a `#` or `//` comment on the declaration's line or on the comment line directly above it. `<path>` is repo-relative, and `<name>` is a named set that carries no marker itself. `gaia value-sets` checks both (`wiki/decisions/Duplicate Value Set Check.md`).

## Instruction prose

Each procedure, list, threshold and convention in the Markdown Claude reads has one owning file.

- Before writing one, search for its commands, paths, flags and numbers, not its title. When it has an owner, point to it.
- A pointer holds when to read the owner, its path and the section heading. Never a summary: that is a second copy.
- Never point to a rule the reader has loaded: an unscoped rule always is, and a path-scoped rule is when all of the reader's own paths match it. Naming one to state an exception to it is not a pointer. A path-scoped rule loads when a matching file is read, so a step that creates one may say to read the rule first. For the same reason, keep the line in `apps/web/CLAUDE.md` that sends Claude to the matching rules before it plans or writes app code.
- Delete a stale copy and put the pointer in its place. Never correct it.
- Text whose reader cannot open the owner, such as a handoff prompt, carries the content itself.
