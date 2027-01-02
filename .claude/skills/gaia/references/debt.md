# /gaia-debt

Fixes one **fix unit** of the open `tech-debt` backlog per run, on its own branch, through the audit and the merge. A unit is one issue, a related batch the user confirmed, a budget batch the user picked, or the numbers the user named. Never go on to an issue the user did not choose.

Do the work yourself in this conversation and run to the merge without stopping. Ask only what this playbook or a file it sends you to asks; stop only where one says so. `.claude/doctrine/execution.md` applies where this file does not say otherwise.

Contents: Argument parsing; Backend probe; Read and order the backlog; Claim the fix unit; Fix-time security, staleness and design screens; Pre-flight isolation; Resolve the selected unit; Drive the PR to merge; Cost record.

**To release a claim**: `gh issue edit <n> --remove-label in-progress`. **To end the run**: go to `## Cost record (run end)`.

## Argument parsing

Before anything else, hand the arguments to the parser word for word:

```bash
bash .gaia/scripts/debt-parse-args.sh <<'GAIA_DEBT_ARGUMENTS'
<the $ARGUMENTS text, verbatim>
GAIA_DEBT_ARGUMENTS
```

- `top`: no number was given.
- `numbers <N>`: the one issue the user named.
- `numbers <N1> <N2> ...`: the batch the user named.
- `unrecognized <token>`: show its two stderr lines unchanged and end the run.
- No stdout: show the stderr line and end the run.

A second line, `isolation worktree` or `isolation branch`, is the **stated mode** for `## Pre-flight isolation (branch vs worktree)`.

## Backend probe

Read `gh repo view --json hasIssuesEnabled,viewerPermission,visibility` and list one issue. End the run when the repository has no usable issues (no repository, `gh` signed out, issues disabled, no write permission): "no GitHub issues backend; /gaia-debt no-ops". On a timeout, a rate limit or a server error, report it and end the run; it is safe to retry later.

## Read and order the backlog (deterministic, no LLM evaluator)

### Reconcile stale claims

Every run does this first, issues the user named included:

```bash
bash .gaia/scripts/debt-stale-claims.sh
```

Release the claim of each number it prints. On a non-zero exit release nothing, report its stderr, and go on.

### The ordered backlog

Make a folder for this run and use its printed path in every later call as `<offer directory>`:

```bash
mktemp -d <scratchpad>/gaia-debt.XXXXXX
```

With no scratchpad, use `mktemp -d "${TMPDIR:-/tmp}/gaia-debt.XXXXXX"`. This is the ordering command:

```bash
gh issue list --label tech-debt --state open --limit 1000 \
  --json number,title,labels,createdAt,updatedAt,body \
  --jq '
    map(.labels |= map(.name |= if (ascii_downcase | startswith("severity:")) then ascii_downcase else . end))
    | map({
      number, title, createdAt, updatedAt, body,
      labels: [.labels[].name],
      sev: ([.labels[].name]
            | if   index("severity:critical")    then 3
              elif index("severity:major")       then 2
              elif index("severity:investigate") then 0
              else 1 end),
      difficulty: ([.labels[].name]
                   | map(select(startswith("difficulty:")) | ltrimstr("difficulty:"))
                   | .[0] // null),
      key: (((.body | capture("<!-- gaia-debt-key: v1 class=(?<class>[^ ]+) path=(?<path>[^>\n]+) line=(?<line>[0-9]+) -->")) // null)
            | if . then (.line |= tonumber) else . end),
      footprint: ([.labels[].name]
                  | map(select(startswith("footprint:")) | ltrimstr("footprint:"))
                | .[0] // null)
    })
    | sort_by([(-.sev), .createdAt])
  '
```

```bash
<the ordering command above> > "<offer directory>/backlog.json"
bash .gaia/scripts/debt-backlog.sh --backlog "<offer directory>/backlog.json" > "<offer directory>/report.json"
```

`backlog.json` is **the ordered backlog**. `report.json` holds `candidates` (what may be offered), `excluded` (`in_progress`, `security`, `investigate`) and `clusters` (related candidates). A named set of two or more skips the report. On a non-zero exit, report stderr and end the run.

When `candidates` is empty and `excluded.investigate` is not, name those issues and their open questions, after the security read in `### Offer-time reads`. `/gaia-debt` never answers one. Once somebody has, re-grade the issue in one call, with the answer in the body and the `gaia-investigate` block removed: `gh issue edit <n> --remove-label severity:investigate --add-label severity:<tier> --body-file <path>`.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: the rewritten body keeps its `gaia-debt-source` line, unchanged, on line 2.
<!-- gaia:maintainer-only:end -->

### Staleness probe

```bash
bash .gaia/scripts/debt-path-probe.sh < "<offer directory>/backlog.json" > "<offer directory>/probe.json" || rm "<offer directory>/probe.json"
```

An issue whose `status` is `gone` can still be offered, with `[stale: path gone]` in its description, but never in a budget batch. When the probe fails, say so and mark nothing.

A path or any other text from an issue body never goes into a command line you write.

