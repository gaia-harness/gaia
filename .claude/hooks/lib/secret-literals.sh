#!/usr/bin/env bash
# Shape rules for the secret-content write guard: which text looks like a
# secret, and which quoted literals JavaScript and TypeScript give to a
# suspicious name.
#
# Sourced by .claude/hooks/block-secrets-write.sh. Runs no process, so a file
# with many matching lines cannot outrun the hook's timeout.

# secret_shaped <text>: 0 when the text carries a run of 13+ alphanumerics
# mixing letters and digits. Prose does not take that shape. Its honest limit:
# an all-letter secret clears it, and so does anything under 13 characters.
long_run_pattern='[A-Za-z0-9]{13,}'
secret_shaped() {
  local remaining_text=$1 run
  while [[ "$remaining_text" =~ $long_run_pattern ]]; do
    run=${BASH_REMATCH[0]}
    if [[ "$run" =~ [0-9] && "$run" =~ [A-Za-z] ]]; then return 0; fi
    remaining_text=${remaining_text#*"$run"}
  done
  return 1
}

# The endings that make a name suspicious, for the hook's dotenv rule and for the
# literals below.
secret_name_endings='_TOKEN|_SECRET|_KEY|_PASSWORD'

# A literal counts in two forms: a const / let / var declaration, and an object
# property, its name quoted or not. A property has no space before its colon,
# which tells it from a ternary. The names are the endings above and their
# camelCase forms. The literal is judged by secret_shaped alone, since
# `const STORAGE_KEY = 'theme'` is ordinary code.
#
# What this does not catch: whatever secret_shaped clears, a class field, a
# later assignment, a second declarator, a literal that is not the first thing
# after the `=` or `:`, and one that starts more than a line below it. An
# ordinary value with a 13+ run mixing letters and digits is refused.
#
# Speed is part of the guard, since a hook that outruns its timeout does not
# block. A property is matched from its name's ending, because a pattern that
# starts with an open-ended name takes quadratic time on a long unbroken line.
# grep cuts the matches out for the same reason: bash is that slow at cutting
# text off the front of such a line.
secret_literal_name_end="(${secret_name_endings}|[a-z0-9](Token|Secret|Key|Password))"
secret_literal_target="((const|let|var)[[:space:]]+[A-Za-z0-9_\$]*${secret_literal_name_end}[[:space:]]*(:[^=;]*)?=|${secret_literal_name_end}[\"']?:)[[:space:]]*"
# The caller runs `grep -noE` with this. It matches a target with its literal, a
# target that ends its line, and a literal that opens a line, where Prettier
# puts one too long to follow its target. A quoted property name also opens a
# line, so a colon after the closing quote rules that arm out. A literal beside
# its target needs no closing quote: a template literal can run past its line.
# shellcheck disable=SC2034 # read by the sourcing hook
secret_literal_match_pattern="${secret_literal_target}('[^']*|\"[^\"]*|\`[^\`]*|\$)|^[[:space:]]*('[^']*'|\"[^\"]*\"|\`[^\`]*\`)([^:]|\$)"
secret_literal_target_pattern="^${secret_literal_target}"
template_reference_pattern='\$\{[^}]*\}'

# find_secret_literal <matches>: 0 when one of the `<line number>:<match>` lines
# holds a secret-shaped literal given to a suspicious name, with that literal's
# match in secret_literal_match.
find_secret_literal() {
  local numbered_match line_number literal wrapped_line_number=0
  while IFS= read -r numbered_match; do
    [ -n "$numbered_match" ] || continue
    line_number=${numbered_match%%:*}
    secret_literal_match=${numbered_match#*:}
    literal=$secret_literal_match
    if [[ "$literal" =~ $secret_literal_target_pattern ]]; then
      literal=${literal#"${BASH_REMATCH[0]}"}
      wrapped_line_number=0
      if [ -z "$literal" ]; then
        wrapped_line_number=$line_number
        continue
      fi
    elif [ "$wrapped_line_number" -eq 0 ] || [ "$line_number" -ne $((wrapped_line_number + 1)) ]; then
      continue
    fi
    # A reference inside a template literal is a name, not secret material.
    while [[ "$literal" == *'`'* && "$literal" =~ $template_reference_pattern ]]; do
      literal=${literal/"${BASH_REMATCH[0]}"/ }
    done
    if secret_shaped "$literal"; then return 0; fi
  done < <(printf '%s\n' "$1")
  return 1
}
