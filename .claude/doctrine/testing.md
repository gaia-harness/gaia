# Testing doctrine

Contents: Scope; What to test; Layers; Guards and security rows; Committed tests and generators.

## Scope

This file owns which test to write and at which layer. Every reviewer, evaluator and fixer follows it, and every other source except the stack files below states only how to write a test at a layer, plus a pointer here. The reasons behind these rules live in `wiki/decisions/Test Layering.md`, `wiki/decisions/Testing Trophy Doctrine.md` and `wiki/decisions/Stories as Tests.md`.

The rules here hold for every stack. Before you place, write or judge a test, also read the stack file for the code it covers:

- `.claude/doctrine/testing-react.md`: the web package, `apps/web/`.
- `.claude/doctrine/testing-shell.md`: shell scripts and hooks.
<!-- gaia:maintainer-only:start -->
- `.gaia/cli/`: GAIA's own CLI. This bullet stands in for its stack file: the one layer, and so the default, is the CLI test, a Vitest suite driving a module or command through its public interface, and every `.test.ts` file under `.gaia/cli/` is on it.
<!-- gaia:maintainer-only:end -->

## What to test

**Stated requirement.** A stated requirement is a statement in the issue or request the work answers, such as a success criterion, a scope boundary or an answered clarification, or an audit directive. A scope boundary or audit directive that directs the builder rather than stating what the app does (ask before adding a dependency, never add a database, rename an env var in every file that names it) names no behavior to test.

