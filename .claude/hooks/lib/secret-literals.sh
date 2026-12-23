#!/usr/bin/env bash
# Shape rules for the secret-content write guard: which text looks like a
# secret, and which quoted literals JavaScript and TypeScript give to a
# suspicious name.
#
# Sourced by .claude/hooks/block-secrets-write.sh. Runs no process per
# line, so a file with many matching lines cannot outrun the hook's timeout.

# One pattern for a run of 13+ alphanumerics that mixes letters and digits: a
# letter beside a digit, at each place it can take in 13 characters. Cutting
# runs off the front of a long text instead takes quadratic time in bash.
secret_shape_pattern=""
for ((leading = 0; leading <= 11; leading++)); do
  secret_shape_pattern+="${secret_shape_pattern:+|}[A-Za-z0-9]{$leading}([A-Za-z][0-9]|[0-9][A-Za-z])[A-Za-z0-9]{$((11 - leading))}"
done
unset leading

# secret_shaped <text>: 0 when the text holds such a run. Prose does not take
# that shape. Its honest limit: an all-letter secret clears it, and so does
# anything under 13 characters.
secret_shaped() { [[ "$1" =~ $secret_shape_pattern ]]; }

# The endings that make a name suspicious, for the hook's dotenv rule and for the
# literals below.
secret_name_endings='_TOKEN|_SECRET|_KEY|_PASSWORD'

# A literal counts in two forms: a const / let / var declaration, and an object
# property, its name quoted or not. A property has no space before its colon,
# which tells it from a ternary. The names are the endings above, their
# lowercase, camelCase and hyphenated forms, `token`, `secret`, `password` or
# `apikey` alone, and `apikey` after a `_` or `-`. The literal is judged by
# secret_shaped alone, since `const STORAGE_KEY = 'theme'` is ordinary code.
#
# What this does not catch: whatever secret_shaped clears, any other name that
# joins its words in one case, such as `authtoken`, a camelCase name ending in
# `Apikey`, a class field, a JSX attribute (`apiKey="..."`), a later assignment,
# a second declarator, a default value (`function connect(apiKey = '...')`,
# `const {apiKey = '...'} = options`), a call argument
# (`headers.set('x-api-key', '...')`), a literal that is not the first thing
# after the `=` or `:`, and one that starts more than a line below it. The
# hook's shell and dotenv assignment rule does not catch a name ending in
# `_APIKEY`. An ordinary value with a 13+ run mixing letters and digits is
# refused.
#
# Speed is part of the guard, since a hook that outruns its timeout does not
# block. A property is matched from its name's ending, because a pattern that
# starts with an open-ended name takes quadratic time on a long unbroken line.
# grep cuts the matches out for the same reason: bash is that slow at cutting
# text off the front of such a line.
secret_literal_name_end="(${secret_name_endings}|-(TOKEN|SECRET|KEY|PASSWORD)|[_-](token|secret|key|password|apikey|Apikey|APIKEY)|[A-Za-z0-9_-](Token|Secret|Key|Password))"
secret_literal_whole_name='(token|secret|password|apikey|Token|Secret|Password|Apikey|TOKEN|SECRET|PASSWORD|APIKEY)'
secret_literal_target="((const|let|var)[[:space:]]+([A-Za-z0-9_\$]*${secret_literal_name_end}|${secret_literal_whole_name})[[:space:]]*(:[^=;]*)?=|(${secret_literal_name_end}|(^|[^A-Za-z0-9_\$])${secret_literal_whole_name})[\"']?:)[[:space:]]*"
# The caller runs `grep -noE` with this. It matches a target with its literal, a
# target that ends its line, and a literal that opens a line, where Prettier
# puts one too long to follow its target. A quoted property name also opens a
# line, so a colon after the closing quote rules that arm out. A literal beside
# its target needs no closing quote: a template literal can run past its line.
secret_literal_single="'([^'\\\\]|\\\\.)*"
secret_literal_double='"([^"\\]|\\.)*'
# shellcheck disable=SC2016 # the backtick is the pattern, not a substitution
secret_literal_template='`([^`\\]|\\.)*'
# shellcheck disable=SC2034 # read by the sourcing hook
secret_literal_match_pattern="${secret_literal_target}(${secret_literal_single}|${secret_literal_double}|${secret_literal_template}|\$)|^[[:space:]]*(${secret_literal_single}'|${secret_literal_double}\"|${secret_literal_template}\`)([^:]|\$)"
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
