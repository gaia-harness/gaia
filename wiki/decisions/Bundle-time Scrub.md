---
type: decision
status: active
priority: 1
date: 2026-05-08
created: 2026-05-08
updated: 2026-12-22
tags: [decision, release, maintainer, distribution-boundary]
---

# Bundle-time Scrub

> [!note] Audience
> Maintainer-only. This page is excluded from adopter distribution by `.gaia/release-exclude`. Adopter-facing release detail lives in [[Update Workflow]]; the maintainer release flow is in [[Release Workflow]].

The release tarball passes through two enforcement primitives between staging and tar: a transform-and-leak-check pass against the staged tree (marker-delimited section strip, JSON key strip, JSON array-element strip, pnpm workspace-member strip, and codified leak patterns) and a runtime-deps verification of shipped scripts.

## Why

Before the bundle-time scrub, the process was free-form audits of the distribution boundary. Across thirteen independent audit rounds the trajectory averaged roughly one novel issue class per round: working-document id leaks, dead wikilinks to release-excluded targets, monorepo-prefix paths in adopter-shipped files, runtime references to release-excluded scripts. Each class had a codifiable detection pattern after the fact, but free-form audits do not converge: the next round always finds something.

Build-time enforcement closes the loop. The patterns the audit rounds surfaced become entries in `.gaia/release-scrub.yml`. Future leaks become deterministic build failures with structured reports rather than human-eyeball findings.

## What runs

Two primitives, sequenced inside `release.yml` between rsync-staging and tar:

### `gaia-maintainer release scrub <staging-dir>`

Reads `.gaia/release-scrub.yml`. Transforms are applied in the order `.gaia/release-scrub.yml` lists them:

**marker-strip.** Removes content between `<!-- gaia:maintainer-only:start -->` and `<!-- gaia:maintainer-only:end -->` markers in markdown files under `wiki/` and `.claude/`. Source becomes superset; bundle is subset. The maintainer can carry useful context (entity pages, internal cross-references, audit rationale) in the source repo without leaking into adopter scaffolds. Unbalanced markers are a build failure, and so is a delimiting marker line that carries text outside its block, since the strip drops that whole line. A second marker-strip covers `.prettierignore` (which carries maintainer-only globs for byte-sensitive `.gaia/tests/` fixtures) using `#`-comment markers (`# gaia:maintainer-only:start` / `# gaia:maintainer-only:end`), because `.prettierignore` is not markdown and HTML-comment markers would read as literal ignore globs there. A third covers `.githooks/pre-commit`, `.githooks/pre-push` and shipped shell scripts with the same `#`-comment markers.

**json-strip.** Deletes maintainer-only keys from structured JSON files. From `package.json` it removes `bin` (registers the `gaia` CLI binary, meaningful only for published packages, not adopter apps) and the maintainer-only `scripts.*` entries that run release-excluded suites or lint release-excluded source; `.gaia/release-scrub.yml` is the authoritative key list. Keys use dot-notation paths; dots are path separators, so a key name must not itself contain a literal dot. Missing keys are silently skipped. Runs after marker-strip so leak-check sees already-clean JSON.

