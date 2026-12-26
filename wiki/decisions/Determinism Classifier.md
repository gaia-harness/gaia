---
type: decision
status: active
priority: 1
date: 2026-06-23
created: 2026-06-23
updated: 2026-12-25
tags: [decision, hooks, quality, classifier]
---

# Determinism Classifier

A per-file, statically-checkable AST signal that labels a touched source file **STRICT** (deterministic) or **EMERGENT** (clock-, entropy-, or I/O-bound, or dependent on the rendered tree). The label picks the judgment arm and evidence a test gets in the worthiness review, and feeds the worthiness selection ([[Worthiness Audit]]). Path scopes the candidate set; content decides. No LLM round-trip.

## Problem

Not every source file is judged the same way. Code that reads the clock, draws entropy, performs real I/O, or depends on a live DOM or router tree has no stable failing-then-passing run to observe, so a test of it needs different evidence than a test of a pure function. A deterministic mechanism is needed to decide, per file, which arm applies.

## Decision

The classifier emits one of two labels per file, plus `route` for a route-surface test (see [[#Route tests]]). **The bias is deliberate: err EMERGENT.** A missed strict costs only a weaker judgment arm in the worthiness review; an over-strict label judges non-deterministic code as if it were deterministic, which is the worse failure. The bias holds only for what a check matches: a shape no check matches leaves the label unchanged.

A file classifies **STRICT only when ALL of conditions 1 through 4 hold.** Failing any of conditions 2 through 4 classifies it EMERGENT regardless of path.

### Condition 1: path + hook/non-hook discriminator

The file path matches the owning package's `strictCandidates` globs, which the package descriptor declares ([[Package Descriptor]]). Any other path, and any path no registered package owns, classifies EMERGENT. The shipped `web` package's list is in `apps/web/gaia.package.json`.

A file that exports a `use*` symbol is a hook (even under a utilities folder the descriptor lists; in an export list either the local or the exported name counts, and a type-only export does not) and is judged by condition 3. Non-hook files skip condition 3.

### Condition 2: no non-determinism in the file

No `new Date()` / `Date.now()` / `Math.random()` / `crypto.<member>` use anywhere in the file, function bodies, default-parameter initializers and class-field initializers included, and no top-level `await`. Any hit fails condition 2 and classifies the file EMERGENT. A `new Date(arg)` with an argument is deterministic and does not fail. Only these direct spellings match: a bracket access, a `globalThis.` prefix, a member called by its bare name (`randomUUID()`), or `Date()` without `new` is not seen.

### Condition 3: hook call-surface rule (applies only to `use*` files)

A hook is EMERGENT if it calls a react-router runtime hook (`useFetchers` / `useRouteLoaderData` / `useNavigate` / …) or a DOM-layout API (`getBoundingClientRect` / `ResizeObserver` / `IntersectionObserver` / …), or a method on a DOM host that the [allowlist](#versioned-dom-api-allowlist) does not list. Otherwise it is STRICT (`useState` / `useReducer` / `useMemo` / `useCallback`, timers behind fake timers, discrete DOM APIs such as `matchMedia`).

Condition 3 is **whole-hook by design**: one emergent call routes the entire hook EMERGENT. Over-loose on a mixed hook is the intended trade, not a gap, the alternative is splitting a hook's call surface, which the file-granular mechanism cannot do.

### Condition 4: no public async I/O export

No public (exported) async export wrapping real I/O: `fetch`, a Ky client call, or `setTimeout`-used-as-sleep. Condition 4 applies to every candidate file, so a separate async export doing I/O beside a hook classifies the file EMERGENT; the hook export itself is judged by its call surface under condition 3. A `use*` binding an export list publishes under a non-hook name other than `default` is checked by both conditions, and there a `setTimeout` counts only inside `new Promise`. A function without the `async` keyword is not checked, even when it returns a fetch or sleep promise. The check sees an `export` on the declaration, an `export {}` list or `export default` naming a module-level function, and an `export default` of the function itself, through casts, `satisfies` and parentheses. It does not see a function published any other way, such as through a second variable, a wrapping call, an object, a class, or `export {load} from './x'`. `fetch` and `setTimeout` count when called bare or as members of `window` / `globalThis`, by dot or string-literal bracket access.

Any variable, parameter or import named `ky` counts as a Ky client, whatever its type, origin or scope. Under another name, a client counts only when the same file imports it from `ky`, creates it from a client, aliases one or returns one from a function it declares, not an object or class method. A client held in a property, such as `context.ky`, is not seen, nor is one imported from another module under another name.

The **`setTimeout` reconciling principle**: `setTimeout` is STRICT when timing is the unit under test and fake timers make it deterministic; it is EMERGENT when it models real elapsed I/O. Any `setTimeout` call condition 4 counts is a sleep and is EMERGENT.

## Versioned DOM-API allowlist

The strict/emergent split for DOM APIs is an enumerable allowlist, not an inferable property. `matchMedia` and timers (deterministic behind fake timers) are STRICT; layout, observer, and router-runtime APIs are EMERGENT.

The allowlist is a constant in the classifier with a version marker (`DOM_ALLOWLIST_VERSION`). The marker bumps whenever an entry is added or moved between buckets, so a consumer can pin against a known allowlist. A DOM-host receiver (`navigator`, `document`, `window`, `globalThis`, `screen`) calling a method absent from the allowlist is treated as an unknown DOM API and **classifies the hook EMERGENT** until the allowlist is updated; an unlisted bare call, or one on any other receiver, is not flagged.

## Story files are emergent

A path ending `.stories.tsx` or `.stories.ts` classifies EMERGENT before any path scoping or AST check, with the reason `story file: a *.stories.tsx is emergent regardless of path`. A story renders in a real browser and carries its own tests and play, so it is never a deterministic subject, and a story outside the package descriptor's globs still lands on the worthiness surface. See [[Stories as Tests]].

## Route tests

A path matching `app/route-tests/<feature>/tests/<file>.test.ts` classifies `route`, a third verdict, before any path scoping or AST check. A route test calls a route module's `loader` or `action` in process, so it is deterministic; the `route` verdict keeps it apart from a strict unit test. `.claude/doctrine/testing-react.md` (`## Layers`) places the route surface among the layers, and [[Test Layering]] keeps the reasons.

## File-granularity limitation

The classifier is **file-granular**: it labels a whole file STRICT or EMERGENT. **Even one `new Date()`, `Date.now()`, `Math.random()` or `crypto.<member>` use anywhere in the file classifies the whole file EMERGENT**, and its otherwise-pure exports cannot be labeled STRICT until that use moves to another file. This is a limitation of the mechanism, not a verdict that those exports are untestable.

## Infrastructure

- `.gaia/scripts/classifier/classify-determinism.mjs`: Node ESM helper using the TypeScript compiler API. Takes a repo-relative source path (or `--stdin`, where the path argument names the file identity for path scoping and `.ts`-vs-`.tsx` script kind). Emits one JSON object: `{file, classification: "strict" | "emergent" | "route", reasons: [...]}`. Exits 0 on success; its header owns the failure exit codes. A bash caller skips a file only on the codes that say it does not parse, and refuses on any other, since a classifier that did not run would put every test out of scope. The strict-candidate globs come from the package registry, read through `.claude/hooks/lib/gaia-packages.sh` ([[Package Descriptor]]); an unusable registry or descriptor exits 7 with `{"error": ...}` on stdout. Mirrors `extract-test-signals.mjs`.

## Consumers

- The worthiness audit and the merge presence gate scope to the strict, emergent and `route` test files the worthiness selection names (the `emergentTests` and `unitTests` globs, per [[Package Descriptor]]). The review judges strict files on honesty and worth; the classifier picks the judgment arm, not whether honesty is judged ([[Worthiness Audit]]).

The `{file, classification, reasons}` output shape and the emergent-signal set are a stable contract these consumers depend on.
