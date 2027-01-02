# Squash-only merge question

```bash
CURRENT="$(gh api "repos/$OWNER/$REPO" --jq '{allow_merge_commit, allow_rebase_merge, allow_squash_merge, squash_merge_commit_title, squash_merge_commit_message}')"
if printf '%s' "$CURRENT" | jq -e '. == {"allow_merge_commit": false, "allow_rebase_merge": false, "allow_squash_merge": true, "squash_merge_commit_title": "PR_TITLE", "squash_merge_commit_message": "COMMIT_MESSAGES"}' >/dev/null 2>&1; then
  echo "Merges are already squash-only."
  [ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record squash-only applied
else
  printf '%s\n' "$CURRENT"
fi
```

When it prints `Merges are already squash-only.`, it is done. When this run created the repo (`REPO_CHOICE` is `create`) and `RECONFIGURE` is not set, run the PATCH below with no question. Otherwise AskUserQuestion (header `Squash-only`):

> This repository allows merges that bypass the squash path, or its squash commits do not take the PR title as their subject and the branch's commit messages as their body. A merge commit, a rebase merge, or a default squash title can land a non-Conventional subject on the default branch. Squash-only turns off merge commits and rebase merges, and has every squash commit take the PR title as its subject and the branch's commit messages as its body.
>
> - **Make merges squash-only** (Recommended)
> - **Skip** (keep the current merge settings)

On **Make merges squash-only**:

```bash
gh api -X PATCH "repos/$OWNER/$REPO" --input - <<'JSON'
{"allow_merge_commit": false, "allow_rebase_merge": false, "allow_squash_merge": true, "squash_merge_commit_title": "PR_TITLE", "squash_merge_commit_message": "COMMIT_MESSAGES"}
JSON
```

Run the first block again: it checks the result and records it. When the PATCH fails, or the block does not say `Merges are already squash-only.`, print the error and the manual path, `Settings → General → Pull Requests` on `https://github.com/<owner>/<repo>/settings`, and continue.

On **Skip**:

```bash
[ "$MAY_RECORD_PROJECT" != admin ] || .gaia/cli/gaia setup record squash-only declined
```
