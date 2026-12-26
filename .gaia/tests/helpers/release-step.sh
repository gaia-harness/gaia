# Shared by the suites that run /gaia-release steps from the skill's own text.
# shellcheck shell=bash

RELEASE_SKILL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/.claude/skills/gaia-release/SKILL.md"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.com
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.com

# Writes each bash block of the /gaia-release step numbered `$1` to its own file,
# `block-<n>.sh`, in the current directory.
step_blocks() {
  awk -v heading="### $1." '
    index($0, heading) == 1 { seen = 1; next }
    seen && !inside && /^##/ { exit }
    seen && /^```bash$/ { inside = 1; count++; next }
    inside && /^```$/ { inside = 0; next }
    inside { print > ("block-" count ".sh") }
  ' "$RELEASE_SKILL"
}

# Fills the placeholders a block leaves to the session, in every extracted block:
# `$1` is the sibling checkout, `$2` the version.
fill_placeholders() {
  local file
  for file in block-*.sh; do
    sed -e "s|/abs/path/to/create-gaia|$1|g" \
      -e "s|/abs/path/to/website|$1|g" \
      -e 's|<RELEASE_BRANCH>|release/9.9.9|g' \
      -e "s|<NEW_VERSION>|$2|g" \
      -e 's|<CG_N>|1|g' -e 's|<N>|1|g' "$file" > filled && cp filled "$file"
  done
}
