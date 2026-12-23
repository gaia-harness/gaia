# Wiki lint, fixing

The main conversation runs this right after the lint subagent. Every finding ends up fixed, filed, or listed in the summary. Read `.claude/rules/wiki-style.md` before the first edit. Commit nothing.

## Step 1, Collect

Take the findings from the CLI, not from the report:

```bash
.gaia/cli/gaia wiki dead-paths --json
.gaia/cli/gaia wiki orphans --json
.gaia/cli/gaia wiki frontmatter --json
.gaia/cli/gaia wiki empty-sections --json
.gaia/cli/gaia wiki broken-links --json
```

Those of check #13 are only in the report, under `## #13`. Drift (#11) needs no fix. With no findings at all, go to Step 5.

## Step 2, Fix without asking

- **#15, frontmatter.** Add only the missing fields. `type` is the one the other pages in that folder use, `status` is `active`.
- **#14, orphan.** Add the page to its section of `wiki/index.md`, in the order and the format of the entries around it.
  <!-- gaia:maintainer-only:start -->
  When it matches a pattern in `.gaia/release-exclude`, the entry goes inside a `gaia:maintainer-only` marker block.
  <!-- gaia:maintainer-only:end -->
- **#12, a dead path that was renamed.** Find the commit that removed it, then a rename in that commit:

  ```bash
  git log -1 --format=%h --diff-filter=D -- '<path>'
  git show -M --name-status --format= <sha>
  ```

  An `R` line whose source is exactly that path names the new one. When that exists, put it in, and check that the sentence is still true.
- **#17, a link to a page that was renamed.** Look for a rename whose old file name (without `.md`) or old H1 title is the link's target, in any case:

  ```bash
  git log -z -M --diff-filter=R --name-status --format=%h -- 'wiki/'
  git show "<sha>^:<source>"
  ```

  When the new page exists, repoint the link by `### Repoint links` in `.claude/skills/gaia/references/wiki/consolidate.md`. A page that moved to `wiki/_archived/` does not count: never link there.

## Step 3, Ask

One question per finding that is left, up to four in one `AskUserQuestion` call, header `Lint fix`. The recommended option comes first, marked ` (Recommended)`; the last is always `Leave as is`. Read the text around the finding first, and apply each answer before you go on. With nobody to answer, do not ask: leave them.

- **#12, a dead path with no new one.**
  - `Remove the reference`: recommended when the page describes the file as if it were there.
  - `Reword`: recommended when the file is real but not tracked, such as one that is generated, optional or per machine. Say what creates it.
- **#17, a link with no new page.**
  - `Repoint to <page title>`: recommended when one live page clearly covers the subject.
  - `Remove the link`: recommended otherwise. Keep the words when they still say something, and take out a "see ..." that only sends the reader to the page.
- **#16, an empty section.**
  - `Remove the heading`: recommended, unless a tool fills it.
  - `Write the section`: from the page's subject and the code it describes.

**#13 is not asked about and not fixed here**: those files are outside `wiki/`, and `chain commit` refuses them. File each as an issue with `bash .gaia/scripts/file-tech-debt.sh file --finding <finding.json> --outcome-file <outcome.jsonl>`, by `.claude/skills/file-tech-debt/SKILL.md`. One that could not be filed goes in the summary as unfiled.

## Step 4, Lint again

Dispatch the lint subagent again, as `## Lint` in `.claude/skills/gaia/references/wiki.md` says, so the committed report describes the fixed wiki. When a finding is still there that was neither left nor filed, fix it once more and lint once more. After that, report it as unresolved.

## Step 5, Report

Print `Lint fix: <n> fixed, <n> filed as tech-debt, <n> left as is, <n> unresolved.`, then one line per finding left, unfiled or unresolved: `<check>: <location>`.
