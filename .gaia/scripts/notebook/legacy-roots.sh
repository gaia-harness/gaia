# shellcheck shell=bash
# The pre-notebook location of research, for the one-time move and the
# notebook library's move state. Sourced, never run: it defines functions
# only.
#
# This file is the one place outside the move script that spells the old
# root. Everything else asks these functions, so the retired-path check can
# hold every other library file to zero old-root text.
#
# Exit codes: 0 ok, 2 usage.

# gaia_notebook_legacy_root <research> <main_root>
#   Prints the absolute old root of that kind under <main_root>.
gaia_notebook_legacy_root() {
  local kind="${1:-}" main_root="${2:-}"
  [ "$kind" = research ] || return 2
  [ -n "$main_root" ] || return 2
  printf '%s\n' "$main_root/.gaia/local/$kind"
}

# gaia_notebook_legacy_prefix <research>
#   Prints the repo-relative old prefix, trailing slash included, for text
#   matching (a memory file or a document citing the old location).
gaia_notebook_legacy_prefix() {
  case "${1:-}" in
    research) printf '%s\n' ".gaia/local/$1/" ;;
    *) return 2 ;;
  esac
}
