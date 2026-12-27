---
paths:
  - 'wiki/**/*.md'
  - 'apps/web/.claude/**/*.md'
  - '.claude/skills/**/*.md'
  - '.claude/commands/**/*.md'
  - '.claude/agents/**/*.md'
  - '.claude/rules/**/*.md'
  - '.claude/doctrine/**/*.md'
---

# Wiki Prose Style

The only reader is Claude, in a session that already has every always-loaded rule.

- Present tense, what is true today. No pull request, commit, date of change or "changed from": git holds the history.
- A page holds instructions, decisions with their reasons, and where things are. It describes behavior only when Claude must act on that behavior. Otherwise it names the file or command that shows it.
- A page never restates a naming rule, file list, glob list, roster or version. Name the file or command that owns it, and stop.
- Keep planned work out, or label it as not yet built.
  <!-- gaia:maintainer-only:start -->
  GAIA maintainers: roadmap content, and any statement true only of this repository, goes inside the maintainer-only markers wrapping this note. See [[Bundle-time Scrub]].
  <!-- gaia:maintainer-only:end -->

`wiki/meta/` reports may cite commits and dates, and a `## Historical context (from <older-title>)` heading stays.

## Obsidian syntax

- Wikilinks: `[[Page Title]]`, `[[Page Title#Heading]]`, `[[Page Title|text]]`. Titles are unique filenames, never paths. External URLs use standard Markdown links.
- Callouts: `> [!note]`, `> [!warning]`, `> [!info]`, `> [!quote]`, and GAIA's own `> [!key-insight]`.
- Frontmatter: the fields in `wiki/README.md`, with inline `tags: [...]`.
- No embeds, block references, canvas or Bases.