**json-strip-array-element.** Removes array elements by predicate, the shape `json-strip` cannot express since it only deletes whole object keys. A selector's dot-notation `path` walks to the target array (a `[]` suffix marks the array to iterate); `match` is a non-empty key→value map, and an element is removed only when every entry matches the element's own value, so a stale selector matches nothing and is a silent no-op rather than a corruption of the shipped file. This lets a maintainer-only hook registration live in committed `.claude/settings.json` (rather than only in the maintainer's gitignored `settings.local.json`) and still be scrubbed out of the adopter bundle; an emptied `hooks[]` array stays `[]` rather than being collapsed or removed.

**pnpm-member-strip.** Removes one maintainer-only workspace member (today the CLI under `.gaia/cli`) from the staged root `pnpm-workspace.yaml` and `pnpm-lock.yaml`. A frozen install refuses a lockfile that names an importer the tree lacks, so stripping only the workspace entry would ship an uninstallable pair. The transform removes the member's `packages:` entry, its lockfile importer, and only the `packages` and `snapshots` entries reachable from that importer and from no remaining importer. Pre-existing orphan entries stay: pnpm keeps them in a lockfile it writes, so deleting them would break byte identity with what pnpm itself produces. The lockfile's first YAML document (pnpm's own `packageManagerDependencies`) passes through byte for byte, and in the dependency document every byte outside the removed entries is unchanged.

It is hermetic: no network and no pnpm call, because having pnpm regenerate the pair re-verifies supply-chain policy against registry metadata that a cold release runner does not have. It refuses, writing neither file and naming the staged file and a refusal token, on an unrecognized lockfile format version in either document, a workspace entry with no importer or an importer with no workspace entry, a referenced snapshot that has no entry, or a failed post-strip self-check. When neither file names the member it is a no-op. The self-check compares the result against the input and fails closed if a key reachable only from the member survived, or if a dangling reference or a snapshot lacking its `packages` base remains.

A scoped literal leak check, `pnpm-workspace-member`, backs it. The derived `excluded-refs` check matches excluded file paths, so it cannot see a lockfile importer key or a bare workspace entry; the literal check can. Neither sees a member-only package key, since none contains the member path, which is why the self-check exists.

**leak-check.** For each codified check (the ids in `.gaia/release-scrub.yml`), runs the pattern over the post-strip staging tree. Each check has a scope (path globs that determine which files to scan), an optional path-allowlist (files exempt from this check by design, e.g. the forensics redaction reference, which quotes the home-directory patterns it redacts), and an optional line-allowlist (regexes that exempt structural matches like filename literals or identifier fragments).

Four checks derive their match set instead of carrying a literal pattern. `wikilink-to-excluded` reads `.gaia/release-exclude` at scan time (resolved against the source repo, which still holds the excluded pages the staging tree drops) and flags any `[[…]]` in a shipped wiki page that resolves to a release-excluded slug. Every `.md` exclude contributes its slug, and every bare-directory exclude walks for the entity pages and dated audit artifacts beneath it, so the excluded-slug set tracks the manifest automatically and a newly excluded page is caught without editing the check. `excluded-workflow-ref` covers the same class for `.github/workflows/`, a directory no path alternation can blanket because some workflows ship and some do not. It reads `.gaia/release-exclude` and flags references in shipped surfaces to any excluded `.github/workflows/*.yml`, a workflow that never reaches an adopter. A newly excluded maintainer-only workflow is covered with no config edit.

`excluded-refs` covers every other release-excluded reference. It derives its token set from `.gaia/release-exclude` and the source repo's tracked files: each tracked excluded path, a slash command for each excluded skill, each excluded agent name, and, in Markdown only, the basename of each excluded code file (`.ts`, `.sh`, `.mjs`, or an extensionless executable) that no shipped file shares. It skips untracked local state and root governance files, which adopters have their own of, and leaves `.github/workflows/` to `excluded-workflow-ref`. A `ref-opt-out` list subtracts paths excluded only to withhold GAIA's own copy, such as `.github/CODEOWNERS`, which `/gaia-init` writes for the adopter. Deriving the set is the point: a hand-kept path alternation drifts, missing newly excluded files while still naming paths that are gone. Prose that names a maintainer-only concept with no token in it stays out of its reach.

Every run also reports, as a warning that never fails the build, each `line-allowlist` or `ref-opt-out` entry that matched nothing. A stale entry otherwise sits unnoticed and quietly exempts whatever later matches it.

`excluded-titles` catches a subtler leak: bare prose, not a link. It fails the build when a shipped `wiki/**` page names a release-excluded page's title as a bare Title-Case mention rather than a `[[wikilink]]`, a backticked path, or text inside a fenced code block or a stripped maintainer-only block, which would otherwise reach an adopter as a dangling pointer to a page their clone never received. Its title set derives at scan time from the `.md` page basenames named in `.gaia/release-exclude` (case-preserving, page-basenames only), minus a config-declared opt-out for known generic titles, and it matches case-sensitively and whole-token while skipping wikilink, backtick, and fenced spans. Fenced-code-block state is a per-line toggle: each fence delimiter flips it.

Non-empty match in any check fails the build with a structured leak report.

### `gaia-maintainer release runtime-deps --staging <dir>`

Walks `.gaia/statusline/**/*.sh`, `.gaia/cli/templates/**/*.sh`, `.gaia/scripts/**/*.sh`, `.claude/hooks/**/*.sh`, `.github/actions/**/*.sh`, `.github/audit/**/*.sh` inside the staging tree, extracts repo-relative path constants, and verifies each is a shipped path (in `.gaia/manifest.json`), an adopter-owned sentinel (`ADOPTER_OWNED_SENTINELS` in `.gaia/cli/src/release/runtime-deps-shipped.ts`), a scaffold-only file (`SCAFFOLD_ONLY_PATHS` in `.gaia/cli/src/wiki/dead-paths.ts`), a directory with at least one shipped file beneath it (the shape a scan-glob directory decays to when a script globs it, e.g. `.claude/hooks/*.sh`), a runtime-allocated path on adopter machines (`.gaia/local/`, which covers its `cache/` subtree, `.claude/worktrees/`, `.claude/agent-memory/`, `.claude/audit/`), or an exact token in `PROSE_PATH_ALLOWLIST` (`.gaia/cli/src/release/runtime-deps-allowlist.ts`).

Extraction stops at the first character that cannot appear in a path, so a reference carrying a glob, a brace expansion, or a variable yields whatever precedes the pattern. Where the pattern opens at a directory boundary that remainder is already the directory token above. Where it opens mid-basename (`.claude/agents/code-audit-*.md`) the remainder is a fragment of a family of names rather than a path, so it is reduced to the directory holding the family and checked as that same directory token. Both shapes therefore ask one question: does the directory this family lives in ship? A script may name a file family by pattern without the scan reading the fragment as a dependency, while a family sourced from a release-excluded directory is still a leak.

Anything else is a runtime-dependency leak, a shipped caller pointing at a release-excluded callee. It catches runtime references the scrub's `excluded-refs` check misses, such as a path behind a `$VAR/` prefix.

## Marker discipline

Relying on the single maintainer to wrap maintainer-only blocks consistently is acceptable for now. If the project grows multiple maintainers, revisit this: review must then enforce the convention.

The markers are HTML comments to keep them invisible in rendered Markdown (Obsidian, GitHub previews) while remaining trivially line-grep-able.

In a `#`-comment file the paragraph separator is a bare `#` line, and a block placed between two of them strips to both, so the adopter copy carries a doubled separator where a block it cannot see used to be. **The block owns the separator that introduces it**: the start marker comes first and the bare `#` sits on the next line, inside the markers. Exactly one separator survives, and deleting the block leaves the surrounding prose correctly separated, which is what the strip does. A block already sitting mid-paragraph or mid-list introduces nothing and needs no separator of its own. `.gaia/tests/distribution/02-marker-strip.sh` asserts the strip's outcome against the staged tree (no marker fragment survives, every file with a block shrinks, none reaches zero bytes) but does not check for a doubled separator, so the convention is held by how a block is authored.

## What it does NOT catch

The scrub is lexical. Outside its reach:

- **Runtime references `excluded-refs` misses**, such as a path behind a `$VAR/` prefix: caught by `runtime-deps`, not scrub.
- **Behaviorally maintainer-only logic**: code that calls a release-excluded source path through dynamic require / variable string concatenation. The bundle architecture (esbuild bundles `.gaia/cli/src/` into the shipped binary; nothing else imports from `src/`) makes this unlikely in practice but is not prevented by the scrub.

## How to extend

When a new leak class is identified:

1. Add a codified detection pattern to `.gaia/release-scrub.yml` (for lexical patterns) or `runtime-deps` (for runtime references).
2. Add prior occurrences to `.gaia/cli/health/taxonomy.md` so future free-form audits prime off the baseline.
3. If the new check requires structural exceptions, expand the line-allowlist or path-allowlist with explicit regexes; never accept a generic "skip this file" without rationale.

## See also

- [[Release Workflow]]: full release sequence; this ADR covers only the bundle-time enforcement step.
- [[Update Workflow]]: adopter-side consumption of the bundle.
