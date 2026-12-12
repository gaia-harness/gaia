---
type: concept
status: active
created: 2026-12-12
updated: 2026-12-12
tags: [concept, security, audit, claude]
---

# Machinery Threat Model

Who GAIA's own machinery defends against, and so which failures a review, a fix or a test of that machinery must handle. Machinery is guarded against mistakes, not adversaries.

## What counts as machinery

GAIA's harness: its hooks, scripts, CLI, audit driver, gates and configuration under `.claude/`, `.gaia/` and `.githooks/`, in GAIA's repository and in an adopter's. Its entry points are Claude and the trusted people it acts for; CI that runs it on outside content is covered under `## Still adversarial`.

Code that reads content from outside the repository is not machinery for this page, whatever its path: see `## Still adversarial`.

An adopter's own hooks and skills are not machinery: they keep the full review lens, like the rest of the adopter's code.

## Actors

- **The maintainer and the adopter** are trusted.
- **Claude is cooperative but fallible.** It writes wrong commands, misreads paths, drifts from instructions and runs on machines missing tools. It never crafts input to get past a guard.

## In scope

A machinery defect is real when it fails on one of these:

- A command Claude writes naturally, or by mistake.
- The common alternative a denied Claude reaches for: another tool for the same act (a denied Write retried as a redirect, `tee`, `cp` or `mv`), or another ordinary spelling of the same path.
- A real environment failure: a missing tool such as `jq`, the wrong working directory, a missing worktree, a fresh machine.
- Data loss: work, state or history destroyed.

## Out of scope

A failure that occurs only through one of these is not a defect:

- A deliberately crafted or obfuscated spelling.
- A padded or oversized payload.
- Fork, process or other resource exhaustion.
- A half-loaded library.
- Racing a check on purpose. Two trusted sessions running at once is ordinary, so data lost that way is in scope.
- Any other failure that needs an attacker.

## Still adversarial

Content from outside keeps the full adversarial treatment wherever the code that reads it lives: fork pull request content, GitHub event text, downloaded advisories, release tarballs, dependency content. So is a guard on the commands of a Claude that has read such content, such as an audit child reading a fork diff.

The adopter's application code, anything the adopter's users reach, keeps the full review lens. This page narrows nothing there.

## The test

A security or fail-open finding on machinery names a plausible path to the failure through Claude's mistakes, its common workaround forms or the environment. A finding that cannot name one is out of model and is dropped. The audit's review, its challenger and judge, and the security test writer apply this test.

<!-- gaia:maintainer-only:start -->
In GAIA's repository the harness triage threshold applies it too.
<!-- gaia:maintainer-only:end -->
