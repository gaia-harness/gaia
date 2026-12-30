# GAIA

<img src="./docs/assets/gaia-logo.svg" height="100" alt="GAIA"/>

[![Claude](https://img.shields.io/badge/Claude-D97757?logo=claude&logoColor=fff)](https://claude.com/claude-code)
[![Tests](https://img.shields.io/github/actions/workflow/status/gaia-harness/gaia/tests.yml?event=pull_request&label=tests)](https://github.com/gaia-harness/gaia/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/github/license/gaia-harness/gaia)](./LICENSE)
[![Node](https://img.shields.io/badge/node-24.15%2B%20%7C%2026%2B-brightgreen)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**Claude is raw power. [GAIA](https://gaiaharness.com/) is order and focus.**

A disciplined harness for Claude Code. It keeps Claude-shipped code production-grade as your team scales. The React frontend is handled. You build the rest of your app on top. Claude can't commit code that fails lint, type checks or the unit tests it affects, can't skip those checks with `--no-verify`, and can't merge a source change until the audit clears it.

**[Quick Start](#quick-start) · [What Breaks Claude](#what-breaks-claude-on-real-projects) · [Trust](#how-gaia-makes-claude-trustworthy) · [Token Economics](#how-gaia-keeps-claude-token-efficient) · [Tech Debt](#how-gaia-keeps-tech-debt-from-compounding) · [Tech Stack](#tech-stack) · [Claude Workflow](#claude-workflow) · [Feedback](#feedback) · [History](#history)**

## Who It's For

- Engineering teams whose AI output is outpacing their review process
- Engineering leads standardizing how Claude works across the org
- Teams adopting AI-assisted development who want production-grade defaults from the first commit
- Individuals building apps with Claude

## Quick Start

```bash
npx create-gaia@latest my-app
```

One command. GAIA handles the rest, then `/gaia-init` finishes the last-mile setup (below).

> [!NOTE]
> Start projects with `npx create-gaia@latest my-app` rather than cloning or forking. The CLI sets up your project for you, strips the GAIA branding and release tooling, etc. A clone leaves all of that in place and pointed at the wrong repo.

**Requirements:** [Claude Code](https://code.claude.com/) 2.1.334 or later (`claude update`). [Node.js](https://nodejs.org/) 24.15.0 or later, or 26 or later ([nvm](https://github.com/nvm-sh/nvm) recommended). macOS or Linux; on Windows, run inside [WSL2](https://learn.microsoft.com/en-us/windows/wsl/install) (the hooks and CLI need bash and POSIX file paths, and native Windows isn't exercised in CI).

[Learn more about GAIA →](https://gaiaharness.com/)

### Then: `/gaia-init`

GAIA ships clean. `/gaia-init` does the last-mile setup:

- **Configures the project.** Title, package name, docs title, CODEOWNERS, localized site titles.
- **Installs dependencies.** Installs or updates pnpm with npm, runs `pnpm install`.
- **Configures i18n.** Prompts for your language set, scaffolds the matching language files, updates the component and Storybook wiring.
- **Installs the React Doctor skill.** GAIA's own skill for [React Doctor](https://github.com/millionco/react-doctor), pinned to a tested react-doctor version, installed first so it is ready in the same session.

When it finishes, it continues straight into `/setup-gaia` in the same Claude session, which installs [Playwright CLI](https://github.com/microsoft/playwright-cli) and the `typescript-lsp` plugin, provisions the GitHub repository (for a repo admin, branch protection with the `GAIA-Audit` required check and squash-only merges) and asks the per-machine sandbox and statusline choices; it ends without a restart, suggesting `/clear` to start your first feature with a fresh context. `/setup-gaia` runs only the steps a clone still owes, so any developer can re-run it safely.

You end up with a clean app shell and a fully-configured Claude workflow.

### Repository layout

GAIA is a monorepo. The harness (`.claude/`, `.gaia/`, `.githooks/`, `.github/`, `wiki/`) lives at the repo root and the React app lives in `apps/web/`. Launch Claude at the root for harness workflows (audits, merges, releases, `/gaia-*` commands); a launch inside `apps/web/` supports frontend work through commit. Upgrading a 1.6.1 project? Open Claude Code in the 1.6.1 project and ask it to fetch, verify and follow the bundled 2.0.0 migration note, as the first line of the [v2.0.0 release](https://github.com/gaia-harness/gaia/releases/tag/v2.0.0) describes.

## What Breaks Claude on Real Projects

Most setups treat Claude as a tool you hold: bolt a `CLAUDE.md` onto the root and hope the model figures out the rest. GAIA treats Claude as an engineer you _manage_. That shift exposes three failure modes the bolt-on approach papers over.

**Trust.** You can't manage an engineer you can't predict. Without enforceable conventions, Claude reverts to its training distribution: an average of every codebase on the internet, bad code and all. GAIA's codebase is what you actually want Claude matching, and the rules make sure it can't ship code that doesn't.

**Token economics.** Context bloat isn't just `CLAUDE.md` sprawl. Instructions get dropped into global memory, forgotten, and accumulate into redundancies and conflicts that compound every session. GAIA keeps token usage minimal by design.

**Compounding tech debt.** Dependencies fall behind, vulnerabilities sit unpatched, dead code piles up, and the wiki drifts from the code while you ship features. Left alone, the project rots in the background. GAIA runs maintenance continuously so it doesn't.

## How GAIA Makes Claude Trustworthy

- **Coding principles, enforced.** GAIA keeps four coding principles current models still need, all its own: Simplicity First, Surgical Changes, Test What Matters, and Keep Code Clean.
- **Best practices baked in, debt blocked at the source.** Rules encode the conventions directly instead of hoping Claude infers them from whatever's already in the repo, and block debt-accumulating patterns from being written at all: untyped exports, untested components, hardcoded strings, a11y gaps.
- **Consistently clean code.** Over 1,200 lint rules, strict TypeScript, Prettier, and Knip enforce style, correctness, and dead-code detection across every file Claude touches, and every commit message follows Conventional Commits.
- **Bundled skills wired in for write-time quality.** `react-code`, `playwright-cli`, and `skeleton-loaders` load on demand when Claude's task matches them.
- **Audit before every merge.** `gaia audit run` reviews the pull request against a brief distilled from the session's prompts and the issues it closes, or from its description when those state no requirement, with an added checklist when the change touches shell, hook or GitHub workflow files. It fixes the Critical and Major findings the review raises, the non-security Minors on the pull request's own lines except those the review shows no user would notice, and any non-security Minor that breaks one of its stated requirements, tightens weak tests the pull request wrote when it has a fix round to do anyway, records the other Minors, runs the quality gate, reviews what its own fixes changed while it waits for CI (a defect that review finds which those fixes did not cause can be recorded without a proof or a park), and publishes one verdict. Findings are tiered **Critical**, **Major**, and **Minor**, and one that is rare and harmless is only listed, as a **Note**; a Critical or Major left open parks the pull request for a person, unless it is a security problem your main branch is proven to have already. A change to the audit's own machinery or other sensitive paths, or a review that leaves a Critical or Major unfixed or raises a security finding, is offered a deeper specialist audit, with a challenger for each serious finding and a separate reviewer that reads the whole pull request; a small change wholly inside the web app may take a lighter route without these. The merge blocks until the audit's verdict for the pull request's head is clean, except for a pull request with nothing in audit scope or a `chore(deps)` one that changes only dependency manifests. Runs locally.
- **Quality gate.** Typecheck, lint, unit and Storybook tests, Playwright E2E, a dev-server smoke test, and the production build must all pass. On a pull request that gets an audit, the first three run at each commit that can affect them, and the audit runs the rest before it can pass. Not "mostly clean." Actually clean.
- **Guardrails against destructive moves.** A read guard hook and the sandbox's filesystem deny list block reads of `.env` files, key and certificate files, credential-named files (TypeScript source excepted), and anything under a `secrets/` directory. A tool allow list scopes Bash and Edit surfaces. Pre-tool-use hooks reject dangerous commands at the source: destructive git on `main`, `eslint.config` edits, `rm -rf`, process kills by name or pattern, and writes to env/secret files. All in `.claude/hooks/`, wired through `.claude/settings.json`, whose permissions deny list also blocks edits to `pnpm-lock.yaml`; an edit to `.claude/settings.json` itself asks first.

## How GAIA Keeps Claude Token-Efficient

- **Rules scoped to activate only when needed.** Claude loads the ones that match what it's editing. Nothing else.
- **Tiers of memory, each scoped and self-maintaining.** Claude stops relearning the codebase every session:
  - **Wiki** (repo): architecture, modules, decisions, flows, concepts as focused, linked Markdown committed to git and shared across the team. Claude opens the one page it needs (_"How does dark mode wire through?"_) instead of preloading the whole manual. A statusline nudge flags when the wiki trails HEAD; a consolidate pass catches redundancy and contradiction as pages accumulate. `/gaia-wiki` runs sync, consolidate, and lint on demand, each step's heavy reading in a fresh subagent context, and lands them as one commit. Open `wiki/` in [Obsidian](https://obsidian.md) for graph view, backlinks, and search. GAIA owns `index.md`, which `/gaia-wiki` maintains.
  - **Agent memory** (per-agent): what a subagent you give persistent memory keeps between runs, inventoried by `/gaia-cleanse` with the rest.
  - **User memory** (global): your preferences, style, and defaults, carried across projects.
- **Periodic knowledge cleanse.** `/gaia-cleanse` sweeps memory and autoloaded files (`CLAUDE.md`, rules) for duplication with the wiki, contradictions with it, and stale content before they start costing tokens.

## How GAIA Keeps Tech Debt From Compounding

The quality gate keeps each commit clean and Knip keeps dead code out (see [Tech Stack](#tech-stack)). The rest runs over the life of the project:

- **`/update-deps`.** Dependency remediation: discovers every outdated package and open security advisory, audits version overrides, applies codemods and breaking-change migrations for major bumps, resolves conflicts between simultaneous upgrades, fixes advisories by the least invasive method that clears them (or dismisses the alert when you accept one), then runs the quality gate before reporting done. Dependabot only supplies the alerts.
- **`/update-gaia`.** Pulls the latest GAIA release into the project without clobbering your work: a three-way merge per file (your version, the release baseline, the new release) governed by ownership classes in `.gaia/manifest.json`, prompting only where your changes and GAIA's collide. Both updates surface as passive statusline indicators at session start.
- **`/gaia-debt`.** The pre-merge audit may discover tech-debt outside the scope of what it's reviewing. Rather than let it slip, GAIA logs it as a tracked issue, and `/gaia-debt` works through that backlog one item at a time, most important first, and offers an optional batch of small unrelated issues when two or more unrelated issues or groups fit at offer time. A statusline indicator shows how much is waiting.

## Tech Stack

Every piece of GAIA's [tech stack](https://gaiaharness.com/features/#stack) is pre-configured and wired into the Claude layer.

- **Over 1,200 lint rules** via ESLint, [Stylelint](https://stylelint.io/), and [commitlint](https://commitlint.js.org/) that catch the patterns Claude drifts into first: complexity creep, architectural shortcuts, mismatched filenames, broken CSS, inconsistent commit messages. [Prettier](https://prettier.io/) formats every file, and [Knip](https://knip.dev/) detects unused files, exports, and dependencies.
- **Pre-commit hooks** (native git hooks + [lint-staged](https://github.com/lint-staged/lint-staged)): typecheck, lint, and test before CI.
- **Testing** via [Vitest](https://vitest.dev) running [Storybook](https://storybook.js.org/) stories as component tests in headless Chromium (CSF Next `.test()` behaviors, with an axe check on every story; see [Stories as Tests](wiki/decisions/Stories%20as%20Tests.md)), [Playwright](https://playwright.dev/docs/intro) for E2E, and [Chromatic](https://chromatic.com/) for visual regression, with [MSW](https://mswjs.io/) seed data shared across them.
- **[Storybook](https://storybook.js.org/)** with React Router + i18n + dark mode + [MSW](https://mswjs.io/) integration.
- **Internationalization** via [remix-i18next](https://github.com/sergiodxa/remix-i18next) with working examples.
- **A shadcn/ui component layer** vendored into your project: the components are yours, token-themed, and axe-checked in light and dark.
- **Forms with validation** composed from those components using [Conform](https://conform.guide/) + [Zod](https://zod.dev/).
- **Dark mode end-to-end.** Cookie, CSS, and Storybook all in sync.
- **API mocking** with [Mock Service Worker](https://mswjs.io/) and [msw/data](https://github.com/mswjs/data): working handlers for tests and Storybook.
- **Toast notifications** with [remix-toast](https://remix.run/resources/remix-toast) and a shadcn/ui toast built on [Base UI](https://base-ui.com/).
- Built with [React Router 8](https://reactrouter.com/), [Tailwind](https://tailwindcss.com/), [shadcn/ui](https://ui.shadcn.com/) components, and [lucide-react](https://lucide.dev/) icons.

GAIA also wires agentic-design patterns into the project structure rather than the prompt, so they run the same way every session and every model variant: stop hooks, a blocking pre-merge audit, multi-agent review, a committed knowledge base, a filesystem deny list, and more. The [features page](https://gaiaharness.com/features/#agentic-design) walks through all twelve, grouped as workflow control, context engineering, and tooling and safety.

## Claude Workflow

GAIA ships a complete, opinionated Claude Code workflow. Everything is wired in `.claude/` and visible in the repo.

### Commands

<table>
<thead><tr><th nowrap>Command</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>/gaia-cleanse</code></td><td>Cleanse memory and autoloaded files (<code>CLAUDE.md</code>, rules) of duplication with the wiki, contradictions with it, and stale content. With <code>--cross-file</code>, replace an instruction stated in two or more files with a pointer to the file that owns it</td></tr>
<tr><td><code>/gaia-wiki</code></td><td>Run wiki maintenance as one commit and PR: sync new commits into wiki pages, consolidate redundant or superseded content, then lint for orphans, dead links, and drift and fix what it finds</td></tr>
<tr><td><code>/gaia-forensics</code></td><td>When a GAIA workflow misfires, capture a redacted, classified, filing-ready report in one run. Self-diagnoses user-config issues inline; probable bugs file to GAIA's GitHub with one prompt</td></tr>
<tr><td><code>/gaia-fitness</code></td><td>Grade the project's Claude integration with a deterministic linter (F to A+), then heal the files it owns, one file at a time on a yes</td></tr>
<tr><td><code>/gaia-react-perf</code></td><td>Diagnose React render performance. Drives a micro-interaction, captures real renders, and surfaces memo-defeating reference instability, then recommends a structural fix. Measure-only: it reports a ranked diagnosis, it never auto-fixes</td></tr>
<tr><td><code>/gaia-codify</code></td><td>Turn a recurring audit finding into the lowest-cost enforcement: a deterministic check, a skill, or a path-scoped rule. On your approval, a rule or enforcement edit is published as a pull request, and a check or skill is outlined for you to finish.</td></tr>
<tr><td><code>/gaia-debt</code></td><td>Work through the tech-debt backlog one item at a time, most important first, with an optional batch of small unrelated issues when two or more unrelated issues or groups fit at offer time. Tech-debt discovered by the pre-merge audit outside the scope of the change is tracked here rather than lost. Pass one or more issue numbers (optionally <code>#</code>-prefixed) to fix those specific issues instead of the interactive top-of-backlog flow; pass several to choose your own batch</td></tr>
<tr><td><code>/gaia-next</code></td><td>Run the next GAIA job: tend an open pull request, resume a stopped debt fix, or fix the top tech-debt issue. A bare <code>/loop</code> runs it job after job until no work remains, pausing when 5-hour or 7-day usage reaches its line (90% by default) until that window resets and ending with a prompt to continue in a fresh session when context runs heavy</td></tr>
<tr><td><code>/gaia-residue</code></td><td>Triage the keyed audit residue of merged pull requests: promote each entry to a tech-debt issue, dismiss it, or keep it. Never fixes anything</td></tr>
<tr><td><code>/update-deps</code></td><td>Dependency remediation: discover every outdated package and open security advisory, resolve advisories, audit version overrides, apply codemods and breaking-change migrations for major bumps, resolve conflicts between simultaneous upgrades, then run the quality gate</td></tr>
<tr><td><code>/update-gaia</code></td><td>Pull the latest GAIA release into the project without clobbering your work. Three-way merge per file (your version / release baseline / new release) governed by ownership classes in <code>.gaia/manifest.json</code>; prompts only where your changes and GAIA's collide</td></tr>
</tbody>
</table>

### Rules, Hooks, Skills

- **Path-scoped rules** cover React, testing, i18n, and accessibility. They live in `apps/web/.claude/rules/` (TypeScript and harness rules are in `.claude/rules/`); ask Claude about any of them.
- **Hooks** guard the quality gate and keep the wiki fresh. They live in `.claude/hooks/`.
- **Bundled skills** (`react-code`, `playwright-cli`, `skeleton-loaders`) autoload for matching tasks. Scaffolding skills (`new-component`, `new-hook`, `new-route`, `new-service`) fire on natural-language asks.

## Working in a GAIA Project

GAIA is driven through Claude. Ask for what you need.

**Build things:**

- _"Add a new route for settings."_ → triggers `/new-route`, applies routing + i18n + test rules.
- _"Add German as a supported language."_ → Claude walks the i18n setup.
- _"Add a zip-code field to the address form with validation."_ → Claude uses the form patterns from the wiki.

**Ask about the codebase:**

- _"How does dark mode wire through?"_ → Claude fetches the wiki page on demand.
- _"What state patterns do we use?"_ → one-page lookup, no context bloat.
- _"Explain the form-submit flow."_ → direct answer from the wiki.

**Test:** Ask Claude to run, add, or debug tests. Vitest, Storybook + Chromatic, and Playwright are wired up.

**Deploy:** GAIA isn't prescriptive about hosting. Ask Claude to set up deployment for your target (Vercel, Cloudflare, Fly, AWS, a bare Node host, a Docker container, anywhere React Router runs). Claude wires up the build, environment variables, and any CI/CD you need.

**Extend:** Rules, hooks, skills, and commands live in `.claude/`. Ask Claude to add, modify, or explain any of them.

## Feedback

Questions, ideas, and reports of what worked and what didn't go to the [Feedback discussions](https://github.com/gaia-harness/gaia/discussions/categories/feedback). It is GAIA's one community channel. When a GAIA workflow misfires, `/gaia-forensics` turns it into a filing-ready bug report.

## History

The GAIA Flash Framework was Flash's most popular framework. **Its killer feature was automation.** It collapsed repetitive Flash plumbing into a few declarative patterns so engineers could focus on the product, and was used on over 100,000 sites at every major digital agency worldwide.

GAIA carries that automation philosophy into the AI-native era. Where the original automated Flash boilerplate, the GAIA harness automates the Claude workflow (conventions, rules, hooks, gates, wiki) so you can ship features end-to-end without wiring the scaffolding every time.
