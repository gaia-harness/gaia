---
type: decision
status: active
priority: 2
date: 2026-06-09
created: 2026-06-09
updated: 2026-12-23
tags: [decision, typescript, tooling]
---

# Decision: TypeScript 7 Readiness

GAIA stays on TypeScript 6.0 until its lint stack supports TypeScript 7.1 and its own source readers are ported to 7.1's API. The shipped `tsconfig.json` already matches the TypeScript 7 strict baseline, so the upgrade needs no config migration. A project that keeps that posture when it edits its own `tsconfig.json` needs none either.

## The shipped posture

- `stableTypeOrdering: true` and `noUncheckedSideEffectImports: true` are enabled under TypeScript 6, matching TS7 defaults.
- GAIA's `tsconfig.json` sets none of the options TS7 removes: `baseUrl`, `downlevelIteration`, `target: es5`, and `moduleResolution: node/classic` are absent, and `esModuleInterop` is `true`. Adding any of them back reintroduces a migration step.
- The baseline is TS7-shaped: `module: ESNext`, `moduleResolution: Bundler`, `target: ES2022`, `strict: true`, explicit `types`.
- `tsc` runs typecheck-only (`noEmit`); the bundler emits.

## What gates the upgrade

TypeScript 7.1 ships a different programmatic API. `typescript` itself exports only the version; the parser and the type checker are on subpaths such as `typescript/sync` and `typescript/ast`, with other names and call shapes. Code written for the TypeScript 6 API does not run on it. The compiler binary is still `tsc`.

Two groups of code use the old API, and both have to move:

- **The lint stack.** `typescript-eslint` and `eslint-plugin-sonarjs`, both bundled by [[gaia-lint]], parse and type-check through it. On 7.1, ESLint refuses to start.
- **GAIA's own readers.** The tooling that reads source through the parser calls the old API directly. Support in `typescript-eslint` does not fix these. This lists them, with files that only pass the module or its types along, or quote the import in a fixture:

  ```bash
  git grep -lE "from 'typescript'|(require|import)\('typescript'\)|typescript/lib/typescript|[^A-Za-z]Ts[^A-Za-z]|[^A-Za-z]ts\.(is[A-Z]|SyntaxKind)" -- '*.ts' '*.mjs' '*.bats'
  ```

## Enforcement

GAIA ships `gaia.updateDepsHold` in `package.json` as `{"typescript": "6.0"}`, so the `/update-deps` skill caps discovery at the 6.0 line: patches on that line still land, and 6.1, 7.0, and anything higher are never offered. The hold is committed rather than a local snooze, so it applies in CI runs too. It holds until someone removes or raises it in the project's `package.json`.

The ceiling pins two segments rather than one because `typescript-eslint` declares a peer range that stops below 6.1, so a `"6"` ceiling would offer a TypeScript minor the lint stack does not support.

**When to lift it.** TypeScript 7.1 being released is not the trigger. Lift the hold only when both are true:

1. Stable releases of all three lint packages accept 7.1: the `typescript` range in `peerDependencies` for `typescript-eslint` and `@gaia-harness/lint`, and in `dependencies` for `eslint-plugin-sonarjs`.

   ```bash
   npm view typescript-eslint peerDependencies.typescript
   npm view eslint-plugin-sonarjs dependencies.typescript
   npm view @gaia-harness/lint peerDependencies.typescript
   ```

2. GAIA's own readers are ported to the 7.1 API. In a project built on GAIA, that arrives with a GAIA release through `/update-gaia`.

`typescript` resolves to its own singleton update group, not a companion group with `@types/node`. A compiler bump and an ambient Node type-definition bump have independent migration guides and independent blast radius, so a hold on one must not stall the other.

## resolveJsonModule

GAIA enables it even though its shipped app imports no JSON. GAIA is a foundation for [[React Router]] projects, JSON imports are a first-class Vite pattern, and the option is inert until an import exists. See [[TypeScript Language Files]].

## allowJs

Off in GAIA's shipped config. GAIA is strict-TS-first; type-checking JavaScript is an explicit opt-in for a project that wants it, not a default.
