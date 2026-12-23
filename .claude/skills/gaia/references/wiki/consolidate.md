# Wiki consolidate

Find pages that repeat, replace or contradict each other, and merge or retire them on a yes. A subagent does `## Detect`; the main conversation does `## Apply`.

Contents: Detect; Apply.

A page is **newer** when its `promoted_at` is later, or, when either page has none, its first commit is: `git log --diff-filter=A --format=%cI -- <path> | tail -1`. Most pages have no `promoted_at` or `pr_number`; that is normal.

## Detect

Run `.gaia/cli/gaia wiki page-index --json`, and leave out the domains `meta` and `entities`. Read `pr_number`, `promoted_at` and `consolidation_ack` from each page's frontmatter. A page without a `status` is `active`. One that is `superseded` or `archived` is never the newer side of a pair.

### 2a. Same-subject pages (supersession)

Two pages in one domain whose titles are equal or nearly so (a Jaccard similarity of 0.7 or more over lower-case title words of three letters and up), whose `pr_number` values are set and differ, and whose `promoted_at` dates are 30 days or more apart. The newer page is the canonical one.

### 2b. Reversed decisions

In `wiki/decisions/`: a newer page that names an older page's title together with "no longer use", "replaces", "supersedes", "deprecated in favor of", "reversed" or "obsoletes", all in any letter case. The newer page is the canonical one.

### 2c. Near-collision slugs

Every pair that `.gaia/cli/gaia wiki near-collisions --max-distance 2` prints. The newer page is the canonical one, the later file date on a tie.

### 2d. Subject-orphaned pages

Every page that `.gaia/cli/gaia wiki orphans` prints, whose title appears nowhere in `wiki/concepts/` and `wiki/modules/` in any letter case, and whose last commit is 90 days old or more.

### Drop what the user already answered

Drop a pair when the canonical page's `consolidation_ack` holds the other page's slug, and an orphan when its own holds `self`.

### Report

Write `wiki/meta/consolidate-report.md`, over the old one (`mkdir -p wiki/meta/` first), with today's date from `date +%F`:

```markdown
---
type: meta
title: Consolidate Report, <date>
status: active
created: <date>
updated: <date>
tags: [meta, consolidate]
---

# Consolidate Report, <date>

Run summary: <n> findings across <n> domains.

## Supersession candidates (<n>)

### <domain>: <newer title> supersedes <older title>

- **Newer:** [[<title>]] (`<path>`), <promoted in PR #<n> on <date>, or first committed on <date>>
- **Older:** [[<title>]] (`<path>`), <the same>
- **Action:** <what applying it would do>
```

`## Reversed decisions` has the same lines plus `- **Phrase:** "<the words found>"`. `## Near-collision slugs` has `- **Page A:**`, `- **Page B:**`, `- **Distance:**` and `- **Action:**`. `## Subject-orphaned pages` has `- **Path:**`, `- **Last touched:** <n> days ago` and `- **Action:**`. Leave out a section with no findings. The action here and the `summary` below name the page that stays and the page that moves to `wiki/_archived/`.

Then write this JSON to the output file your prompt names, and stop:

```json
{
  "report_path": "wiki/meta/consolidate-report.md",
  "findings": [
    {
      "id": "<kind>-<n>",
      "kind": "supersession | reversed | near_collision | subject_orphan",
      "domain": "<domain>",
      "label": "<short label for a question>",
      "canonical": {"path": "", "title": "", "slug": ""},
      "other": {"path": "", "title": "", "slug": ""},
      "summary": "<one sentence: what applying it does, which page stays and which moves to wiki/_archived/>"
    }
  ]
}
```

A subject orphan is the `canonical` page and has `"other": null`.

## Apply

Read `.claude/rules/wiki-style.md` before the first edit. Take the findings in this order: supersession, reversed, near-collision, subject-orphan. Ask about each with `AskUserQuestion`, header `Consolidate`, "<label>. Action?"
- `Apply (Recommended)`: "<summary>"
- `Keep both`: "Remember that both stay; this is not asked again."
- `Skip`: "Leave it for now; it comes back on the next /gaia-wiki run."

For a near-collision, read both pages first. When they are about two different subjects (`Vite` and `Vitest`), put `Keep both` first and mark that one ` (Recommended)` instead.

With nobody to answer, do not ask: skip them all.

**Keep both**: add the other page's slug to the canonical page's `consolidation_ack` list; for a subject orphan, add `self` to its own.

**Apply, supersession or reversed:**

1. Move what only the older page says into the newer page. A rule or fact that still holds goes into the newer page's own text, where it belongs. Only what no longer holds, because the newer page or the code says otherwise, goes under `## Historical context (from <older title>)`. Repeat nothing the newer page already has.
2. In the older page set `status: superseded`, `superseded_by: <newer slug>` and `superseded_at: <ISO time>`, and keep its other fields.
3. `mkdir -p wiki/_archived/ && git mv <older path> wiki/_archived/`, so it keeps its file name. Use `mv -n` in place of `git mv` when git does not track the page yet
4. Take the older page out of `wiki/index.md`, and list the newer one when it is not there.
5. Repoint every link to it, by `### Repoint links`.
6. When the pages have a `pr_number`, make the newer page's a list of both.

**Apply, near-collision:**

1. Ask, header `Canonical`: "Which slug should be canonical?", one option per slug, the one with more inbound links first and marked ` (Recommended)`.
2. Merge the other page into the chosen one by steps 1 to 6 above, with the chosen page as the newer one. Both pages were current, so in step 1 put the text where it belongs in the page, without the history heading. Where the two disagree, keep what the code shows. Carry over the other page's tags and `consolidation_ack` entries. Before step 3, check that every fact of the other page is in the chosen one.

**Apply, subject orphan:** ask, header `Retire page`: "Retire <title>, or confirm still relevant?"
- `Retire (Recommended)`: "Move it to wiki/_archived/ and out of the index."
- `Confirm relevant`: "Keep it, and do not ask again."

Retire: set `status: archived`, move it as above, and take it out of `wiki/index.md`. Confirm relevant: add `self` to its `consolidation_ack`.

### Repoint links

Find them with `grep -rnF "[[<old title>" wiki/ --include="*.md"`, but leave `wiki/_archived/` and `wiki/meta/` alone. It is a link to that page only when `]]`, `|` or `#` follows the title. Put the new title in, keep a `|alias`, and drop a `#heading` the new page does not have. Remove a link that would point a page at itself, with its list item when nothing else is in it.

### Advance the state

Always, also when nothing was found or applied. When `wiki/.state.json` is missing, skip this and say so.

```bash
.gaia/cli/gaia wiki state-bump last_consolidated_sha "$(git rev-parse HEAD)"
.gaia/cli/gaia wiki state-bump last_consolidated_at "$(date -u +%FT%TZ)"
```

Then print the report path and `<applied> applied, <kept> kept, <skipped> skipped across <total> findings.`, starting with `WIKI CONSOLIDATE: ` when a supersession or a reversed decision was applied. Commit nothing.
