---
globs:
  - ".gaia/cli/src/**/*.ts"
  - ".gaia/cli/templates/**/*.tmpl"
  - ".gaia/cli/src/**/*.snap"
  - ".gaia/cli/templates/.gitkeep"
  - ".gaia/audit/prompts/**"
  - ".gaia/cli/test-fixtures/migrate-csf4/**"
  - ".gaia/cli/src/classifier/fixtures/**"
  - ".gaia/cli/package.json"
  - ".gaia/cli/tsconfig*.json"
  - ".gaia/cli/*.config.ts"
  - ".gaia/cli/*.config.mts"
  - ".gaia/cli/*.config.mjs"
  - ".gaia/cli/*.config.cjs"
  - ".gaia/cli/*.config.js"
  - ".gaia/scripts/**/*.mjs"
  - ".gaia/tests/**/*.mjs"
audience: maintainer
---
For GAIA's CLI TypeScript, its templates and snapshots, its build configuration and the framework's Node scripts, also check for these defects. Report a security or fail-open defect here only when it names a plausible path to the failure through Claude's mistakes, its common workaround forms or the environment (`wiki/concepts/Machinery Threat Model.md`).

1. A shell or `gh` command built by interpolating a variable into an `exec` or `execSync` string, or untrusted text passed as a flag value instead of a file, argv array or stdin.
2. A failure path that exits 0 or reports success: an empty or logging-only catch, a swallowed rejection, a missing `await` before a checked result.
3. A filesystem write that overwrites a file the CLI did not create, assumes a parent exists, races a prior read, or builds its path from unsanitized input.
4. A Zod schema at a trust boundary that accepts a shape or value the code then mishandles.
5. A renamed or reshaped field, export, flag or JSON output whose quiet consumers break (a `.tmpl` rendering empty, a script reading the JSON, a snapshot regenerated in the same change).
6. A spawned process or network call with no timeout or output cap.
7. A module resolving the repository root from `process.cwd()` instead of the argument that names it.
8. A build or config change that weakens what runs (a bash-only `package.json` script under `/bin/sh`, `strict` loosened, a test include narrowed).
