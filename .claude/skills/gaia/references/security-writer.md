# Security writer

Contents: When it runs; The step; What it never does.

This page owns the security-writer step of the audit loop: the separate agent that writes the tests of security and permission behaviors (access, forgery, secrets), so a test cannot mirror the code's mistake. The audit loop unit runs it (`.claude/agents/audit-loop-unit.md`). The judgment is `.claude/agents/security-test-writer.md`; which test a guard needs lives in `.claude/doctrine/testing.md` (`## Guards and security rows`).

## When it runs

When an audit fix adds or changes a security behavior, the fixer names it in its result's `security_behaviors` field. After a verifier pass and before the round's gate, the loop unit runs the step below once for each entry. Scratch files live in the session's scratchpad directory.

## The step

1. **Dispatch.** Pre-clear the report path in the scratchpad with `rm -f`, then dispatch one `Agent(subagent_type: "security-test-writer")`. The prompt names the report path and says the file is JSON, carries the working root, and hands it the entry's stated rule and its kind. A forgery entry on a story test takes a `Sibling: <file> › <title>` line when a route or real-server forgery test of the same behavior exists. Wait for the agent to finish, then classify the report:

   ```bash
   bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <report> --expect-count 1
   ```

   On a no-op, re-dispatch once against the re-cleared path. A second consecutive no-op goes to step 4.

2. **Run the test.** Run each `written` test with its runner: a `.bats` file through `pnpm test:shell <file> < /dev/null`, a Vitest file through `pnpm -C <package> test --run <path>`, a Playwright file through `pnpm -C <package> exec playwright test <path>`. A written test whose file is absent counts as a `cannot_write` entry.

3. **Fix the code, never the test.** A failing security test goes once to the round's fixer, the code owner, with `A security test written for this fix's code fails. Fix the code, never the test; the test is not yours to edit. The failing tests:` and the output. Re-run the test.

4. **Stop.** A second failure, a `cannot_write` entry, or a second consecutive no-op stops the unit `needs-human`, naming the entry and the reason (`test fails after one code fix`, `cannot write test`, `no report`). There is no inline fallback: a security test is never written by the code's own author.

5. **Pass.** On a pass the round goes on to its gate, which stages the test with the round's delta.

## What it never does

- The writer never edits code.
- Nobody weakens a security test, and the round's fixer never writes one.
