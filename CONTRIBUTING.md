# Contributing to GAIA

GAIA is opinionated. The conventions, rules, and hooks aren't suggestions. They're the product. Pull requests that fight the opinions will be redirected, not merged. Pull requests that sharpen them are welcome.

## Before you contribute

- Read the [README](./README.md). The whole thing.
- Install with `npx create-gaia@latest my-app` and walk through `/gaia-init` so you understand what a fresh project looks like.
- Run the quality gate locally per `wiki/decisions/Quality Gate.md`. All steps green, no warnings.
- Browse the wiki under `wiki/`. That's where the project's reasoning lives.

## Filing issues

**If the bug is a GAIA workflow misfire** (a hook, skill, command, scaffold, `/gaia-wiki`, the dev server, or the quality gate misbehaving), run `/gaia-forensics` instead of writing the report by hand. It snapshots your environment, classifies the failure against a known taxonomy, redacts secrets and machine paths, and for a probable bug offers to file the issue here for you. If it instead finds a config problem on your end, it gives you the fix and files nothing. It's read-only and saves the report locally first, so nothing leaves your machine without your confirmation.

For feature requests, docs gaps, or a bug you're filing by hand, a good issue:

- A short title that names the surface (rule, hook, skill, command, wiki page).
- A reproduction. What you ran, what you expected, what happened.
- GAIA version (from your project's `package.json`, or `git log -1` from a clone of `gaia-harness/gaia`).
- Node version, package manager, OS.

Issues that aren't bugs:

- Questions about how to use GAIA go to the docs site at [docs.gaiaharness.com](https://docs.gaiaharness.com/), or open a GitHub Discussion if enabled.
- Security issues go to security@gaiaharness.com. Do not file public issues for vulnerabilities.

## Contributing code

GAIA is maintainer-driven. Issues are maintainer roadmap tracking, not an open queue of up-for-grabs work. Most are entangled with in-progress effort that isn't visible from the issue text, so a clear-looking task is often already in motion. The highest-value ways to help right now are using GAIA on a real project, filing bug reports with reproductions, and feedback that sharpens the conventions.

If you do want to contribute code:

- Only issues explicitly labeled `help wanted` are open for outside PRs. No `help wanted` means the issue is maintainer-owned; assume work is already underway.
- Comment on the issue and wait to be assigned before you start. Do not open a PR against an issue you aren't assigned to.
- Unsolicited PRs, and PRs against issues you weren't assigned, are closed without review. That is not a judgment on the code; it usually means the change collides with effort you can't see.
- A `good first issue` label is an occasional, curated pointer for newcomers, not a standing invitation. The comment-and-be-assigned rule above still applies.

## Submitting pull requests

Read **Contributing code** above first; unassigned and unsolicited PRs are closed unreviewed, no matter how good the diff.

1. Fork. Branch from `main`. Name the branch `<type>/[<issue>-]<slug>` with a Conventional Commits type, lowercase kebab.
2. Commit subjects and the PR title follow Conventional Commits: `fix(scope): what`, `feat(scope): what`. A `commit-msg` hook enforces the subject locally (run `pnpm install` once so it can find commitlint), and the `PR Conventions` check enforces the PR title and branch name. The format is documented in [wiki/decisions/Naming Conventions.md](wiki/decisions/Naming%20Conventions.md).
3. The quality gate must pass locally before you push (steps in `wiki/decisions/Quality Gate.md`). Zero warnings allowed. This is the project's distinguishing stance, not a starting position to negotiate.
4. The Code Audit Team audit will run on your PR (see `wiki/concepts/PR Merge Workflow.md`). It dispatches the members your diff routes to, as that page's `Who audits` section describes. It blocks the merge until findings are resolved.
5. No `@ts-ignore`. An `eslint-disable` or `eslint-disable-next-line` is a last resort, acceptable only when fixing the code would be worse than disabling the rule, and its `--` reason names why. If a rule is wrong for the case, open a separate PR to refine the rule. If the rule is right, fix the source.
6. Update `CHANGELOG.md` under `## [Unreleased]` if your change is user-visible.
7. PRs that lower the bar will be requested-changes back. PRs that raise it will be merged.

## Working with Claude Code in this repo

GAIA is itself written using GAIA conventions. If you use Claude to work on GAIA, the rules and hooks will guide you the same way they would in a downstream project. The merge audit applies to your PR regardless of who wrote the code.

If Claude generates a change that fights an existing rule, the rule wins. If you disagree with the rule, open an issue first.

## What we won't accept

- Refactors without a stated problem.
- Architectural changes without prior discussion.
- Removing or weakening the strict tooling.
- Framework swaps. The current stack is React Router 8, Tailwind, Vitest, Playwright, MSW, Conform, Zod. If you want to add support for Next.js, Astro, or TanStack Start, open an issue first. That's a roadmap conversation, not a PR.
- Cosmetic-only changes to working code.

## Wiki sync system

GAIA's wiki is a living knowledge layer. Adopters scaffold from a release tarball and inherit whatever wiki state the tarball ships. So the maintainer-side discipline is: **the wiki must be in sync with HEAD before every release.** The system below enforces it.

### How it works (quick tour)

A statusline nudge and Claude Code hooks keep you informed about wiki state:

- Statusline nudge: `🧠 /gaia-wiki` appears once the wiki is 20 or more commits behind (`drift_count` in `gaia wiki state --json`). It is the only drift signal; a landed `/gaia-wiki` run clears it.
- `wiki-session-start.sh`: SessionStart. Runs the janitor, then prints its one-line base-catch-up report once, and deletes it.

The full hook set is registered in `.claude/settings.json`; the header of each script in `.claude/hooks/` says what it does.

The workhorse is the sync stage of `/gaia-wiki`. It advances `last_evaluated_sha` in `wiki/.state.json` between releases; the release commit-and-tag step also rewrites it, and `gaia wiki state-init` sets it. Hooks are read-only consumers.

`/gaia-release` refuses to bump the version while the wiki has substantive drift (see Step 1 of `.claude/commands/gaia-release.md`). There is no opt-out.

For the full design, see `wiki/concepts/Wiki Sync.md`.

### Running the tests

#### Bats tests (free, every commit)

```bash
bats .gaia/tests/hooks/                 # one suite directory
```

Requires `bats-core` (`brew install bats-core`); `--jobs` also needs GNU parallel (`brew install parallel`). Tests are deterministic, run in tmp git repos. Add to your local commit hook if you want them on every commit.

Before opening a pull request, run `bash .gaia/tests/verify-harness.sh branch`: shell-lint, the harness line-limit lint and the distribution checks, with a failure that also fails on the merge base with `origin/main` reported as pre-existing. It runs no bats: required CI runs the suites on the pushed head, and the first audit waits for it. It refuses to start (exit 3) on uncommitted tracked changes or a detached HEAD, so commit first. The pre-push hook (`.githooks/pre-push`) separately runs the distribution checks and then the knip check on every branch push.

CI reaches the same partition through a different entry point. The `GAIA: Audit CI Tests` workflow's `shards` matrix runs `bash .gaia/tests/bats-shards.sh run <shard-id>` once per leg, each shard on its own runner, so the slowest leg sets the wall clock rather than the sum. A pull request runs each leg on the suites its change can affect plus the whole-tree-marked tests (a whole shard only for harness machinery), and every push to `main` runs every leg whole, bar a release-bookkeeping commit on a green main. The sharder discovers `.bats` files at run time, so a new suite file joins a shard with no matrix edit. See `.github/workflows/audit-ci-tests.yml` and `wiki/decisions/Sharded CI Test Matrix.md`.

### Pre-release checklist

Before running `/gaia-release`, you should have:

- [ ] `pnpm typecheck` clean
- [ ] `pnpm lint` clean
- [ ] `pnpm test:ci` clean
- [ ] `/gaia-wiki` run, with all WORTHY commits its sync stage returned resulting in defensible wiki edits
- [ ] Working tree clean

If the sync stage of `/gaia-wiki` finds drift but you decide a commit doesn't warrant a wiki update, it gets no page edit. State still advances. That's the convergence: wiki is "in sync" once every commit has been classified as either WORTHY (and the page updated) or SKIP (and recorded as evaluated).

### What ships, what doesn't

| Path                                       | Ships to adopters?                                      |
| ------------------------------------------ | ------------------------------------------------------- |
| `.claude/hooks/wiki-*.sh`                  | Yes                                                     |
| `.claude/skills/gaia/references/wiki/*.md` | Yes                                                     |
| `wiki/.state.json`                         | Yes (committed)                                         |
| `wiki/concepts/Wiki Sync.md`               | Yes                                                     |
| `.gaia/tests/`                             | **No**: `.gaia/release-exclude` excludes the whole tree |

### Troubleshooting

- **The wiki nudge will not clear.** It clears when a `/gaia-wiki` run lands and `wiki/.state.json` advances on the main checkout. A queued auto-merge keeps the nudge until the merge lands.
- **`/gaia-wiki` reports zero drift but you know there were commits.** Check `wiki/.state.json`'s `last_evaluated_sha`; it may already match HEAD if a prior sync ran. Or the SHA may be unreachable (rebase), in which case the count starts from that SHA while its commit object is still present locally, and from `suggested_base` once it is gone.

## Code of conduct

By contributing, you agree to abide by the [Code of Conduct](./CODE_OF_CONDUCT.md).

## License

By contributing, you license your contributions under the [MIT License](./LICENSE), matching the project.