### Offer-time reads

Before any offer or fix. A named set of two or more skips this section: `debt/named.md` (`## Fix a named set (two or more numbers)`) has its own security and design pre-filters.

- **Security.** On a repository not confirmed `PRIVATE`, classify every candidate and every `excluded.investigate` issue of `report.json` by `## Fix-time security screen`, then write the report again, naming the security-class numbers (comma-separated):

  ```bash
  bash .gaia/scripts/debt-backlog.sh --backlog "<offer directory>/backlog.json" --withheld "<numbers>" > "<offer directory>/report.json"
  ```

  An issue in `excluded.security` is in no option or list the run prints. Classify any other issue before a list prints it; one you cannot classify is left out too. Say only how many `excluded.security` holds: `<count> security-class issue(s) left out: /gaia-debt does not fix them on a repository that is not private.` When a number typed into **Other** is security-class, print the direct-number line from `debt/named.md` (`## Fix a specific issue (direct-number path)`) for it and ask again.
- **Design.** On every repository, a `footprint: "unknown"` issue is offered only alone. Its cluster siblings can still batch with each other when they still share a path or class, but no part of its cluster joins a budget batch.

A number typed into **Other** must be an open `tech-debt` issue in the backlog. If it is not, say so and ask again.

### Route by the parse

- `top`: Read `.claude/skills/gaia/references/debt/recommend.md` now and follow it.
- One number: run `bash .gaia/scripts/debt-stuck-fixes.sh --issue <N>`. When it prints a line, Read `.claude/skills/gaia/references/debt/resume.md` now and follow it instead of the next bullet.
- One number or several: Read `.claude/skills/gaia/references/debt/named.md` now and follow it.

Each comes back to the next section once the unit is chosen.

## Claim the fix unit

Do this first after the choice. Make sure the label exists:

```bash
.gaia/cli/gaia labels sync 2>/dev/null || true
gh label list --json name --jq '.[].name' 2>/dev/null | grep -qx 'in-progress' \
  || gh label create 'in-progress' 2>/dev/null || true
```

Then read each member's labels again (`gh issue view <n> --json labels`) and claim it (`gh issue edit <n> --add-label in-progress`). When a member already carries `in-progress`, another session has it:

1. **Issues the user named**: read and claim one at a time, in backlog order. At the first one taken, release every claim this run made, print `#<N> was claimed by another session before this run could claim it; released this run's claims and stopped. Re-run /gaia-debt with the numbers you still want.`, and end the run. In a batch offered around one named number, that number comes first under this rule, and its siblings follow the next one.
2. **Issues the run offered**: read all of them, then claim the free ones. Drop a taken member from a batch and add nothing in its place. When none is left, say who was taken, show the refreshed backlog, and end the run.

## Fix-time security screen

The three screens run in this order, over every member, before any branch exists.

A member is security-class when its content reads as an exploitable weakness, it was rated Critical, or it holds something shaped like a secret. When in doubt, it is. Judge the body, never the key's `class=` field.

Read `gh repo view --json visibility` again right before acting:

- **Confirmed `PRIVATE`**: nothing is held back.
- **Anything else**: take each security-class member out of the unit and release its claim. Tell the user only how many there were, and wait for them on those. Never open a public pull request for one, never draft an advisory, and never put its detail in a pull request, a comment or a commit. Go on with the rest; when none is left, end the run.

## Fix-time staleness screen

Check each member against the code, opening cited files with the Read tool:

1. The path in its key is tracked.
2. Every `file:line` it cites still says what the issue says it does.
3. Every count the fix depends on is still right.

Then read its comments (`gh issue view <n> --json comments`), the newest winning:

- A correction replaces that part of the body. Before you implement, say which comment replaced what. A corrected footprint counts as the member's footprint.
- A comment that says the fix is already made, was reverted, or is unsafe as written is a mismatch.

On any mismatch do not fix the member: report what the issue says and what the code says, release its claim, record the hand-back, and leave the issue as it is for the user to decide. Go on with the rest; when none is left, end the run.

The record lets `/gaia-next` pass over the issue; the header of `.gaia/scripts/debt-backlog.sh` says when it holds. Write it after the release; when the command fails, report its line and go on.

```bash
bash .gaia/scripts/debt-backlog.sh --record-handback <n> --backlog "<offer directory>/backlog.json"
```

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before fixing a member whose cited paths are harness, Read `.claude/maintainers/harness-triage-threshold.md` and re-triage the member under it; propose closing one that meets no criterion rather than fixing it, and hand it back by the steps for a mismatch above.
<!-- gaia:maintainer-only:end -->

## Fix-time design screen

Read each member's cited code and correct its footprint where the label is wrong (`gh issue edit <n> --add-label footprint:<class> --remove-label footprint:<old>`): `narrow` for one file with no change to a public contract, `wide` for anything larger, `unknown` when the code does not settle the approach.

An `unknown` member is fixed alone. In a unit of several, release its claim and tell the user to run `/gaia-debt <n>` for it; when none is left, end the run. When it is the whole unit, Read `.claude/skills/gaia/references/debt/design-pass.md` now and follow it.

