# /gaia-cleanse research (Stage 1)

Compare memory and the auto-loaded files with the wiki and write one report. **The wiki is the source of truth.** Whoever applies the report follows it literally and does not think about intent, so every action carries exact paths and exact text.

Contents: Set up; Step 0, Prune old reports; Step 1, Inventory; Step 2, Compare with the wiki; Step 3, Files over budget; Step 4, Report; End.

## Set up

```bash
PROJECT_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-$(pwd)}")"
MEMORY_DIR="$HOME/.claude/projects/$(echo "$PROJECT_ROOT" | sed 's/[^A-Za-z0-9-]/-/g')/memory"
AGENT_MEMORY_DIR="$HOME/.claude/agent-memory"
```

A scope hint narrows the work to the stores or files it names. It never changes the report format, the action types, the rules below or a single edit.

## Step 0, Prune old reports

Finished reports only: the newest five stay, and older ones go after 30 days. A `draft`, or a report with no status, always stays.

```bash
bash .gaia/scripts/knowledge-inventory.sh relocate-reports
if [ -d ".gaia/local/cleanse" ]; then
  ls -t .gaia/local/cleanse/KNOWLEDGE-*.md 2>/dev/null | while IFS= read -r f; do
    status="$(sed -n 's/^status:[[:space:]]*//p' "$f" 2>/dev/null | head -n1)"
    case "$status" in
      applied|applied-partial|scoped-applied|scoped-partial) printf '%s\n' "$f" ;;
    esac
  done | tail -n +6 | while IFS= read -r f; do
    if [ -n "$(find "$f" -mtime +30 -print 2>/dev/null)" ]; then
      rm -- "$f"
    fi
  done
fi
```

## Step 1, Inventory

```bash
.gaia/cli/gaia fitness inventory --json --root "$PROJECT_ROOT"
```

Work from every file it lists, and count nothing yourself. `<memory>/` in a path is `$MEMORY_DIR/`, and `<agent-memory>/` is `$AGENT_MEMORY_DIR/`. When it exits non-zero, or prints no JSON, print its error, write no report and stop.

The report's `store_counts:` is the output of:

```bash
.gaia/cli/gaia fitness inventory --json --root "$PROJECT_ROOT" | jq -r '[.stores | to_entries[] | "\(.key)=\(.value.count)"] | join(" ")'
```

## Step 2, Compare with the wiki

Take every file in the `memory`, `rules` and `claude_md` stores, search the wiki for two or three phrases from each entry, and give the file one class:

- **DUPLICATE**: the wiki holds the same fact. Delete the entry. A rule with a `paths:` glob may repeat the wiki, because it is there to load by itself; any other rule, and a CLAUDE.md file, links to the page instead.
- **PROMOTE**: lasting knowledge that only memory holds. Move it to a wiki page you name.
- **KEEP-LOCAL**: true for this machine or person only.
- **STALE**: it names a file, branch or feature that is gone. Start from the CLI's findings, the inventory's `memory.dead-path` ones and those of `.gaia/cli/gaia fitness check --json --scope all --only claudemd.dead-path --only rules.dead-path --only wiki.dead-paths` (`findings` and `upstream`), and confirm each in the repository.
- **CONFLICT**: it says the opposite of the wiki on the same subject. For an entry that prescribes or forbids an action, also search the wiki for the settings, policies and defaults that action touches: contradicting a default is a conflict, even with no phrase in common.
  - A memory entry: replace the contradicting line with a link to the page, or delete the entry when nothing else in it is worth keeping. The `reason` names the page, its lines and what the entry said.
  - A CLAUDE.md file, rule, skill, command or agent: no action. Record an out-of-scope finding, severity `major`, whose fix names the file to correct.
  - Never a conflict: a rule with a `paths:` glob that differs from the wiki.
- **NO-MATCH**: nothing in the wiki matches.

Two wiki pages that contradict each other, a repeat inside the wiki or a broken wiki link is an out-of-scope finding with the fix `run /gaia-wiki`. Two instruction files that contradict each other are not checked here: `/doctor prompt-audit` does that.

A rule with a line that starts `<!-- gaia-harden: promoted from recurring finding_class` is treated like any other rule, with one exception: it is not stale because its mistake stopped happening. Remove it only when the files its `paths:` covers are gone, when a lint rule, hook or test now enforces it, when another rule replaces it, or when it is a duplicate.

### Ownership (every action)

Classify every file an action would write, in one call: its `path`, or for a promote the `target_page` and, unless `source_action` is `keep`, the `source_path`.

```bash
bash .gaia/scripts/knowledge-inventory.sh classify <file>...
```

- **`project-memory`, `adopter`**: the action may be written. `owner:` is `adopter` when any of its files is, else `project-memory`.
- **Any other class**: no action. Add a line to the Summary's `Report-only` list: class, file, problem and what to do.
  - `third-party`: change it at its source; name the package or plugin.
  - `ignored`: ask the tool that installed it, or the machine's owner.
  - `user-memory`: every project on the machine shares it, so a person edits it by hand.
  - `gaia-shipped`: run `/update-gaia`, or `/gaia-forensics` when the latest release still has the problem.
- **The script fails**: no action on any file in the repository, only report lines. Quote its error in the Summary.
<!-- gaia:maintainer-only:start -->