- Test stated requirements only.
- Assert behavior through public interfaces, never implementation details: a test that a behavior-preserving refactor breaks is coupled to the implementation.
- Never write a test for a corner case or an error path no stated requirement names. A usage error (a bad flag, a missing argument) is such an error path unless a calling script depends on its exit code or message. This limits the tests written, not the inputs the code handles.
- Give a bug fix one test that reproduces the bug. When the bug is in code that chooses between outcomes, make that test a case table of every combination of the conditions that decide the outcome, and write the rule down in it before changing the code: the outcome each combination must give. That rule is the stated requirement for every row, a combination nothing else names included. A row that exposes another wrong outcome in that code is part of the same bug, so fix it too. For a compound condition or an order-of-checks requirement, this table takes the place of the per-part and adjacent-pair cases below. For a transition, status or role rule, the table is the one below, with the cases named there.
- Write at most one test per user-observable behavior; a case table is one test. This is a cap, not a quota: the tests the rules below require still apply.
- Assert every case a multi-case requirement lists. Split a compound condition into one case per part (`an open, unlocked account`: a closed account, a locked account). Split an order-of-checks requirement into one case per adjacent pair of checks, with an input that passes every earlier check, fails both checks of the pair, and asserts the earlier one refused.
- Give every transition, status or role rule exactly one case table holding every case, at the layer the layer rule picks. A test of that rule at another layer holds one case per outcome to prove the wiring; a case another requirement states goes into the table as a case citing that requirement, never into a second wiring case of the same outcome. Each wiring case takes an input clear of every boundary and exception the table cases, unless only a boundary or exception case produces its outcome. A case belongs to the rule whose input it varies, whichever requirement states it and whatever effect it names (an alert shown, a button hidden). A rule stated as sets (the roles or relationships that take each action, the statuses each action leaves from) has one case per action and each role or relationship, inside its set or out, and one per action and each status, inside its from-statuses or out, so a terminal status is a case for every action. Each role or relationship case takes a status inside the action's from-statuses, and each status case a role or relationship inside its set, so each case refuses or allows on its own dimension alone. Every role or relationship that takes an action runs at least one case at each status. A table holding one example per requirement that states the rule samples it. A case table names each case it holds by its values (each role or relationship and status, each input), never by class (`every role`) or by sample (`including an unknown tool`).
- Assert a role, accessible name, exact wording or attribute a stated requirement gives as that stated literal (`A New user link`: role link, name `New user`; `a Quantity field named qty`: an input named `qty`). One existing or planned test satisfies it at any layer; one story or route test may hold all of a page's stated literals, a loader-data heading's route test aside (`.claude/doctrine/testing-react.md`, `## Served HTML`).
- Never assert through an import of the app's own string: it proves only that the app agrees with itself.
- Test several callers that map an upstream failure through one shared helper once, at the mapping, unless a caller maps differently. This never applies to a guard (`## Guards and security rows`).
- Test a stated mapping from a value the app reads (an API field, a stored or query value) to what the user sees (a stored `status: 2` shown as `Shipped`) with one case per value, at the layer the layer rule picks for the code that maps it: the route test of a loader or action that maps it, the unit test of a helper that meets the unit-test conditions, or, when a component maps it, itself or through a small helper it calls, one story per value given the raw value. A story given the mapped props never runs the mapping.
- Never test what the type checker or lint already proves.
- Never write a test of a test double (a mock, fixture, Given builder or test-fixture wiring) once another app test, existing or planned, exercises that path. Judge by what the test can catch, not the code it calls: a test whose only catch beyond that app test is app code disagreeing with a double (that a client reaches its mock handlers, that the mocks share the app's base URL, what a seed holds) tests that double.
- Give a behavior only a real backend shows (data surviving a restart, a database reset, a production start against a real store) no test; name it as adopter-owned end-to-end work.

**Hollow test.** A hollow test is an untested requirement. A test is hollow when it has:

- an assertion that cannot fail, including a guard test that never drives the guard into its failing state;
- an assertion through an import of the app's own string;
- a test of a test double instead of the app;
- an assertion inside a play function.

A skipped, todo, fixme or conditionally skipped test, or one with an empty body, is no test.

## Layers

**Layer.** Every test has exactly one layer.

**The layer rule.** Place each test on the layer the stack file assigns to what it asserts. A harness guard with no user-facing page is tested where its caller sees it. Every other source that places a test points to this rule.

**Unit-test conditions.** Write a unit test only when both hold:

1. The integration layer cannot cover its cases cheaply.
2. The logic is important (a wrong result corrupts data, breaks auth or a trust boundary, mishandles untrusted input, or computes money, dates or other values users rely on) or likely to fail (parsing, normalization, edge-heavy rules, concurrency).

Formatting helpers, small array, string and object utilities, and thin wrappers meet neither; they get their coverage from the tests that use them.

**Stack file.** Each stack has one `.claude/doctrine/testing-<stack>.md`. It declares:

- the stack's layers, with what each one asserts;
- its default layer, the home for behavior;
- which layer a test file is on, by its path.

It also holds the placement rules only that stack has, and how to write a test at each layer. Before the first test in a stack that has no file, write one and add it to the list in `## Scope`.

## Guards and security rows

**Guard.** A guard is code that refuses: an access check, a refusal, a validation or a gate.

- Drive every guard into its failing state with a test that asserts the refusal. A test that only watches a guard pass cannot tell a working guard from an inert one.
- Never commit a mutant or red twin (a test that runs a guard or the suite's checker against a mutated copy only to prove it can go red): it is a test-of-test. Prove the suite can fail by mutating, then restoring or discarding the mutant; the committed test is the guard's real deny case.
<!-- gaia:maintainer-only:start -->
- In a bats suite, tag that deny case per `.claude/rules/bats-assertions.md`, ``## Mark a guard's real deny case with `# bats test_tags=protected` ``.
<!-- gaia:maintainer-only:end -->
- Test a guard in the change that delivers it. One test may cover several guards of one security kind.
- A browser test never stands in for a guard's lower-layer test, and never counts as the covering sibling of the only lower-layer test driving a guard.

**Anonymous write.** Prove that an authenticated write action refuses an anonymous request, with no side effect, by a route test calling the action with an anonymous `Request`.

**Protected read.** Prove that a loader returning protected data gives an anonymous request none of it, by a route test. A guard on a parent loader protecting a child's read also needs a real-server `.data` request naming only the child route, asserting the child's data is absent.

**Served check.** Give each guarded route module one real-server check, with redirects off, asserting only the served status and any `Location` header, never page content a route test shows. The parent-loader `.data` request is the one served check that asserts on the body.

**Shared guard.** Test a guard written once (middleware, a shared guard applied above the route) once at the guard, plus one served check. For middleware, the test at the guard is a route test that runs the real middleware chain, and without one the served check alone; never a test, at any layer, that hand-calls the middleware function; a new case for that guard extends the row that runs the real chain. Give a module its own refusal test only when its own code wires the guard, so removing that wiring leaves the module unguarded.

**Middleware guard.** A route test that runs the real middleware chain proves a middleware guard; a route test that hand-calls a context provider does not, and without the chain the guard needs a real-server check. An authorization outcome an upstream API owns is proven by no GAIA layer, since a mock handler answers as the test wrote it. The app's own response to an upstream refusal (no session created, the error shown) is still an access row; only the upstream's verdict itself is unprovable.

**Later-request rule.** Test a rule that takes effect on a later request (a role change, a deactivation, a sign-out ending a token) with a before-and-after read in one session, at the layer the layer rule picks for the rule.

**Forged value.** For a signed or encrypted value the app issues (a cookie, a session, a token), send a forged or edited one and assert the refusal. For a server-owned field the server must ignore (an owner or author), submit a forged value and assert the server ignored it. For a destination the server sends the user or a request to (a redirect target, a callback URL), send one outside its allowed destinations and assert it is refused or replaced with an allowed destination.

**Absence requirement.** For a value that must never be exposed, sent, stored or rendered, every change that adds a way for it to reach the forbidden surface tests its absence on that surface while the value is present upstream. Served HTML, a cookie or the session is a real-server check; returned data, an outgoing request or any other write is a route test.

A failing security test is fixed in the code, never weakened. The security writer (`.claude/agents/security-test-writer.md`) writes it from the stated rule, never from the code, and only the maintainer rules a security test wrong or retires one.

## Committed tests and generators

**Committed test.** Every committed test follows this file. The vendored playwright-cli test-generation guide does not apply to committed tests; it serves exploration and debugging only.
