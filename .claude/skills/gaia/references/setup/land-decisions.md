# Land the decisions, the ping and the closing message

Contents: Land the decisions; The setup ping; The closing message.

## Land the decisions

```bash
if [ ! -f .gaia/project.json ]; then
  echo NOTHING_TO_LAND
elif ! git cat-file -e HEAD:.gaia/project.json 2>/dev/null; then
  echo LAND
elif git show HEAD:.gaia/project.json | cmp -s - .gaia/project.json; then
  echo NOTHING_TO_LAND
else
  echo LAND
fi
```

On `NOTHING_TO_LAND`, stop here. On `LAND`, make three separate Bash calls. The first suspends the hook that refuses a commit on the default branch; the hook reads that file before a command runs. The last turns the hook back on: run it even when the second fails.

```bash
mkdir -p .gaia/local
touch .gaia/local/setup-in-progress
```

```bash
git add .gaia/project.json
if ! git commit -m "chore(gaia): record setup decisions" -- .gaia/project.json; then
  echo "Could not commit the setup decisions; nothing was pushed."
elif git push origin "$DEFAULT_BRANCH"; then
  echo "LANDED $(git rev-parse --short HEAD)"
else
  echo "The push to $DEFAULT_BRANCH failed: the setup decisions are committed locally and need a push or a pull request."
fi
```

```bash
rm -f .gaia/local/setup-in-progress
```

When the second did not print `LANDED`, tell the user what it printed.

## The setup ping

An empty value is fine. When `SANDBOX_ANSWER` is `enable`, add `--sandbox on`, because the sandbox is turned on only after the ping:

```bash
bash .gaia/scripts/setup-ping.sh --owed "$OWED_AT_START" --type "$SETUP_TYPE" --repo "$REPO_CHOICE"
```

## The closing message

After every record except the sandbox's is made, run this check:

```bash
. .gaia/statusline/setup-owed.sh
ADMIN_UNCHECKED_AT_END=""
if [ "$HOST" = github.com ] && [ "$AUTH_STATUS" != ok ]; then
  ADMIN_UNCHECKED_AT_END="$(gaia_setup_admin_gated_ids .)"
fi
printf 'OWED_AT_END=%s\nADMIN_OWED_AT_END=%s\nADMIN_UNCHECKED_AT_END=%s\n' "$(gaia_setup_owed_ids .)" "$(gaia_setup_admin_owed_ids .)" "$ADMIN_UNCHECKED_AT_END"
```

When you list what changed on GitHub and this run set the Dependabot posture, its line is this one verbatim, never a shortened form:

```text
Dependabot security alerts are on. GAIA updates vulnerable packages for you and tests the result before anything changes, so Dependabot's own security fix pull requests are turned off.
```

Phase 6 says when to print. Print these in the user's language, each its own paragraph. Never ask for a reload or a restart.

**1. The status line**, with the ids in place of the placeholder. The check above does not count a recorded `required-ci-checks`, so first add it to `ADMIN_OWED_AT_END` when Phase 5 printed `CHECKS_OWED`, to `ADMIN_UNCHECKED_AT_END` when it printed `CHECKS_UNREADABLE` and `AUTH_STATUS` is not `ok`, and to `OWED_AT_END` on any other `CHECKS_UNREADABLE` or when `ASK_REQUIRED_CHECKS` ended with a check neither required nor skipped. When you add it, follow the id with the checks still missing, from `CHECKS_OWED <checks>` or `<contexts>`, as in `required-ci-checks (Vitest and Playwright)`; whenever `required-ci-checks.sh missing` exited non-zero, in Phase 5's block (`CHECKS_UNREADABLE`) or in the section `ASK_REQUIRED_CHECKS` sends you to, write `required-ci-checks (the CI checks could not be compared)`.

When `OWED_AT_END`, `ADMIN_UNCHECKED_AT_END` and `ADMIN_OWED_AT_END` are all empty:

```text
You're all set: your GAIA project is ready.
```

When `OWED_AT_END` is not empty:

```text
Setup isn't finished: these project settings are still owed: <the OWED_AT_END ids>. Fix what stopped them above, then re-run /setup-gaia; it resumes from the first owed step.
```

When `OWED_AT_END` is empty and `ADMIN_UNCHECKED_AT_END` is not:

```text
Your part of setup is done, but these project settings are not confirmed yet: <the ADMIN_UNCHECKED_AT_END ids>. GAIA couldn't check whether you're a repository admin, because gh isn't signed in, GitHub didn't answer, or the repository didn't exist yet when setup checked. Re-run /setup-gaia (after gh auth login if gh isn't signed in), or ask a repository admin to run it on the default branch.
```

When `OWED_AT_END` and `ADMIN_UNCHECKED_AT_END` are empty and `ADMIN_OWED_AT_END` is not:

```text
Your part of setup is done, but these project settings still need a repository admin: <the ADMIN_OWED_AT_END ids>. They stay unapplied until a repo admin runs /setup-gaia on the default branch, so ask one to.
```

**2. The sandbox line**, only when `sandbox.md`'s `## Turn it on` succeeded in this run: `The sandbox is on now, in this session too.`

**3. These three**, without judging which mode the session is in. Leave out the `/clear` line when the setup question sent you here, because the user's request follows:

```text
If this session is in auto mode, press Shift+Tab to leave it, or start Claude with plain claude next time.
```

```text
Type /clear to start your first feature with a fresh context.
```

```text
New to GAIA? The docs walk you through your first feature: https://docs.gaiaharness.com/getting-started/onboarding/
```
