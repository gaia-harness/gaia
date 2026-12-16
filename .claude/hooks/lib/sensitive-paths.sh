#!/usr/bin/env bash
# Path predicates for the read-side secret guard: which paths are dotenv files
# and which are key, certificate or credential files.
#
# Sourced by .claude/hooks/block-sensitive-read.sh after lib/reader-operands.sh,
# whose gaia_reader_strip_quotes both predicates call. Does no work at source
# time.

# Dotenv path definition: the basename (after stripping surrounding quotes)
# matches .env or .env.<token>(.<token>)*, and is not exactly .env.example.
#
# A GLOB SPELLING OF THE SAME READ COUNTS TOO. `cat .env*` and `cat .env.*` each
# dump every dotenv file in the directory, the exempt one included, so a glob
# metacharacter after the .env stem is denied on the same terms as the literal
# path. The secret predicate gets this for free because it matches with `case`
# globs; this one matches a regex, which no metacharacter satisfies, so it has
# to say so in a second arm.
is_dotenv_path() {
  local candidate_path="$1" base
  candidate_path=$(gaia_reader_strip_quotes "$candidate_path")
  [[ -n "$candidate_path" ]] || return 1
  base=$(basename -- "$candidate_path")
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
  local candidate_path="$1" base lower
  candidate_path=$(gaia_reader_strip_quotes "$candidate_path")
  [[ -n "$candidate_path" ]] || return 1

  base=$(basename -- "$candidate_path")
  case "$base" in
    *.key | *.pem) return 0 ;;
  esac

  # A TypeScript file whose name mentions credentials is source or tests about
  # them (a login test named for invalid credentials), not a credential store;
  # no tool writes a secret store under those extensions. Markdown is not
  # excepted: a hand-written credentials note would be one.
  # A secrets/ directory below still denies one.
  lower=$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]')
  case "$lower" in
    *.ts | *.tsx | *.mts | *.cts) ;;
    *credential*) return 0 ;;
  esac

  # A `secrets` directory anywhere on the path. The leading and trailing slashes
  # make the comparison segment-bounded, so `mysecrets/` and `secrets-old/` do
  # not match while `a/secrets/b/c` does.
  case "/$candidate_path/" in
    */secrets/*) return 0 ;;
  esac

  return 1
}
