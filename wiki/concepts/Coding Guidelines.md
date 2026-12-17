---
type: concept
status: active
created: 2026-04-20
updated: 2026-12-17
tags: [concept, coding-rules]
---

# Coding Guidelines

GAIA's coding guidelines are the rule files; this page keeps only the rationale for what belongs in them.

## What belongs in the rule

A line belongs in the rule when it records a project choice the model cannot work out on its own. A line that only compensates for a model weakness does not: it goes stale as models improve, and emphatic wording gets over-applied by a model that follows instructions literally. The exception is a line kept to prevent audit findings: the paragraph on the inputs new code reads, under `## 1. Simplicity First`, and the paragraph under `## 2. Surgical Changes`. Each stays while it prevents them and goes when it stops. General reasoning discipline (pushing back, characterizing a risk before acting on it, stating a plan) lives in `CLAUDE.md`, not here.

<!-- gaia:maintainer-only:start -->
The baseline and measurement plan for both paragraphs are in the issue closed by the commit that added them: `git log -S'work out who supplies it' -- .claude/rules/coding-guidelines.md`.
<!-- gaia:maintainer-only:end -->