In the GAIA source repo, what to do for `gaia-shipped` is "fix it in an ordinary pull request". One exception, while `.claude/rules/maintainers/harness-triage-threshold.md` exists: a cross-file action (`grounds: cross-file-duplicate`) on `gaia-shipped` files is written, with `owner: maintainer`.
<!-- gaia:maintainer-only:end -->

## Step 3, Files over budget

```bash
.gaia/cli/gaia fitness check --json --scope all --only claudemd.budget
```

Each finding, in `findings` or `upstream`, names a file and by how much it is over. For each, propose moving facts to the wiki, merging repeated sections, or splitting the file.

This and every other `fitness check` call: exit 0, or exit 1 with a JSON report, is a result. On anything else, print its error, write no report and stop.

## Step 4, Report

Write `$PROJECT_ROOT/.gaia/local/cleanse/KNOWLEDGE-<date '+%Y-%m-%d-%H%M'>.md` in this format, with the times from the shell. Every path in an action is absolute, with no variable in it.

````markdown
---
generated: {YYYY-MM-DD HH:MM}
generator: audit-knowledge stage-1 sonnet
status: draft
audit_hardened: false
scope: {the scope hint word for word, or full}
store_counts: {the output of the Step 1 command}
project_root: {PROJECT_ROOT}
memory_dir: {MEMORY_DIR}
agent_memory_dir: {AGENT_MEMORY_DIR}
git_head: {commit hash}
git_status_snapshot: |
  {output of git status --short}
---

# Knowledge Audit, {YYYY-MM-DD HH:MM}

## Summary

- Stores scanned: {N files, M words total}
- Actions proposed: {number of action blocks}
- Cross-store duplicates: {n}
- Auto-load total: {n words}
- Over-budget files: {list}
- Stale entries: {n}
- Conflicts: {n, memory against the wiki only}
- Instruction-file conflicts: not audited here; run `/doctor prompt-audit`
- Out-of-scope findings: {n} (filed as tech-debt issues by Stage 2)
- Applied scope: {the scope hint, or full}
- Report-only: {None., or one sub-bullet each}

## Step 2 coverage

- `{path exactly as the inventory prints it}`: {class}

## Actions

- [ ] `{shrink|promote|delete|delete-entry}-{nnn}`
  ```yaml
  {the block for its type, below}
  ```

## Out-of-scope findings

{None., or the entries below}
````

`## Step 2 coverage` has one line for every file in the `memory`, `rules` and `claude_md` stores. Without it, a clean report is not accepted.

### Action blocks

Every block has `owner:` right after `type:`. A `reason` is one line. All quoted text is exact, byte for byte.

**Delete** a whole file:

```yaml
type: delete
owner: {adopter | project-memory}
path: {absolute path}
reason: {the wiki page and lines that hold the same fact; for a stale entry, what is gone}
expect_sha256: {sha256 of the file now}
```

**Delete-entry**, one block of a file that stays:

```yaml
type: delete-entry
owner: {adopter | project-memory}
path: {absolute path}
expect: |
  {the block to remove, its heading included}
depends_on: {action id; leave the key out when nothing else removes the file}
reason: {…}
```

An index line, such as one in `MEMORY.md`, for a file that a promote or delete removes: `depends_on` names that action, so the line stays when the action is skipped.

**Shrink**, a passage replaced by a link:

```yaml
type: replace
owner: {adopter | project-memory}
path: {absolute path}
before: |
  {the passage now}
after: |
  {its replacement, usually a wiki link}
reason: {…}
```

### Promote

It moves text to a wiki page. `source_action` then removes the source file (`delete`), swaps one block in it (`replace`) or leaves it alone (`keep`). Lifting a section out of a file that stays is one promote with `source_action: replace`, never a promote plus a `shrink` on `source_path`.

```yaml
type: promote
owner: {the class of target_page decides: adopter for a page of the project's own wiki, a new page too}
source_path: {absolute path}
source_expect_sha256: {sha256 of the source now}
target_page: {absolute wiki path}
target_action: {append_section | insert_after_heading | create_new}
target_heading: {only for insert_after_heading}
target_expect: |
  {the text at the insertion point; leave out for create_new}
body: |
  {the text to insert, with frontmatter for create_new}
index_entry: {one line for wiki/index.md, or null}
source_action: {delete | replace | keep}
source_before: |
  {only for replace: the block to remove}
source_after: |
  {only for replace: what takes its place, usually a wiki link}
```

### Out-of-scope findings

A real, lasting problem that no action type can fix goes here, never only into your reply. Stage 2 files each as an issue. One entry each:

- `oos-{nnn}`

  ```yaml
  finding_class: {a known finding class, or holistic/unclassified, the usual one}
  path: {repo-relative path}
  line: {number}
  severity: {critical | major | minor; most are minor, two pages that contradict each other are major}
  failure_mode: {one line: what is wrong and what it leads to}
  suggested_fix: {one line}
  footprint: {narrow when the fix stays in one file, else wide}
  difficulty: {easy | medium | hard, by the rubric in .claude/skills/file-tech-debt/SKILL.md}
  security_sensitive: {true only when its content is a security concern or looks like a secret, else false}
  ```
<!-- gaia:maintainer-only:start -->

On the GAIA maintainer repository each entry also has, after `difficulty`:

```yaml
audience: {adopter | maintainer, by the rubric in .claude/skills/file-tech-debt/SKILL.md}
```
<!-- gaia:maintainer-only:end -->

## End

Print the report path, the number of actions of each type and how many old reports were pruned.
