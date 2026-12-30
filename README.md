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

## Quick Start

```bash
npx create-gaia@latest my-app
```

This creates the project, installs it, and opens Claude Code to finish the setup with you. The [setup walkthrough](https://docs.gaiaharness.com/getting-started/gaia-init/) covers each step.

> [!NOTE]
> Don't clone or fork this repository to start a project. A clone keeps GAIA's own branding and release tooling, pointed at the wrong repo.

### Requirements

- **[Claude Code](https://code.claude.com/)** 2.1.334 or later (`claude update`)
- **[Node.js](https://nodejs.org/)** 24.15.0 or later, or 26 or later
- **[GitHub CLI](https://cli.github.com/)**, logged in with `gh auth login`
- **git** 2.40 or later, and **[jq](https://jqlang.org/)** 1.6 or later
- **macOS or Linux.** On Windows, run inside [WSL2](https://learn.microsoft.com/en-us/windows/wsl/install). Native Windows is not tested.

**Upgrading from 1.6.1?** Follow the first line of the [v2.0.0 release](https://github.com/gaia-harness/gaia/releases/tag/v2.0.0).

## What GAIA Does

- **[Checks every commit](https://docs.gaiaharness.com/workflow/git-conventions/#native-git-hooks)** with type checks, over 1,200 lint rules, and the affected tests.
- **[Audits code before it merges](https://docs.gaiaharness.com/workflow/code-audit-team/)**, comparing the change with what you asked for and fixing the serious problems it finds.
- **[Stops risky actions](https://docs.gaiaharness.com/reference/hooks/)**, such as reading secrets, force-pushing `main`, or deleting your home folder.
- **[Keeps a project wiki](https://docs.gaiaharness.com/maintenance/wiki/)**, so Claude looks up how your project works instead of working it out again.
- **[Tracks tech debt](https://docs.gaiaharness.com/workflow/tech-debt/)** as GitHub issues when Claude finds a problem outside the change at hand.
- **[Keeps the project current](https://docs.gaiaharness.com/maintenance/)**, with commands for dependencies, security advisories, and GAIA itself.

## Working With It

Describe what you want, such as _"Add a zip-code field to the address form with validation."_ GAIA takes it from the first edit to a merged pull request.

The commands you will meet first are `/gaia-debt`, which fixes tracked tech debt, and `/update-deps`, which updates your packages. The docs show [when to use each command](https://docs.gaiaharness.com/workflow/#when-to-reach-for-a-command).

## Tech Stack

React Router 8, TypeScript, Tailwind, and shadcn/ui, tested with Storybook, Vitest, and Playwright. See [the full stack](https://docs.gaiaharness.com/getting-started/project-layout/#the-frontend-stack).

## Learn More

- [gaiaharness.com](https://gaiaharness.com/) explains why GAIA exists and what it solves.
- [The docs](https://docs.gaiaharness.com/) cover everything in detail.
- [Workflow overview](https://docs.gaiaharness.com/workflow/) follows a task from prompt to merge.
- [Project layout](https://docs.gaiaharness.com/getting-started/project-layout/) shows what is where.

## Feedback

Send questions, ideas, and reports of what worked and what didn't to the [Feedback discussions](https://github.com/gaia-harness/gaia/discussions/categories/feedback), GAIA's one community channel.
