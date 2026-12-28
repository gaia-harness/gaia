---
type: module
status: active
created: 2026-05-07
updated: 2026-12-29
tags: [module, cli, scaffolding]
---

# CLI Scaffolding

The CLI provides subcommands for scaffolding new project artifacts: components, hooks, routes, and services. Each subcommand generates boilerplate code following the project's patterns.

## Subcommands

**`gaia scaffold component`**: Generates a new React component folder at `apps/web/app/components/<kebab-name>/` (the name may be kebab-case or PascalCase; the folder is always its kebab-case form) with `index.tsx` and `tests/index.stories.tsx`; the story is the test, so no `.test.tsx` is written; the story is CSF Next (`preview.meta`, `meta.story`, `.test()`), see [[Stories as Tests]]. Flags: `--props "name:type,..."` (typed props annotated on the destructured parameter instead of a parameterless component), `--parent <dir>` (an existing parent under `apps/web/app/components/` or `apps/web/app/pages/<path>/`; `components/ui` and anything outside those two trees is refused), `--json`. Layout is owned by `apps/web/.claude/rules/coding-guidelines-react.md`.

**`gaia scaffold hook`**: Generates a custom hook at `apps/web/app/hooks/use-<kebab>.ts` plus a matching Vitest test at `apps/web/app/hooks/tests/use-<kebab>.test.ts`; the name may be `use-kebab` or `useCamel`, and the export is the camelCase form. The default body is a placeholder comment with a `void` return; `--params` and `--returns` add a typed signature. Flags: `--params`, `--returns`, `--json`.

**`gaia scaffold route`**: Generates a new React Router route file at `apps/web/app/routes/<group>.<name>.tsx` plus a matching page folder at `apps/web/app/pages/<name>/` containing `page.tsx` and `tests/page.stories.tsx` (the story is the test, in CSF Next like every scaffolded story); the route file imports `~/pages/<name>/page`. Reserved page-folder names (`tests`, `hooks`, `state`, `utils`, `assets`) are refused. `--group` is required (the command exits otherwise). With `--data <server|client|query>` plus `--service` and `--shape` it wires a service into a list or detail route (route module, page, `HydrateFallback`, and a page story whose `beforeEach` installs MSW handlers, with the submit behavior as a second `.test()` on its Default story); `--data query` requires TanStack Query and a service with `queries.ts`, and each refusal names its fix. The `new-route` skill (`apps/web/.claude/skills/new-route/SKILL.md`) explains the three variants. `gaia scaffold route --help` lists its flags; `--package <name>`, which every scaffold subcommand accepts, is in `gaia scaffold --help`.

**`gaia scaffold service`**: Generates a new service module at `apps/web/app/services/<layer>/<name>/`, where `<layer>` is the domain-layer folder (`gaia/` until you rename it; the CLI finds it as the one folder besides `api/`), with request functions (`requests.ts`), Zod schemas (`parsers.ts`), types (`types.ts`), URL constants (`urls.ts`), a barrel (`index.ts`), and `queries.ts` when TanStack Query is installed and the service has a `get` endpoint. It can also emit a matching `apps/web/test/mocks/<name>/` MSW mock layer and register it (**Barrel insert** below), or, with `--queries-only`, write just `queries.ts` into an existing service. `gaia scaffold service --help` lists its flags; `--package <name>`, which every scaffold subcommand accepts, is in `gaia scaffold --help`.

## Shared infrastructure

All scaffolding subcommands use a common foundation:

- **Template loader**: Reads and interpolates scaffold templates (variables like `ComponentName`, `slug`, etc.) from `.gaia/cli/templates/`.
- **Idempotency**: All scaffolders write via `writeFileIfAbsent`. A byte-identical existing file is reported as skipped (re-runs are safe), but a file that exists with different content makes the write throw, protecting customizations. The component flow additionally errors when its `--parent` target directory is missing; the hook, route, and service flows create any missing directories on demand (`mkdir -p`).
- **Barrel insert**: The service `--mocks` flow registers the new mock collection in `apps/web/test/mocks/database.ts` and its handlers in `apps/web/test/mocks/index.ts`, and the route `--i18n` flow inserts the new page locale alphabetically into `apps/web/app/languages/en/pages/index.ts`. The component and hook flows edit no barrels; `apps/web/app/components/` and `apps/web/app/hooks/` have no top-level `index.ts` in this template.

Templates follow the project's naming conventions and include TypeScript types and unit-test structure. The route scaffolder additionally emits an i18n locale file and wires the locale barrel when `--i18n` is passed. A `--loader` route reads its copy from the locale only under `--i18n`; without it the loader returns placeholder literals, so the route typechecks without locale keys.

## Integration

Triggered via skill `/new-component`, `/new-hook`, `/new-route`, `/new-service`, or manually with `gaia scaffold <type> <name>`.
