# Audit finding vocabulary

The severity tiers and the holistic finding classes a review finding is written in. A reader sent here by path reads only the section its pointer names.

## Severity tiers

The three tiers mean:

- **Critical:** wrong, or will produce broken work; must be fixed before the gate, unless a person accepts it as by design.
- **Major:** a significant gap or defect; fix, or a human decides (acknowledge).
- **Minor:** real but small; never ignorable.

Below Minor there is only the Note, for a finding that is rare and harmless. `.gaia/audit/prompts/note.md` owns what it is and what never is one, and a review may return it only when its own prompt carries that text. Without it, what is worth reporting is Minor, and what is not is not reported.

## Holistic class assignment

The holistic classes name language-neutral root causes, and each is assigned from the finding alone. Record `holistic/unclassified`, never a nearby class, when a finding matches none of them unambiguously, or matches two that no tie-break below separates; an audit review, which puts the class in a finding's `category`, leaves `category` out instead. Free-text or invented classes are never assigned: the tally counts one in an audit finding's `category` as a plain category, and one anywhere else as `holistic/unclassified`, so the class is lost either way. A project class goes in `.gaia/finding-classes.json` before anyone assigns it.

<!-- gaia:maintainer-only:start -->
The machine-checked vocabulary is `HOLISTIC_FINDING_CLASSES` in `.gaia/cli/src/schemas/finding-class.ts`; a parity test holds the list below to it, as sets.
<!-- gaia:maintainer-only:end -->

- `holistic/missing-auth-check`: an entry point acts on a request without the authentication or authorization check its peers apply, so a caller reaches data or an action it is not entitled to.
- `holistic/secret-exposure`: a secret or credential reaches a surface it must not (a client bundle, a log, an error message, a published artifact, source control).
- `holistic/n-plus-one`: a data query runs once per element of a collection where one query returns the whole set.
- `holistic/unnecessary-rerender`: a UI component re-renders on a change its output does not depend on, because an input it reads changes identity on every render.
- `holistic/unhandled-promise-rejection`: an asynchronous call's rejection reaches no handler, so a failure surfaces as an unhandled rejection rather than as the caller's error path.
- `holistic/swallowed-error`: a failure is caught or its exit status discarded and the run proceeds as if it succeeded.
- `holistic/over-permissive-zod`: a validation schema admits values its consumer cannot handle (an unbounded string, an optional field the consumer requires, a passthrough object).
- `holistic/business-logic-in-component`: domain rules live inside a presentational unit rather than in the layer that owns them, so a second caller re-implements or skips them.
- `holistic/hardcoded-string`: a user-facing string is written inline rather than drawn from the localization source.
- `holistic/non-null-assertion`: an assertion that a value is present silences the type system where the value can in fact be absent.
- `holistic/hollow-assertion`: an assertion, matcher, or guard condition matches a region wider than the construct it names, so the defect it exists to catch leaves it green. Not a missing test, which asserts nothing at all.
- `holistic/uncoupled-restatement`: prose restates a contract, mechanism, scope or guarantee carrying a stable greppable identifier (an exported symbol, a hook name, a route, a config key, a script name, a job id), and the sentence disagrees with what that identifier does, so a reader who acts on it acts wrongly; naming the identifier is part of the criterion, because it makes every restating site enumerable. Not a vague explanation whose subject names no such identifier.
- `holistic/stale-figure`: a bare count, tally or cardinality in a name, comment or docblock disagrees with the set it counts. Not a disagreeing claim about behavior, which carries no number.
- `holistic/unarmed-guard`: a check that is correct whenever it runs is armed by a condition narrower than the surface it protects (a path filter, an `if:`, a glob, an early return), so the change that creates the obligation is the change that skips the check. Not a check that runs and reaches the wrong verdict.
- `holistic/fail-open-discovery`: the step that builds a checker's own input set silently omits members of it (a glob missing an extension, a walk that skips a directory, a listing that ends early), and the run reports clean over input it never read. Not a check that reads an input and wrongly passes it.
- `holistic/partial-cause-reporting`: a diagnostic or failure message handles one cause of a condition and stays silent on a sibling cause with the same symptom, so an operator is pointed at the wrong cause. Not a failure nothing reports at all.
- `holistic/dangling-reference`: a comment, docblock or document names a module, export, route, heading, path or dependency absent from the tree under every name. Not a target present under another name, which is an uncoupled restatement.
- `holistic/drifting-duplicate`: one construct (a schema, a constant list, a helper, a step sequence) exists as two or more independent copies with no shared source, so a correct change must land in each and the missed copy diverges silently. Not a second call site of one shared definition.
- `holistic/ambient-context-resolution`: a mechanism takes its subject (a repository root, a base commit, a config file, an environment) from ambient state such as the working directory or a default branch rather than from the input handed to it, so correct logic runs against the wrong subject. Not correct logic that reads the intended subject and mishandles it.
- `holistic/shared-state-collision`: runs of one mechanism that can overlap use a single file, lock, cache key or fixture path carrying nothing that separates them, so one run's output is published under another's name or destroyed by it. Not a sequencing defect inside one run.
- `holistic/unbounded-invocation`: a subprocess, request or scan runs with no ceiling on its cost (no timeout, no output limit, work superlinear in an unsized input), so a large or slow input becomes a hang, a truncation, or a misattributed failure. Not a declared bound set to the wrong value.
- `holistic/overclaimed-guarantee`: prose states a guarantee, scope or effect wider than the mechanism behind it establishes, so it holds for the case in front of the writer and fails for a sibling case the same sentence covers. Not a sentence that disagrees with the mechanism outright, which is an uncoupled restatement.
- `holistic/incomplete-enumeration`: prose enumerates a set and presents the list as the whole of it while the set carries members it omits. Not a bare count disagreeing with the set, which is a stale figure.
- `holistic/repeated-round-trip`: one value is fetched, parsed or derived once per element or per call site where one batched call returns the same result. Not work with no ceiling at all (an unbounded invocation), and not a data query multiplied across a rendered collection (an n-plus-one).

Six neighbour pairs drift under judgement, so each boundary is decided once here:

A check that cannot fail is a hollow assertion; a sentence a reader would act wrongly on is an uncoupled restatement.

A bare count or cardinality is a stale figure; any other disagreeing claim is an uncoupled restatement.

A discarded exit status is a swallowed error; an element that never entered the scanned set is a fail-open discovery.

A pointer is a dangling reference when its target is absent under every name; it is an uncoupled restatement when the target exists and the pointer names or describes it wrongly.

A set missing a member is a fail-open discovery; a set gathered from the wrong root, base or repository is an ambient-context resolution.

A sentence presenting a subset as the whole set is an incomplete enumeration; any other sentence claiming more than its mechanism establishes is an overclaimed guarantee.
