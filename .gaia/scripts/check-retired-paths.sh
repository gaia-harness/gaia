#!/usr/bin/env bash
# Retired-path gate. The React app and its frontend-only harness live under
# `apps/web/`. The root holds no `app/`, `test/`, `public/`, `.playwright/`,
# `.storybook/`, moved root config files, or moved `.claude/` units, and the
# old `frontend/` package root is retired as a whole. A hook, script, workflow,
# CLI string, rule glob, agent, skill, rule body, or wiki page that still cites
# one of those at the root is a coupling the move missed: it resolves to
# nothing, and a guard that resolves to nothing fails silently. This gate fails
# on any such citation unless the line is named in the committed allowlist with
# a reason. The deleted overlap pass's script, script folder and agent, the
# deleted test-design machinery and GAIA's 12 former command files are retired
# the same way (the last three tuning bullets below).
#
# Usage: check-retired-paths.sh [--root <dir>] [--allowlist <file>]
#
# Exit 0 clean. Exit 1 on a hit, a stale or malformed allowlist entry, or a
# tracked path under a retired root entry. Exit 2 on a usage error, a repo that
# cannot be listed, or an empty scan set (a scan of nothing never reports clean).
#
# Output lines:
#   RETIRED <file>:<line>: <text>   a retired-path citation with no allowlist entry
#   STALE-ALLOW <file> <needle>     an allowlist entry that matched no hit
#   BAD-ALLOW <line>: <why>         an allowlist row with no needle or no reason
#   TRACKED <path>                  git tracks a path under a retired root entry
#
# Scan set (tracked files only, read from `git ls-files -z`), two tiers:
#   Full tier, every retired token:
#     .claude/hooks/**, .gaia/scripts/** (not tests/ or fixtures/ directories),
#     .github/workflows/**, .github/actions/**, .github/**/*.sh,
#     .gaia/cli/src/** (not *.test.ts or __tests__/), .gaia/cli/templates/**,
#     .gaia/statusline/**, .gaia/setup-features.json,
#     .claude/agents/*.md, .claude/skills/**/*.md, both
#     `settings.json` files (`.claude/settings.json` and
#     `apps/web/.claude/settings.json`, their hook registrations), and
#     the frontmatter of .claude/rules/*.md and .claude/rules/maintainers/*.md
#     (the `paths:` globs).
#   `frontend/` tier, the retired package root and the 12 command files only:
#     the bodies of those rule files, `apps/web/.claude/**`, and every other
#     tracked Markdown file (`wiki/**`, root docs, `docs/**`, the migration
#     notes) except the frozen history file `CHANGELOG.md`. Tests and
#     fixtures directories are skipped here too. The rest of `apps/web/.claude/**` is
#     package-relative by contract and is not scanned for the other tokens.
#     `.claude/doctrine/*.md` is in this tier because it cites the web app's
#     paths package-relative.
#     The command-file check skips history: every line of
#     `.gaia/migrations/2.0.0.md`, and the lines of
#     `.gaia/cli/health/taxonomy.md` that contain `8th audit`.
#
# The gate itself is not scanned: its patterns and its tracked-path table spell
# every retired name by design.
#
# Allowlist: `.gaia/retired-paths-allowlist.tsv` by default, columns
# `file<TAB>needle<TAB>reason`. A hit is allowed when its file equals `file`
# and its line contains `needle`. Blank lines and lines starting with `#` are
# skipped.
#
# Token-boundary tuning decisions, each made against the tracked tree:
#   - `app/`, `test/`, `public/` must not follow a letter, digit, `_`, `.`, `/`
#     or `-`. A `/` before the word means a longer path (`apps/web/app/`,
#     `.gaia/cli/src/test/`, `$root/app/`), which is the package-relative or
#     nested form and not a root citation. Leaving `/` out of the boundary set
#     would flag every `apps/web/app/` citation.
#   - `.playwright/` and `.storybook/` use the same rule minus the `.` (the dot
#     is part of the token). A backslash also blocks the match, so a regex that
#     escapes the dot (`^apps/web/\.storybook/`) is read as the nested form. A
#     `#` blocks it too: `#.storybook/preview` is a package.json `imports`
#     subpath specifier that resolves inside the package, not a root path.
#   - A config name must also end at a non-word boundary, so `Dockerfiles` and
#     `.env.examples` do not trip. `Dockerfile.dockerignore` is blanked first: it
#     is the package-side name, not a retired one.
#   - The moved root config names (`vite.config.ts`, `tsconfig.json`, ...) must
#     not follow a letter, digit, `_`, `.`, `/` or `-`, so `.gaia/cli/tsconfig.json`,
#     `apps/web/vite.config.ts`, and `my.tsconfig.json` do not trip. `.dockerignore`
#     after `Dockerfile` (`Dockerfile.dockerignore`) does not trip for the same
#     reason: the dot token follows a letter.
#   - `public/internal`, `public/private`, `test/CI` and `test/describe` are English
#     (visibility, a test-or-CI pair, a test-or-describe pair) and are blanked
#     before matching.
#   - In code files (anything but Markdown) a comment-only line is skipped:
#     comments describe layouts package-relative by the repo convention, so they
#     cite `app/` without naming the root. A former command file has no such
#     package-relative form, so its citation counts in a comment too. Markdown has no comment form and is
#     scanned line by line. A code line carrying a trailing comment is scanned.
#   - `frontend/` must not follow a letter, digit, `_`, `.`, `\` or `-`, and not
#     `/` either: `code-audit-frontend/` and `apps/web/frontend/` are other
#     names, not the retired root.
#   - The `.claude/` unit citations trip unless the text before them ends in
#     `apps/web/` or a `<path>/` placeholder, so an absolute or variable-prefixed root citation
#     (`$root/.claude/skills/tailwind`) is caught while
#     `apps/web/.claude/skills/tailwind` is not.
#   - The retired overlap-pass paths (`.gaia/scripts/overlap-check.sh`,
#     `.gaia/scripts/overlap/`, `.claude/agents/overlap-evaluator.md`,
#     `.claude/skills/gaia/references/overlap-pass.md`) are exact tokens in the
#     full tier, so the word "overlap" elsewhere never trips.
#   - The retired test-design pieces are full-tier tokens too: the drift-check
#     and test-table references, the `test-honesty-checker` agent (by bare name,
#     which also covers its path), the merge-gate and row-grant hooks, the drift
#     script, `requirement-keys.sh`, the whole `.gaia/scripts/test-design/`
#     folder, the two spec self-review references and the table's own
#     artifacts. A path token must not follow a letter, digit, `_` or `-`.
#     The bare `tests.json` and `tests.approved.json` match only where not
#     preceded by `-`, a letter, a digit, `_` or `.` and not followed by a word
#     character, so the kept record name `security-tests.jsonl` never trips.
#   - GAIA's 12 command files are retired by name, because they are skills now.
#     Text may still name the `.claude/commands/` folder: a project may keep
#     its own command files there, and GAIA protects and lints them. GAIA's own
#     tree tracks none.
#
# Bash 3.2 compatible; BSD and GNU tools.
set -u

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root=""
allowlist=""

