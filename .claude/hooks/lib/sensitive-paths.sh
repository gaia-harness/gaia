#!/usr/bin/env bash
# Path predicates for the read-side secret guard: which paths are dotenv files
# and which are key, certificate or credential files.
#
# Sourced by .claude/hooks/block-sensitive-read.sh after lib/reader-operands.sh,
# which loads the quote stripping both predicates use (lib/reader-quotes.sh).
# Does no work at source time.

# Every path either predicate matches, and every `env` or `printenv` dump, holds
# a word of GAIA_SENSITIVE_WORDS in some letter case. Text holding none,
# with its quotes removed and its wrapped lines joined, needs no judging: the
# hook skips a whole command, and each segment, on that. A new secret class adds its word to
# _GAIA_SECRET_PATH_WORDS, because is_secret_path allows a path holding none of
# those; any other new class adds its word to GAIA_SENSITIVE_WORDS.
_GAIA_SECRET_PATH_WORDS=(.key .pem credential secrets)
GAIA_SENSITIVE_WORDS=(env ${_GAIA_SECRET_PATH_WORDS[@]+"${_GAIA_SECRET_PATH_WORDS[@]}"})

# gaia_names_sensitive_word <text>: whether the text holds one of those words.
gaia_names_sensitive_word() {
  _gaia_ignoring_case _gaia_names_any_word "$1" ${GAIA_SENSITIVE_WORDS[@]+"${GAIA_SENSITIVE_WORDS[@]}"}
}

# _gaia_names_any_word <text> <word>...: the same, for the words given.
_gaia_names_any_word() {
  local text="$1" word
  shift
  for word in "$@"; do
    case "$text" in *"$word"*) return 0 ;; esac
  done
  return 1
}

# _gaia_ignoring_case <function> <argument>...: the function's status, with its
# `case` and `[[ ]]` matches ignoring letter case. The default macOS filesystem
# does, so `.ENV` names the same file as `.env`.
_gaia_ignoring_case() {
  local status=0 was_set=1
  shopt -q nocasematch || was_set=0
  shopt -s nocasematch
  "$@" || status=$?
  [ "$was_set" -eq 1 ] || shopt -u nocasematch
  return "$status"
}

# Set the caller's candidate_path to the path without surrounding quotes and its
# base to the last component; return 1 for an empty path. A long command asks
# this of hundreds of operands, so it forks only for a path that basename may
# read differently from a cut at the last slash, or a long one, which macOS
# basename can refuse.
_gaia_split_candidate() {
  case "$1" in
    */ | */[\"\'] | *$'\n'*)
      candidate_path=$(gaia_reader_strip_quotes "$1")
      base=$(basename -- "$candidate_path")
      ;;
    *)
      gaia_reader_set_stripped "$1"
      candidate_path=$GAIA_READER_STRIPPED
      if [ "${#candidate_path}" -lt 200 ]; then
        base=${candidate_path##*/}
      else
        base=$(basename -- "$candidate_path")
      fi
      ;;
  esac
  [ -n "$candidate_path" ]
}

# Dotenv path definition: the basename (after stripping surrounding quotes)
# matches .env or .env.<token>(.<token>)*, and is not exactly .env.example, in
# any letter case.
#
# A GLOB SPELLING OF THE SAME READ COUNTS TOO. `cat .env*` and `cat .env.*` each
# dump every dotenv file in the directory, the exempt one included, so a glob
# metacharacter after the .env stem is denied on the same terms as the literal
# path. The secret predicate gets this for free because it matches with `case`
# globs; this one matches a regex, which no metacharacter satisfies, so it has
# to say so in a second arm.
is_dotenv_path() {
  _gaia_ignoring_case _gaia_is_dotenv_path "$1"
}

_gaia_is_dotenv_path() {
  local candidate_path base
  case "$1" in *.env*) ;; *) return 1 ;; esac
  _gaia_split_candidate "$1" || return 1
  if [[ "$base" =~ ^\.env(\.[A-Za-z0-9_-]+)*$ ]]; then
    [[ "$base" == ".env.example" ]] && return 1
    return 0
  fi
  case "$base" in
    .env*[*?[]*) return 0 ;;
  esac
  return 1
}

is_secret_path() {
  _gaia_ignoring_case _gaia_is_secret_path "$1"
}

# The two predicates for program or search text, where a word such as `/Secrets/`
# is a pattern: letter case counts, except in a credential file's name.
is_dotenv_text() {
  _gaia_is_dotenv_path "$1"
}

is_secret_text() {
  _gaia_is_secret_path "$1"
}

# A TypeScript file whose name mentions credentials is source or tests about
# them (a login test named for invalid credentials), not a credential store;
# no tool writes a secret store under those extensions. Markdown is not
# excepted: a hand-written credentials note would be one.
_gaia_is_credential_name() {
  case "$1" in
    *.ts | *.tsx | *.mts | *.cts) return 1 ;;
    *credential*) return 0 ;;
  esac
  return 1
}

_gaia_is_secret_path() {
  local candidate_path base
  _gaia_ignoring_case _gaia_names_any_word "$1" ${_GAIA_SECRET_PATH_WORDS[@]+"${_GAIA_SECRET_PATH_WORDS[@]}"} || return 1
  _gaia_split_candidate "$1" || return 1
  case "$base" in
    *.key | *.pem) return 0 ;;
  esac

  # A secrets/ directory below still denies a TypeScript file.
  _gaia_ignoring_case _gaia_is_credential_name "$base" && return 0

  # A `secrets` directory anywhere on the path. The leading and trailing slashes
  # make the comparison segment-bounded, so `mysecrets/` and `secrets-old/` do
  # not match while `a/secrets/b/c` does.
  case "/$candidate_path/" in
    */secrets/*) return 0 ;;
  esac

  return 1
}
