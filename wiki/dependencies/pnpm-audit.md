---
type: dependency
status: active
package: pnpm audit
role: dependency-cve-advisory
created: 2026-06-04
updated: 2026-12-10
tags: [dependency, security, quality]
---

# pnpm-audit

`pnpm audit --json` is the deterministic oracle for "known vulnerable dependencies": the live advisory DB answers for certain what an LLM cannot reliably recall. It surfaces high/critical advisories so the operator can decide.

## Conventions

- Run: `pnpm audit --json || true` (parse the JSON regardless of exit code; `pnpm audit` exits non-zero when advisories exist)
- `.gaia/scripts/check-updates.sh` and `/update-deps` (both through `gaia update-deps advisories`) read `.gaia/local/dep-audit-baseline.json` (see below).
- Runs pre-merge, through `gaia update-deps advisories`, as one of the specialist audit's advisory oracles ([[Audit Driver#The specialist bound]]), alongside `react-doctor` and `knip` in `.gaia/scripts/audit-frontend-oracles.sh`.
- Not part of the [[Quality Gate]] (pre-commit): it is a read-only review surface, not a commit gate.

## Noise scoping

Two filters keep the same unfixable transitive advisory from spamming every review:

1. **Severity threshold**: only `high` and `critical` advisories are candidates (drops the long tail of low/moderate transitive noise). Within-run dedup is free: the JSON is keyed by advisory ID.
2. **Baseline allowlist**: `.gaia/local/dep-audit-baseline.json` (machine-local, gitignored). Acknowledge an unfixable advisory by its ID and it is suppressed (count-only) on later reviews. While Dependabot alerts are readable, a baseline acknowledgment still drops an advisory only `pnpm audit` reports from the statusline security count, but not one an open alert backs; `/update-deps` converts it to an alert dismissal, which does:

   ```jsonc
   {"acknowledged": [{"id": 1098765, "module": "tough-cookie", "note": "why"}]}
   ```

   The audit only READS this file: acknowledging is an explicit operator action, never something the audit writes (writing it would turn the advisory into a self-managed suppression gate). Missing file ⇒ empty baseline ⇒ every high/critical advisory surfaces.

## Surfaces

No workflow GAIA renders into your project runs `pnpm audit` on a schedule or opens security PRs or issues. The `pnpm audit` surfaces are `/update-deps`'s override audit and its Security section (`wiki/decisions/pnpm.md`), the background advisory count behind the statusline, and this local, read-only advisory oracle in the specialist audit; none files a security PR or issue on its own. There is no CI blocking path.

## Acting on output

High/critical advisories surface in the oracle table a specialist or `--loop` audit writes to `oracles/results.md` in its audit folder, and an unattended one's summary comment counts them; never as Critical/Major/Minor findings. They are **advisory, not blocking**, like knip's and react-doctor's; they never block the audit's verdict or [[PR Merge Workflow]]. Per surfaced advisory, the fix path is one of:

1. **Bump**: a `patched_versions` range exists; update the dependency to a patched version.
2. **Override**: no patched range and the advisory is transitive; pin a safe version via an `overrides` entry in `pnpm-workspace.yaml`. Apply it with `pnpm dedupe`, not `pnpm install`, which does not re-resolve an overrides-only change; see [[pnpm-overrides]].
3. **Accept**: unfixable for now. An advisory GAIA itself accepts for every project ships as an `auditConfig.ignoreGhsas` entry in `pnpm-workspace.yaml`, commented with why it is safe and what ends it. `pnpm audit` drops it itself, and `gaia update-deps advisories` drops a Dependabot alert on it, so neither the statusline security count nor `/update-deps` raises it. For your own acceptances: when alerts are readable, acceptance is a dismissal of the Dependabot alert, made by `/update-deps` after you confirm it; otherwise it is an entry for the advisory `id` in `.gaia/local/dep-audit-baseline.json`, which suppresses it (count-only) on later reviews.

See [[Audit Driver]], [[PR Merge Workflow]], [[Quality Gate]], [[pnpm-overrides]].