usage() {
  printf 'usage: check-retired-paths.sh [--root <dir>] [--allowlist <file>]\n' >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      [ "$#" -ge 2 ] || usage
      root="$2"
      shift 2
      ;;
    --allowlist)
      [ "$#" -ge 2 ] || usage
      allowlist="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

[ -n "$root" ] || root="$(cd "$script_directory/../.." && pwd)"
[ -d "$root" ] || {
  printf 'check-retired-paths: --root %s is not a directory\n' "$root" >&2
  exit 2
}
root="$(cd "$root" && pwd)"
[ -n "$allowlist" ] || allowlist="$root/.gaia/retired-paths-allowlist.tsv"

temporary_directory="$(mktemp -d "${TMPDIR:-/tmp}/check-retired-paths.XXXXXX")" || {
  printf 'check-retired-paths: cannot create a temporary directory\n' >&2
  exit 2
}
trap 'rm -rf "$temporary_directory"' EXIT

tracked_list="$temporary_directory/tracked"
if ! git -C "$root" -c core.quotepath=false ls-files -z >"$tracked_list" 2>"$temporary_directory/git-error"; then
  printf 'check-retired-paths: git could not list the tracked files in %s: %s\n' "$root" "$(cat "$temporary_directory/git-error")" >&2
  exit 2
fi

scan_list="$temporary_directory/scan"
: >"$scan_list"
frontend_only_list="$temporary_directory/scan-frontend-only"
: >"$frontend_only_list"
tracked_hits="$temporary_directory/tracked-hits"
: >"$tracked_hits"

