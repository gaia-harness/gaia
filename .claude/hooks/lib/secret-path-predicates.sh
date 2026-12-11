#!/usr/bin/env bash
# Path predicates for the read-side secret guard.
#
# Sourced by .claude/hooks/block-sensitive-read.sh, which also sources
# lib/reader-operands.sh first for gaia_reader_strip_quotes_set. Defines
# functions and does no work at source time. Bash 3.2 compatible.
#
# The predicates start no process, because a `basename` or `tr` that cannot
# start would leave an empty name, which matches nothing and allows the read.
# Names are matched without case: the default macOS filesystem is
# case-insensitive, so `SECRETS/` and `server.KEY` are the files `secrets/` and
# `server.key` name.

[ -n "${GAIA_SECRET_PATH_PREDICATES_SH:-}" ] && return 0
GAIA_SECRET_PATH_PREDICATES_SH=1

# set_base_name <path>: the last component into base_name, trailing slashes off.
# One regex rather than `##*/`: bash 3.2's longest-prefix strip takes minutes on
# a long word with an early or no slash, and a hook past its timeout does not
# block. A regex that errors must not end the hook under `set -e`.
set_base_name() {
  if [[ "$1" =~ ^(.*/)?([^/]+)/*$ ]]; then
    base_name=${BASH_REMATCH[2]}
  else
    base_name=''
  fi
}

# Dotenv path definition, in any capitalization: the basename (after stripping
# surrounding quotes) matches .env or .env.<token>(.<token>)*, and is not
# .env.example.
#
# A GLOB SPELLING OF THE SAME READ COUNTS TOO. `cat .env*` and `cat .env.*` each
# dump every dotenv file in the directory, the exempt one included, so a glob
# metacharacter after the .env stem is denied on the same terms as the literal
# path. The secret predicate gets this for free because it matches with `case`
# globs; this one matches a regex, which no metacharacter satisfies, so it has
# to say so in a second arm.
is_dotenv_path() {
  local candidate_path="$1" verdict=1 restore_case='-u'
  gaia_reader_strip_quotes_set "$candidate_path"
  candidate_path=$GAIA_READER_UNQUOTED
  [[ -n "$candidate_path" ]] || return 1
  set_base_name "$candidate_path"
  # Restored to the caller's setting: a caller that keeps nocasematch on for its
  # own walk must still have it on afterwards.
  if shopt -q nocasematch; then restore_case='-s'; fi
  shopt -s nocasematch
  if [[ "$base_name" =~ ^\.env(\.[A-Za-z0-9_-]+)*$ ]]; then
    [[ "$base_name" == ".env.example" ]] || verdict=0
  else
    case "$base_name" in
      .env*[*?[]*) verdict=0 ;;
    esac
  fi
  shopt "$restore_case" nocasematch
  return "$verdict"
}

is_secret_path() {
  local candidate_path="$1" verdict=1 restore_case='-u'
  gaia_reader_strip_quotes_set "$candidate_path"
  candidate_path=$GAIA_READER_UNQUOTED
  [[ -n "$candidate_path" ]] || return 1

  set_base_name "$candidate_path"
  if shopt -q nocasematch; then restore_case='-s'; fi
  shopt -s nocasematch
  # A TypeScript file whose name mentions credentials is source or tests about
  # them (a login test named for invalid credentials), not a credential store;
  # no tool writes a secret store under those extensions. Markdown is not
  # excepted: a hand-written credentials note would be one.
  case "$base_name" in
    *.key | *.pem) verdict=0 ;;
    *.ts | *.tsx | *.mts | *.cts) ;;
    *credential*) verdict=0 ;;
  esac
  # A `secrets` directory anywhere on the path. The leading and trailing slashes
  # make the comparison segment-bounded, so `mysecrets/` and `secrets-old/` do
  # not match while `a/secrets/b/c` does. A `.ts` credentials file under one
  # still denies.
  if [ "$verdict" -ne 0 ]; then
    case "/$candidate_path/" in
      */secrets/*) verdict=0 ;;
    esac
  fi
  shopt "$restore_case" nocasematch
  return "$verdict"
}
