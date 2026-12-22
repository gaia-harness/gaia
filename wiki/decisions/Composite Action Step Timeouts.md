---
type: decision
status: active
priority: 3
date: 2026-09-07
created: 2026-09-07
updated: 2026-10-28
tags: [decision, ci, github-actions]
---

# Decision: Composite Action Step Timeouts

Most workflows that provision Node route through the shared composite action `.github/actions/gaia-setup-node`; the action's own docblock names the callers deliberately left out and why. The composite's own inner steps carry no cap and cannot, because a composite action's steps take no `timeout-minutes` at all, so a step-level time cap on a stalled Node tarball download has to sit on the caller. The one bound the composite does carry is not a time cap: its `pnpm/action-setup` step sets `npm_config_fetch_timeout` to `60000` in step env, which bounds each registry request of the pnpm bootstrap, and `forensics-triage.yml` sets the same value on its own `pnpm/action-setup` step.

## Rule

A Node-provisioning step, whether it `uses:` the composite or calls `actions/setup-node` directly, is bounded by its owning job's `timeout-minutes`. A stalled fetch runs until that cap fires, and the job reds with a generic job-timeout message rather than one naming the install. The job cap keeps every run bounded and loud; a step-level cap would buy only the name of the step that stalled.

A workflow may still give a provisioning step its own cap, set strictly under its job's so it fires first and names the install. That is a per-workflow choice, not a rule, and no check enforces it.

`tests.yml` and `chromatic.yml` are shipped, adopter-facing workflows that give their install no step-level cap, only the job cap and the composite's per-attempt bound, so an adopter whose install is larger than the measured baseline may need to raise that job's cap.

## Provisioning attribution vs. recovery

GAIA declines to replace `pnpm/action-setup` with hand-rolled provisioning, which a per-attempt timeout could otherwise bound below the caller's cap. The one recorded stall degraded at least six provisioning legs across two concurrent runs over roughly seven and a half minutes, a sustained condition that a second attempt starting fifteen to sixty seconds later re-enters rather than escapes. Two of the degraded legs cleared at exactly sixty-one seconds, so a bound sized near sixty seconds would have aborted those attempts rather than rescued them. A bounded retry therefore buys **attribution**, which step is named when the lane reds, not **recovery**: a sustained stall still consumes the caller's whole budget at every surface GAIA provisions pnpm.

The install step carries a third instrument: a wall-clock bound per attempt. The composite runs each `pnpm install` through `.github/actions/gaia-setup-node/bounded-install.sh`, whose header says why pnpm's own fetch timeout cannot bound a registry response that keeps trickling in. An attempt the bound ends is retried once, because a fresh attempt opens new connections; a failure of any other kind fails at once with no retry, and two ended attempts fail the step with a message naming the bound. The `install-attempt-seconds` input sets the bound for the composite's installs, and the workflows that install without the composite (the root-only install in `pr-conventions.yml`, the audit CI commitlint leg, the forensics quality gate) call the helper directly. This retry covers the dependency install only; the `pnpm/action-setup` bootstrap is still bounded by the per-fetch value below.

The per-fetch bound is a different instrument. npm waits 300000 ms for a registry response by default, so one hung tarball fetch in the bootstrap's `npm ci` costs five minutes before npm's own retry runs; `60000` ms, pnpm's own default, hands a hung fetch to that retry in one minute. It bounds one request's wait for a response and any idle gap mid-download, not a provisioning leg, so it neither retries a failed install nor cuts off a download that is slow but still receiving bytes. A download that goes idle mid-body fails with `EIDLETIMEOUT` rather than retrying, so that mode reds in one minute instead of five. In `forensics-triage.yml` the bound also keeps npm's default from equalling that step's five-minute cap, which would red the step before npm retried.

Wherever provisioning newly routes through the composite, that routing reaches an already-installed adopter's own CI through `/update-gaia` as a `shared` file merge (a drifted copy is three-way merged and judged).

This decision reopens on either a second recorded stall event, or a base rate established from raw job logs. Absence of recorded stalls is not a measured base rate: zero events across the unbiased sample bounds the per-run rate no tighter than roughly thirteen percent.

<!-- gaia:maintainer-only:start -->
## Pairs with

- [[Sharded CI Test Matrix]]: a different, job-level `timeout-minutes` cap on the audit CI test jobs, unrelated to this composite-action bound.
<!-- gaia:maintainer-only:end -->