while IFS= read -r -d '' tracked_path; do
  case "$tracked_path" in
    frontend/* | app/* | test/* | public/* | .playwright/* | .storybook/* | \
      vite.config.ts | vitest.config.ts | playwright.config.ts | react-router.config.ts | \
      stylelint.config.mjs | knip.config.ts | doctor.config.ts | tsconfig.json | Dockerfile | \
      .env.example | eslint.config.mjs | .lintstagedrc.json | .dockerignore | \
      .claude/skills/a11y-fixes/* | .claude/skills/eslint-fixes/* | .claude/skills/gaia-react-perf/* | \
      .claude/skills/new-component/* | .claude/skills/new-hook/* | .claude/skills/new-route/* | \
      .claude/skills/new-service/* | .claude/skills/playwright-cli/* | .claude/skills/react-code/* | \
      .claude/skills/skeleton-loaders/* | .claude/skills/tailwind/* | .claude/skills/typescript/* | \
      apps/web/.claude/skills/typescript/* | \
      .claude/rules/accessibility.md | .claude/rules/api-service.md | .claude/rules/design-baseline.md | \
      .claude/rules/i18n.md | .claude/rules/playwright.md | .claude/rules/react-router-docs.md | \
      .claude/rules/routes.md | .claude/rules/state-pattern.md | .claude/rules/storybook.md | \
      .claude/rules/tailwind.md | .claude/instructions/add-locale.md | .claude/instructions/remove-i18n.md | \
      .claude/agents/code-audit-frontend/* | .claude/commands/*)
      printf 'TRACKED %s\n' "$tracked_path" >>"$tracked_hits"
      ;;
  esac
  case "$tracked_path" in
    .gaia/scripts/check-retired-paths.sh | .gaia/scripts/tests/* | .gaia/scripts/*/tests/* | .gaia/scripts/fixtures/* | .gaia/scripts/*/fixtures/*) continue ;;
    .gaia/cli/src/*.test.ts | .gaia/cli/src/*/__tests__/* | .gaia/cli/src/__tests__/*) continue ;;
  esac
  case "$tracked_path" in
    .claude/hooks/* | .gaia/scripts/* | .github/workflows/* | .github/actions/* | .github/*.sh | \
      .gaia/cli/src/* | .gaia/cli/templates/* | .claude/rules/*.md | .claude/agents/*.md | .claude/skills/*.md | \
      .gaia/statusline/* | .gaia/setup-features.json | \
      .claude/settings.json | apps/web/.claude/settings.json)
      printf '%s\n' "$tracked_path" >>"$scan_list"
      continue
      ;;
  esac
  case "$tracked_path" in
    CHANGELOG.md) continue ;;
    */tests/* | */fixtures/* | */__tests__/*) continue ;;
    apps/web/.claude/* | *.md) printf '%s\n' "$tracked_path" >>"$frontend_only_list" ;;
  esac
done <"$tracked_list"

if [ ! -s "$scan_list" ]; then
  printf 'check-retired-paths: the scan set is empty under %s; nothing was checked\n' "$root" >&2
  exit 2
fi

awk_program='
function trim_text(text) {
  gsub(/^[ \t]+|[ \t]+$/, "", text)
  return text
}
function frontend_hit(line) {
  return (line ~ /(^|[^A-Za-z0-9_.\\\/-])frontend\//)
}
function command_file_hit(line) {
  return (line ~ /(^|[^A-Za-z0-9_-])\.claude\/commands\/(distribution-vet|gaia-cleanse|gaia-codify|gaia-debt|gaia-fitness|gaia-forensics|gaia-init|gaia-next|gaia-release|gaia-residue|gaia-truth|setup-gaia)\.md/)
}
function command_history_line(path, line) {
  return (path == ".gaia/migrations/2.0.0.md" || (path == ".gaia/cli/health/taxonomy.md" && line ~ /8th audit/))
}
function hit_kind(line,    rest, offset, before, lead) {
  gsub(/public\/(internal|private)|test\/(CI|describe)|Dockerfile\.dockerignore/, "", line)
  if (line ~ /(^|[^A-Za-z0-9_.\\\/-])(app|test|public)\//) return 1
  if (line ~ /(^|[^A-Za-z0-9_#\\\/-])\.(playwright|storybook)\//) return 1
  if (line ~ /(^|[^A-Za-z0-9_.\\\/-])((vite|vitest|playwright|react-router|knip|stylelint|doctor)\.config\.[a-z]+|tsconfig\.json|\.lintstagedrc\.json|eslint\.config\.mjs|Dockerfile|\.dockerignore|\.env\.example)([^A-Za-z0-9_-]|$)/) return 1
  if (line ~ /(^|[^A-Za-z0-9_\/-])(\.gaia\/scripts\/overlap-check\.sh|\.gaia\/scripts\/overlap\/|\.claude\/agents\/overlap-evaluator\.md|\.claude\/skills\/gaia\/references\/overlap-pass\.md)/) return 1
  if (line ~ /(^|[^A-Za-z0-9_-])(\.claude\/skills\/gaia\/references\/(drift-check\.md|plan\/test-table\.md|spec\/self-review(-dispatch)?\.md)|\.claude\/hooks\/(test-design-merge-gate|test-row-grant)\.sh|\.gaia\/scripts\/(test-drift-check\.sh|spec\/requirement-keys\.sh|test-design\/))/) return 1
  if (line ~ /(^|[^A-Za-z0-9_-])test-honesty-checker/) return 1
  if (command_file_hit(line)) return 1
  if (line ~ /(^|[^A-Za-z0-9_.-])tests(\.approved)?\.json([^A-Za-z0-9_]|$)/) return 1
  rest = line
  offset = 0
  while (match(rest, /\.claude\/(skills\/(a11y-fixes|eslint-fixes|gaia-react-perf|new-component|new-hook|new-route|new-service|playwright-cli|react-code|skeleton-loaders|tailwind|typescript)|rules\/(accessibility|api-service|design-baseline|i18n|playwright|react-router-docs|routes|state-pattern|storybook|tailwind)\.md|instructions\/(add-locale|remove-i18n)\.md|agents\/code-audit-frontend\/)/)) {
    before = substr(line, 1, offset + RSTART - 1)
    if (before !~ /(apps\/web|<path>)\/$/) return 1
    offset += RSTART + RLENGTH - 1
    rest = substr(line, offset + 1)
  }
  return 0
}
BEGIN {
  FS = "\t"
  allow_count = 0
  bad = 0
  row = 0
  while ((getline entry < allowlist) > 0) {
    row++
    if (entry ~ /^[ \t]*$/ || entry ~ /^#/) continue
    count = split(entry, field, "\t")
    allow_file[allow_count] = field[1]
    allow_needle[allow_count] = field[2]
    reason = (count >= 3) ? field[3] : ""
    if (field[1] == "" || field[2] == "") {
      printf "BAD-ALLOW %d: a row needs a file and a needle\n", row
      bad = 1
    } else if (trim_text(reason) == "") {
      printf "BAD-ALLOW %d: the entry for %s has no reason\n", row, field[1]
      bad = 1
    }
    allow_used[allow_count] = 0
    allow_count++
  }
  close(allowlist)
  hits = 0
  total = 0
  while ((getline path < scan_list) > 0) paths[total++] = path
  close(scan_list)
  full_count = total
  while ((getline path < frontend_only_list) > 0) paths[total++] = path
  close(frontend_only_list)
  for (p = 0; p < total; p++) {
    path = paths[p]
    full = (p < full_count)
    is_rule = (path ~ /^\.claude\/rules\/(maintainers\/)?[^\/]+\.md$/)
    is_markdown = (path ~ /\.md$/)
    in_front = 0
    seen_open = 0
    line_number = 0
    while ((getline line < path) > 0) {
      line_number++
      if (is_rule) {
        if (line_number == 1 && line == "---") { in_front = 1; seen_open = 1; continue }
        if (in_front && line == "---") { in_front = 0; continue }
      }
      if (!is_markdown && line ~ /^[ \t]*(#|\/\/|\*|\/\*)/ && !command_file_hit(line)) continue
      if (full && (!is_rule || in_front)) {
        if (!hit_kind(line) && !frontend_hit(line)) continue
      } else {
        if (!frontend_hit(line) && !(command_file_hit(line) && !command_history_line(path, line))) continue
      }
      allowed = 0
      for (i = 0; i < allow_count; i++) {
        if (allow_file[i] == path && allow_needle[i] != "" && index(line, allow_needle[i]) > 0) {
          allowed = 1
          allow_used[i] = 1
        }
      }
      if (!allowed) {
        printf "RETIRED %s:%d: %s\n", path, line_number, line
        hits++
      }
    }
    close(path)
  }
  for (i = 0; i < allow_count; i++) {
    if (!allow_used[i] && allow_file[i] != "" && allow_needle[i] != "") {
      printf "STALE-ALLOW %s %s\n", allow_file[i], allow_needle[i]
      hits++
    }
  }
  if (hits > 0 || bad) exit 1
  exit 0
}
'

: >"$temporary_directory/allowlist-empty"
effective_allowlist="$allowlist"
[ -f "$effective_allowlist" ] || effective_allowlist="$temporary_directory/allowlist-empty"

status=0
(cd "$root" && awk -v allowlist="$effective_allowlist" -v scan_list="$scan_list" -v frontend_only_list="$frontend_only_list" "$awk_program" </dev/null) || status=1

if [ -s "$tracked_hits" ]; then
  LC_ALL=C sort "$tracked_hits"
  status=1
fi

if [ "$status" -eq 0 ]; then
  printf 'check-retired-paths: clean (%s files scanned)\n' "$(cat "$scan_list" "$frontend_only_list" | wc -l | tr -d ' ')"
fi
exit "$status"
