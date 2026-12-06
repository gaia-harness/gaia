---
globs:
  - "**/*.sh"
  - "**/*.bats"
  - ".claude/hooks/**"
  - ".claude/settings.json"
  - ".githooks/**"
audience: all
---
For shell files, bats suites, Claude hooks, git hooks and `.claude/settings.json`, also check for these defects:

1. An unquoted `$var`, `$(cmd)` or `$@` expansion that word-splits or globs on a real input (a path with a space, a `*`), so the command acts on the wrong tokens.
2. A command whose failure is not checked (no `set -e` or `pipefail` on that path, a pipeline hiding the left side's status), so a wrong or empty result flows into a later write or verdict.
3. A guard that defaults the wrong way: a merge or permission gate that allows on missing input or an internal error, or a session hook that exits non-zero on its own internal error.
4. A bash 4+ construct or GNU-only flag (`declare -A`, `mapfile`, `${v^^}`, `sed -i` with no suffix, `date -d`, `grep -P`) in a script that runs on macOS bash 3.2 and BSD tools.
5. A hook that acts on an empty stdin JSON field read with no default, or builds its decision JSON by string interpolation so a quote breaks or injects into it.
6. A changed exit code, verdict line, function name or hook path that an unchanged caller still depends on (a sourced library's caller, a `settings.json` command, a bats suite pinning stdout).
7. A bats assertion that cannot fail (a `!`-negated non-final line, a bare `[[ ]]` under bash 3.2, a needle the usage text satisfies), or an assertion removed, loosened or skipped without saying why.
8. A `.claude/settings.json` change that drops or narrows a hook registration or matcher, drops a deny or ask rule, or broadens an allow rule.
