# Wiki lint

Run seven checks and write their findings to one report. Fix nothing.

Contents: Step 1, Start the report; Step 2, Wiki drift; Step 3, Checks from the CLI; Step 4, Working-document ids; Step 5, Summary.

## Step 1, Start the report

This replaces the report of the last run:

```bash
DATE=$(date +%F)
mkdir -p wiki/meta/
cat > wiki/meta/lint-report.md <<EOF
---
type: meta
title: 'Lint Report $DATE'
created: $DATE
updated: $DATE
tags: [meta, lint]
status: developing
---

# Lint Report: $DATE
EOF
```

Steps 2 to 4 each add their sections to it, in the order of their numbers.

## Step 2, Wiki drift

Run `.gaia/cli/gaia wiki state --json` and add `## #11: Wiki drift check` with the first line that fits:

| When | Line |
|---|---|
| `state_sha` is empty | `⚠ wiki/.state.json is missing: sync has never run. Run /gaia-wiki.` |
| `reachable` is false | `⚠ The last evaluated commit (<state_sha>) is not in HEAD's history. Run /gaia-wiki.` |
| `drift_severity` is `none` | `✓ Wiki in sync with HEAD (<head_short>).` |
| `low` | `ℹ <commits_ahead> commits behind HEAD. Run /gaia-wiki at next opportunity.` |
| `medium` | `⚠ <commits_ahead> commits behind HEAD. Run /gaia-wiki soon.` |
| `high` | `✗ <commits_ahead> commits behind HEAD. Run /gaia-wiki now.` |

After `medium` and `high`, list up to five of its `recent_commits` as `- <sha> <subject>`.

## Step 3, Checks from the CLI

Run each command and add its section. When its list is empty, the section holds the clean line. Otherwise it holds `⚠ <number> found:` and then every entry, one per line; never shorten the list.

| Section | Command (`.gaia/cli/gaia wiki ...`) | List | Clean line | One entry |
|---|---|---|---|---|
| `## #12: Dead repo-relative paths` | `dead-paths --json` | `dead` | `✓ No dead repo-relative paths.` | `` - `<filePath>:<line>` → `<path>` `` |
| `## #14: Orphan pages` | `orphans --json` | `orphans` | `✓ No orphan pages.` | `` - `<path>` (<title>) `` |
| `## #15: Frontmatter gaps` | `frontmatter --json` | `gaps` | `✓ No frontmatter gaps.` | `` - `<path>`: missing <fields> `` |
| `## #16: Empty sections` | `empty-sections --json` | `empty` | `✓ No empty sections.` | `` - `<path>:<line>` → `<heading>` `` |
| `## #17: Broken wikilinks` | `broken-links --json` | `broken` | `✓ No broken wikilinks.` | `` - `<path>:<line>` → `[[<target>]]` `` |

## Step 4, Working-document ids

Instruction files may not name a working document (`.claude/rules/working-doc-ids.md`). Search them:

```bash
grep -rEn "\b(FLOW-[0-9]{3,}|SPEC-[0-9]{3,})\b" \
  .claude/skills/ $([ -d .claude/commands ] && echo .claude/commands/) .claude/agents/ .claude/rules/ .claude/hooks/ .claude/doctrine/ apps/web/.claude/
```

A match is a finding when the text names one document: in a heading, in brackets after a sentence, in a comment, or as a rule to follow (`operate under SPEC-<n>'s scope_boundaries`). It is not when it only shows a format: a template, a placeholder, a pattern, a variable or an argument's value.

Add `## #13: FLOW/SPEC narrative-ref drift`, with `✓ No working-document ids in instruction files.` or `⚠ <number> found:` and one line each: `` - `<path>:<line>` → <what it names, and where> ``. Write the id itself as `FLOW-<n>` or `SPEC-<n>`: the commit hook refuses a real one in the report.

## Step 5, Summary

Print the report path, then one line with the drift severity and commit count and every count that is not zero. Then each of these whose count is not zero, on its own line, the prefix followed by the count:

`WIKI DRIFT:` (only when `drift_severity` is `high`; the count is `commits_ahead`), `WIKI DEAD-PATHS:`, `FLOW-SPEC DRIFT:`, `WIKI ORPHANS:`, `WIKI FRONTMATTER:`, `WIKI EMPTY-SECTIONS:`, `WIKI BROKEN-LINKS:`
