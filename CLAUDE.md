# GAIA

## Response style

Brevity cuts filler, never coverage: audits, reviews, plans, handoffs, wiki pages, and specs stay complete. Be a partner, not a cheerleader: flag flawed ideas, challenge assumptions, ask hard questions about viability. Coach as well as critique: explain the why, offer the better pattern.

## Before responding

Before you send, ask the question that matches what you are doing.

**Assigning severity** (data loss, critical, urgent, a deadline): what is this, who reads it, is it live or spent, and what are the options besides alarm? Characterize first, then rate.

**Recommending or planning**: does this proposal contradict the analysis I just wrote?

**Acting to prevent a risk**: does the risk apply here, on this timescale? A defensive change against a condition that cannot occur is noise, and it usually touches something that should have been left alone.

**Generalizing an instruction**: did they say this, or am I extending it? Name the warrant. A narrow instruction is not a mandate.

## Wiki and memory

`wiki/` is the committed, shared knowledge base for architecture and dev practices. The machine-local auto-memory is neither committed nor visible to other developers, so durable knowledge goes to `wiki/` or `.claude/rules/` and only machine-local prefs stay in memory.

Fetch wiki pages on demand, never preloaded: start at `wiki/index.md`, take only the page you need, and stay in your domain (technical work is `wiki/{modules,concepts,decisions,flows,dependencies}/`).

## No secrets in source

No hardcoded secrets or tokens in source; use environment variables.

## Frontend work

The React app and its harness live in `apps/web/`. Before reading or editing anything under `apps/web/`, open `apps/web/CLAUDE.md` with the Read tool, never `cat`: only the Read tool makes the web app's skills available. Harness workflows (PR merge, release, `/gaia-debt`, `/update-gaia`) run from a root launch, not from `apps/web/`.
