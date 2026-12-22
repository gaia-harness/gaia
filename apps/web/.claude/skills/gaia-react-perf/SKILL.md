---
name: gaia-react-perf
description: 'Measures which React components re-render on one interaction, and why. Use it before answering any question about re-renders, wasted renders or render cost ("profile renders", "why is X re-rendering"), and before recommending a memo fix: the React Compiler makes answers from reading the code unreliable. Not for a vague "feels slow" or "optimize my app".'
---

Profile this interaction: `$ARGUMENTS`

It must be one interaction on one page, such as a button click. If none is named, ask for one. A navigation or "the whole app" re-renders everything and hides the cause: ask for something narrower.

1. Write a temporary spec, `apps/web/.playwright/e2e/react-perf-drive.spec.ts`: `installRenderCapture(page, {isStrictModeDisabled: true})`, open the page, `hydration(page)`, do the interaction, wait for its result, then print `rawPath` from `collectRenderDump(page, {isRunDirectoryKept: true})`. The helpers are in `apps/web/.playwright/react-perf/capture.ts` and `apps/web/.playwright/utils.ts`.
2. Run it: `pnpm -C apps/web exec playwright test react-perf-drive`.
3. Run `./.gaia/cli/gaia react-perf reduce <rawPath>` and read only its output, never the raw file.
4. Find the file that renders each finding's component and lint it: `pnpm -C apps/web exec eslint <file>`. A `react-hooks` error means the React Compiler skipped that component, so every object and function it creates is new on each render. That error is the root cause.
5. Read the source and report the component, its unstable inputs, its `maxTotalTime`, the cause and the fix.
   - Fix the `react-hooks` error first. Also move a value that never changes to a module constant.
   - An input whose contents really changed is a correct render, not a problem.
   - A finding under the 16 ms frame budget is rarely worth fixing. Say so.
   - `reactDoctorRule` names a cause. It is not a lint rule.
6. Delete the spec. Do not apply the fix until the user asks. After a fix, profile again: a fixed component is gone from the findings.
