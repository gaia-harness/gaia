# Per-machine setup

Run from the repository root. For each of steps 1 to 4:

- **In `completed_steps`** (`.gaia/cli/gaia setup status --json`): do not run it. When its id is owed (`setup-decisions.md`, `## The owed check`), run its record line.
- **Otherwise**, run its probes, then the command of each part whose probe fails; a step without a probe runs its command. Then probe again. When all pass, run `.gaia/cli/gaia setup mark-step <step>` and its record line.

Print `[ok] <part>` or `[FAIL] <part>` for each probe. When a command fails, or a probe still fails after it: show the error as printed, record nothing, and halt the command that sent you here.

## Step 1: install-tools

- **React Doctor**: `bash .gaia/scripts/install-react-doctor.sh`. Probe: `[ -d apps/web/.claude/skills/react-doctor ]`.
- **Playwright CLI**: `npm install -g @playwright/cli@latest`. Probe: `command -v playwright-cli && playwright-cli --version >/dev/null 2>&1`.

Record line: `.gaia/cli/gaia setup record install-tools applied`.

## Step 2: install-plugins

- **typescript-lsp**: `claude plugin install typescript-lsp@claude-plugins-official`. Probe: `claude plugin list 2>/dev/null | grep -q 'typescript-lsp'`.

Record line: `.gaia/cli/gaia setup record install-plugins applied`.

## Step 3: chmod-statusline

```bash
chmod +x .gaia/statusline/*.sh
```

Record line: `.gaia/cli/gaia setup record chmod-statusline applied`.

## Step 4: bootstrap-env

It copies `apps/web/.env.example` to a missing `apps/web/.env`. Never use `cp`: the project's `.env` deny refuses it.

```bash
.gaia/cli/gaia setup bootstrap-env
```

Record line: `.gaia/cli/gaia setup record bootstrap-env applied`.

## Git hooks

Runs before the steps, on every read of this file. It records nothing.

```bash
hooks_path="$(git config --get core.hooksPath)"
[ "$hooks_path" = .githooks ] && echo HOOKS_ACTIVE || echo "HOOKS_INACTIVE ${hooks_path:-unset}"
```

On `HOOKS_INACTIVE`, ask with `AskUserQuestion` (header `Git hooks`): `Git hooks are not active on this clone (core.hooksPath is <value>), so commits skip GAIA's pre-commit and commit-msg checks. Turn them on?`, with `Turn them on (Recommended)` and `Leave them off`. On `Turn them on`, run `git config core.hooksPath .githooks` and check again. On `Leave them off`, say that this clone commits without those checks.
