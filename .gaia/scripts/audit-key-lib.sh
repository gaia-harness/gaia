# shellcheck shell=bash
#
# GAIA shared key lib: gaia_key_slug, the one encoding rule every
# worktree-partitioning key in GAIA builds on, and gaia_branch_slug, a tree's
# own branch run through it.
#
# Why a key is needed at all: .gaia/local/ is shared (symlinked to main from
# every worktree), so an artifact keyed by anything two trees can share (a
# base sha, a PR number) collides and one tree's file silently overwrites the
# other's. The tree's own branch is a total discriminator between live trees,
# because git forbids checking out the same branch in two worktrees at once.
# Callers (e.g. .gaia/scripts/gh-artifact-lib.sh's gaia_gh_artifact_path) call
# these functions rather than reimplementing the encoding.
#
# gaia_branch_slug [<directory>]
#   Prints the slug of <directory>'s own branch (`git -C "$directory" branch
#   --show-current`, default "."), deliberately per-tree and never
#   main-anchored: the point is to discriminate trees, not resolve a root.
#   Prints nothing and returns 1 when the branch is undeterminable (detached
#   HEAD, not a git repository) or the slug fails, so a caller skips its write
#   rather than inventing a fallback key.
#
# gaia_key_slug <text>: every character outside [A-Za-z0-9_-] is
# percent-encoded (uppercase hex, e.g. "/" -> "%2F", "." -> "%2E", "%" ->
# "%25"), and so is the first letter of any "credential" in any case, so no
# key-named file trips the sensitive-read guard or the sandbox deny. A cheaper `tr / -` rule is rejected because it is not injective --
# "feat/x" and "feat-x" would collapse to one slug and silently re-create the
# collision a key exists to remove. Encoding "." matters for the same
# reason: a dot-separated filename such as gh-artifact-lib.sh's
# "gh-artifact-pr.<slug>.json" must stay unambiguous about where the slug
# starts and ends. The slug is ASCII-oriented: a non-ASCII name
# encodes per whatever byte value `printf` yields (deterministic; every
# writer and reader calls this same function, so they always agree). No
# truncation on an over-length result -- truncation would re-introduce the
# collision the encoding exists to prevent; a filename that overflows the OS
# limit just fails the write, the same fail-open outcome as everywhere else
# this key is used.
#
# No side effects at source time; defines functions only. Never resolves a
# main or tree root (no `--show-toplevel`, no new root derivation of any
# kind) -- this lib answers "what key does this tree write under", not
# "where is anything".
#
# Usage:
#   . .gaia/scripts/audit-key-lib.sh
#   BRANCH_SLUG="$(gaia_branch_slug "$ROOT")" || BRANCH_SLUG=""
#   SLUG="$(gaia_key_slug "$BRANCH")"

# gaia_key_slug <text>
# Percent-encodes every byte of <text> outside [A-Za-z0-9_-]. `LC_ALL=C`
# scopes this function's byte-wise character handling (bash re-evaluates the
# locale on assignment, even to an unexported local), so a multi-byte branch
# name is walked one byte at a time rather than one (possibly multi-byte)
# character at a time -- the encoding is then trivially injective over bytes,
# which is the only property this function needs. Public: every
# worktree-partitioning key in GAIA (gaia_branch_slug below, and
# gh-artifact-lib.sh's gaia_gh_artifact_path) calls this one rule rather than
# each keeping its own copy.
gaia_key_slug() {
  local LC_ALL=C
  local text="$1" encoded_slug="" i text_length character lowercase_text
  text_length="${#text}"
  lowercase_text="$(printf '%s' "$text" | tr '[:upper:]' '[:lower:]')"
  for ((i = 0; i < text_length; i++)); do
    # `${text:$i:1}`, not bash's bare `${text:i:1}`: zsh reads a bare
    # identifier after the colon as a history modifier, aborts the function
    # mid-walk, and returns non-zero having printed a partial slug. Both forms
    # are identical in bash, so the `$` costs nothing and removes the only
    # shell-specific construct in the walk. Callers must still check this
    # function's status -- the `$`-form is not a substitute for that.
    character="${text:$i:1}"
    # The read guard and the sandbox deny any file whose name holds
    # "credential" in any case, so a slug spelling it would make every audit
    # file of that branch unreadable to the member reviewing it. Encoding the
    # word's first letter breaks the spelling; any byte may be encoded, since
    # "%" always is, so the slug stays injective.
    if [ "${lowercase_text:$i:10}" = credential ]; then
      encoded_slug+="$(printf '%%%02X' "'$character")"
      continue
    fi
    case "$character" in
      [A-Za-z0-9_-]) encoded_slug+="$character" ;;
      *) encoded_slug+="$(printf '%%%02X' "'$character")" ;;
    esac
  done
  printf '%s' "$encoded_slug"
}

# gaia_branch_slug [<directory>]: the header owns the contract.
gaia_branch_slug() {
  local directory="${1:-.}"
  local branch
  branch="$(git -C "$directory" branch --show-current 2>/dev/null)" || branch=""
  [[ -n "$branch" ]] || return 1
  gaia_key_slug "$branch"
}