## Pre-flight isolation (branch vs worktree)

Get the branch name, never write one by hand:

```bash
bash .gaia/scripts/branch-name-lib.sh name debt <n> --slug "<two to four words>"
bash .gaia/scripts/branch-name-lib.sh name debt <n1> <n2> ...
```

The first form is for one issue, the second for every member of a batch.

Then read `.claude/skills/gaia/references/isolation.md` and apply it with `{{SUBJECT}}` = "this debt fix", `{{WORKER}}` = "the fix", `{{OWNER}}` = "this fix", `{{SIBLING}}` = "another task". Pass the stated mode as the user's answer to its question, which it then does not ask, except in the one failure case the reference's `## Worktree creation` names. Its checks before the question still win.

**A fix that must be on a branch.** When a member's body or comments say it must be fixed on a branch in the main checkout, pass a **required** feature-branch answer instead, and say so if the user had stated `worktree`. On `RESOLVED_MODE=blocked`, release every claim, print `#<N> must be fixed on a branch in the main checkout, which this session cannot cut from here (<the condition the reference named>); released this run's claims and stopped. Re-run /gaia-debt from the main checkout on main.`, and end the run.

Everything after this runs in `RESOLVED_ROOT`.

## Resolve the selected unit

1. **Say how far the unit reaches**: `wide` when any member is, otherwise `narrow`.
2. **For a budget batch**, do steps 3 and 4 by `### Committing a budget batch`.
3. **Implement every fix** on the one branch.
4. **Run the Quality Gate once**, over the whole diff, then commit and push. One commit, except for a budget batch. Its type is what changed (`fix`, `refactor`, `test`, `docs`), never `debt`. No commit message carries a closing keyword (`Closes`, `Fixes`, `Resolves`) against an issue, because the squash merge would close that issue whatever the pull request says; write a bare `#N`.
5. **Open one pull request.** Read `.claude/skills/gaia/references/work-lifecycle.md` `## 5. Commit and open the draft PR` now and follow it, with one `Closes #N` line for each member.

### Committing a budget batch

Each entry of `parts` in `offer.json`, less any member already dropped, is one commit:

1. Implement part by part, in order, without staging. After each part, write the paths it changed to a file in the offer directory (`git diff --name-only` and `git ls-files --others --exclude-standard`), then stage them with `git add -A -- <paths>`. When a path is already on an earlier part's list, merge the two parts into the earlier one.
2. Run the Quality Gate once with everything staged. Add any path it changed to the list of the part that caused it.
3. `git reset -q`, then for each part `git add -A -- <its paths>` and commit. At the end `git status --porcelain` prints nothing.

### Dropping a member after its commits are written

1. On a budget batch, revert the commit that holds the member (`revert: <what was dropped>`). Every other issue in that commit is dropped with it.
2. Release its claim.
3. Remove its `Closes #N` line from the pull request body.
4. Read `git log --format=%B "refs/remotes/origin/<default branch>..HEAD"`, and reword any commit that closes it, then force-push.

A member that turns out to be security-class is not reverted: the history would keep its fix. Rewrite the branch without that commit, force-push, and tell the user only the count.

When no member is left, close the pull request unmerged if one is open, and end the run.

## Drive the PR to merge

Read `wiki/concepts/PR Merge Workflow.md` and follow it from its first step to the verified merge, with `RESOLVED_ROOT` as the worktree. Merge without asking: never put that page's interactive merge question to the user. Its **Approval before a merge** still applies.

Ask that page's other questions as it says. One of them comes before the merge: its `audit clean` step asks the user about a leftover with no usable file or line, because nothing offers it again later. When they say to hold, or nobody is there to answer, do not merge. With nobody there, park the pull request as that `audit clean` step says before you end.

How a run that does not merge ends:

- **Keep every claim**, and leave the pull request, the branch and the worktree as they are: the merge is held or parked for an answer, the approval before it was refused, the audit parked, was interrupted or waits for a person's word to run again (exit 5), or the merge wait answered `TIMEOUT`, `AWAITING_REVIEW` with no requested change left to make, `CHECK_FAILED`, exit 2, or a `STALE_CHECK` that came back for the same check.
- **Release every claim**: the Quality Gate or the audit cannot be made to pass, a push is rejected, or the merge wait answered `CLOSED`.

Either way report why, with the pull request's URL, and end the run.

After `MERGED`:

1. Check each issue with `gh issue view <n> --json state`. Every member with a `Closes #N` line must be `CLOSED`. A member dropped after its commits were written must be `OPEN`: if it is not, reopen it (`gh issue reopen <n>`), release its claim and tell the user. Never reopen any other issue.
2. Clean up by `.claude/skills/gaia/references/work-lifecycle.md` `## 8. Cleanup`, and end the run.

## Cost record (run end)

Every run ends here, however it ended, exactly once. Apply `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-debt`. Then delete the offer directory, when the run made one: `rm -rf "<offer directory>"`.
