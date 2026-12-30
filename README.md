# GAIA

<img src="./docs/assets/gaia-logo.svg" height="100" alt="GAIA"/>

[![Claude](https://img.shields.io/badge/Claude-D97757?logo=claude&logoColor=fff)](https://claude.com/claude-code)
[![Tests](https://img.shields.io/github/actions/workflow/status/gaia-harness/gaia/tests.yml?event=pull_request&label=tests)](https://github.com/gaia-harness/gaia/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/github/license/gaia-harness/gaia)](./LICENSE)
[![Node](https://img.shields.io/badge/node-24.15%2B%20%7C%2026%2B-brightgreen)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**Claude is raw power. [GAIA](https://gaiaharness.com/) is order and focus.**

A disciplined harness for Claude Code. It keeps the code Claude ships production-grade as your team grows.

- **Claude can't commit** code that fails lint, type checks, or the tests it affects, and can't skip those checks.
- **Claude can't merge** a source change until an audit clears it.
- **The React frontend is ready.** You build the rest of your app on top, with any backend.

**[Quick Start](#quick-start) · [What Breaks Claude](#what-breaks-claude-on-real-projects) · [Trust](#how-gaia-makes-claude-trustworthy) · [Token Economics](#how-gaia-keeps-claude-token-efficient) · [Tech Debt](#how-gaia-keeps-tech-debt-from-compounding) · [Tech Stack](#tech-stack) · [Claude Workflow](#claude-workflow) · [Feedback](#feedback) · [Docs](https://docs.gaiaharness.com/)**

## Who It's For

- Engineering teams whose AI output is outpacing their review process
- Engineering leads standardizing how Claude works across the org
- Teams that want production-grade defaults from the first commit
- Individuals building apps with Claude

## Quick Start

```bash
npx create-gaia@latest my-app
```

This creates the project, installs it, and opens Claude Code to finish the setup with you. Claude asks a few questions, such as your app's title and languages, then offers to connect the project to GitHub. The [setup walkthrough](https://docs.gaiaharness.com/getting-started/gaia-init/) covers each step.

> [!NOTE]
> Don't clone or fork this repository to start a project. A clone keeps GAIA's own branding and release tooling, pointed at the wrong repo.

### Requirements

- **[Claude Code](https://code.claude.com/)** 2.1.334 or later (`claude update`)
- **[Node.js](https://nodejs.org/)** 24.15.0 or later, or 26 or later
- **[GitHub CLI](https://cli.github.com/)**, logged in with `gh auth login`
- **git** 2.40 or later, and **[jq](https://jqlang.org/)** 1.6 or later
- **macOS or Linux.** On Windows, run inside [WSL2](https://learn.microsoft.com/en-us/windows/wsl/install). Native Windows is not tested.

### Upgrading from 1.6.1

Open Claude Code in the 1.6.1 project. Ask it to fetch, verify, and follow the bundled 2.0.0 migration note, as the first line of the [v2.0.0 release](https://github.com/gaia-harness/gaia/releases/tag/v2.0.0) describes.

## What Breaks Claude on Real Projects

Most setups treat Claude as a tool you hold. They add a `CLAUDE.md` and hope the model works out the rest. GAIA treats Claude as an engineer you _manage_, which means solving three problems.

- **Trust.** Without enforced conventions, any model drifts toward the average of its training data instead of your standards.
- **Token economics.** Instructions pile up, repeat, and contradict each other, and every session pays for them.
- **Compounding tech debt.** Dependencies age, dead code collects, and documentation drifts from the code while you ship features.

## How GAIA Makes Claude Trustworthy

Rules and skills show Claude how your project does things. Hooks and gates enforce what must always hold, whatever Claude decides.

### Checks on every commit

Git hooks run type checks, lint, and the affected tests before a commit lands. Over 1,200 lint rules cover style, correctness, complexity, and accessibility. Commit messages follow Conventional Commits.

Before a code change merges, the full [Quality Gate](https://docs.gaiaharness.com/workflow/code-audit-team/#quality-gate) also covers end-to-end tests, a dev-server check, and the production build.

### Audit before every merge

GAIA reviews each pull request before Claude can merge it. [The audit](https://docs.gaiaharness.com/workflow/code-audit-team/):

- **Checks the change against what you asked for**, not only for bugs.
- **Fixes the serious problems it finds**, then reviews its own fixes.
- **Stops and asks you** when a serious problem is still open.

It runs on your machine. A pull request with no code to audit, such as a dependency bump, gets a lighter review.

### Guardrails

[Hooks](https://docs.gaiaharness.com/reference/hooks/) stop Claude from risky actions, and Claude takes the safe route instead. They cover:

- Reading `.env` files, keys, and credentials, or writing secrets into the repo
- Committing to `main` or force-pushing it
- Destructive deletes, such as `rm -rf` on your home folder or `.git`
- Changing the lint config or Claude's settings without your approval

## How GAIA Keeps Claude Token-Efficient

- **Rules load when they apply.** Most rules stay out of the session until Claude works on a file they cover.
- **A wiki remembers the project.** Architecture, decisions, and patterns live in `wiki/`, committed and shared with your team. Claude opens the one page it needs instead of working it out again.
- **Scripts do the counting and checking.** Only the short result reaches Claude.

See [how many tokens GAIA uses](https://docs.gaiaharness.com/models-and-context/token-efficiency/).

## How GAIA Keeps Tech Debt From Compounding

- **Problems found along the way are kept.** When Claude finds a real problem outside the change at hand, GAIA tracks it as a [GitHub issue](https://docs.gaiaharness.com/workflow/tech-debt/).
- **Dead code stops at the push.** [Knip](https://knip.dev/) catches unused files, exports, and dependencies in the web app.
- **The statusline says what is due**, such as outdated packages, security advisories, or a wiki that trails the code. Each has a [command](#commands).

## Tech Stack

GAIA [configures all of it](https://docs.gaiaharness.com/getting-started/project-layout/#the-frontend-stack) for you.

| Area         | What you get                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App          | [React Router 8](https://reactrouter.com/) with server rendering, and [TypeScript](https://www.typescriptlang.org/) in strict mode                                                    |
| UI           | [Tailwind](https://tailwindcss.com/), [shadcn/ui](https://ui.shadcn.com/) on [Base UI](https://base-ui.com/), [lucide-react](https://lucide.dev/) icons, dark mode, and toasts        |
| Forms        | [Conform](https://conform.guide/) and [Zod](https://zod.dev/)                                                                                                                         |
| Languages    | [remix-i18next](https://github.com/sergiodxa/remix-i18next), with working examples                                                                                                    |
| Tests        | [Storybook](https://storybook.js.org/) stories run by [Vitest](https://vitest.dev/) in a real browser with accessibility checks, and [Playwright](https://playwright.dev/) end to end |
| Visual tests | [Chromatic](https://www.chromatic.com/), in light and dark mode                                                                                                                       |
| API mocks    | [MSW](https://mswjs.io/), shared by tests and Storybook                                                                                                                               |
| Code quality | [ESLint](https://eslint.org/), [Stylelint](https://stylelint.io/), [Prettier](https://prettier.io/), and [commitlint](https://commitlint.js.org/)                                     |

GAIA doesn't pick a host or a backend. Ask Claude to [set up deployment](https://docs.gaiaharness.com/getting-started/deployment/) for yours.

### Repository layout

- **The root** holds the harness, in `.claude/`, `.gaia/`, `.githooks/`, `.github/`, and `wiki/`. Start Claude here for audits, merges, and GAIA's commands.
- **`apps/web/`** holds the React app. You can also start Claude here for frontend work.

## Claude Workflow

You describe what you want, and GAIA carries it from the first edit to a merged pull request. Try:

- _"Add a new route for settings."_
- _"Add German as a supported language."_
- _"Add a zip-code field to the address form with validation."_
- _"How does dark mode work here?"_

The [workflow overview](https://docs.gaiaharness.com/workflow/) shows each step.

### Commands

You don't need these day to day. The statusline suggests most of them when they have work to do.

| Command                                                                          | What it does                                                                                   |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`/gaia-debt`](https://docs.gaiaharness.com/workflow/debt/)                      | Fixes the tech-debt backlog, most severe first                                                 |
| [`/gaia-next`](https://docs.gaiaharness.com/workflow/autonomy/#run-it-in-a-loop) | Runs the next open job. A bare `/loop` repeats it until none are left                          |
| [`/update-deps`](https://docs.gaiaharness.com/maintenance/update-deps/)          | Resolves security advisories and updates packages, with the code changes a major version needs |
| [`/update-gaia`](https://docs.gaiaharness.com/maintenance/update-gaia/)          | Brings in the latest GAIA release and keeps your customizations                                |
| [`/gaia-wiki`](https://docs.gaiaharness.com/maintenance/wiki/)                   | Brings the wiki up to date with the code and cleans it up                                      |
| [`/gaia-cleanse`](https://docs.gaiaharness.com/maintenance/cleanse/)             | Removes stale, repeated, or contradictory text from Claude's memory and rules                  |
| [`/gaia-codify`](https://docs.gaiaharness.com/maintenance/codify/)               | Turns a recurring audit finding into a check, a skill, or a rule                               |
| [`/gaia-residue`](https://docs.gaiaharness.com/maintenance/residue/)             | Sorts the findings audits left unfixed                                                         |
| [`/gaia-fitness`](https://docs.gaiaharness.com/maintenance/fitness/)             | Grades your Claude setup from F to A+ and offers fixes                                         |
| [`/gaia-react-perf`](https://docs.gaiaharness.com/skills/react-performance/)     | Finds why a component re-renders when it shouldn't                                             |
| [`/gaia-forensics`](https://docs.gaiaharness.com/maintenance/forensics/)         | Turns a GAIA command or hook that went wrong into a bug report                                 |

### Rules, Hooks, Skills

Everything is plain files in `.claude/` and `apps/web/.claude/`. Ask Claude to explain, change, or add to any of them. The docs list every [rule](https://docs.gaiaharness.com/reference/rules/), [hook](https://docs.gaiaharness.com/reference/hooks/), and [skill](https://docs.gaiaharness.com/skills/).

## Feedback

Send questions, ideas, and reports of what worked and what didn't to the [Feedback discussions](https://github.com/gaia-harness/gaia/discussions/categories/feedback), GAIA's one community channel.
