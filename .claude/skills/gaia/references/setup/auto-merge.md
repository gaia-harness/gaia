# Auto-merge

`/setup-gaia` Phase 5 and `/update-gaia` Step 9c run this for the `auto-merge` feature: GitHub's `allow_auto_merge` setting, which `gh pr merge --auto` needs.

## Detect

```bash
.gaia/cli/gaia setup detect-remote --json
```

`found: false`, or a `host` other than `github.com`: record `not-applicable` and stop.

```bash
.gaia/cli/gaia setup check-admin --owner <owner> --repo <repo> --json
```

`admin` is not `true`, or `auth_status` is not `"ok"`: record nothing, say `Turning on auto-merge needs a repository admin: ask one to run /setup-gaia.`, and stop.

```bash
gh api "repos/<owner>/<repo>" --jq .allow_auto_merge
```

`true`: record `applied` and stop.

## Apply

When this run created the repository (`REPO_CHOICE` is `create`) and `RECONFIGURE` is not set, enable it with no question. Otherwise ask with `AskUserQuestion` (header `Auto-merge`):

> GitHub is set to NOT allow auto-merge, so GAIA cannot queue a merge behind required checks. Enabling `allow_auto_merge` lets GAIA queue it and GitHub completes it when the checks pass. Without it GAIA waits for the required checks itself, then merges.
>
> - **Enable auto-merge** (Recommended)
> - **Skip** (GAIA waits for required checks before each merge)

Skip: record `declined`. Enable:

```bash
gh api -X PATCH "repos/<owner>/<repo>" -F allow_auto_merge=true --jq .allow_auto_merge
```

- It prints `true`: record `applied`.
- It prints anything else, or fails with a message about the plan: say `GitHub does not offer auto-merge for this repository, so GAIA waits for required checks before each merge.` and record `not-applicable`.
- Any other failure: record nothing.

## Record

```bash
.gaia/cli/gaia setup record auto-merge <applied|declined|not-applicable>
```
