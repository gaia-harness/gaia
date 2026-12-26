# shellcheck shell=bash
# Sourced by debt-backlog.sh, which owns `die` and the hand-back record's
# contract: how a cited path is read from an issue and matched to a tree, and the
# read of the default branch's and the main checkout's trees. Sets
# path_definitions, the jq definitions both of that script's programs share.
#
# bash 3.2 safe; jq 1.6-compatible builtins only.

# shellcheck disable=SC2016,SC2034 # jq text, read by the sourcing script.
path_definitions='
  # The characters a body token stops at, as the inside of a regex class.
  def stops: "\\s`:\u0027\"()";
  def body_token:
    [ (.body // "") | match("([^" + stops + "]+):[0-9]+(?![0-9])"; "g") | .captures[0]
      | select(.string | contains("/") or contains(".")) ][0];
  def body_path: body_token | .string;
  # An absolute key path under one of $roots (one directory per line) is read
  # relative to the deepest, since a worktree can sit inside the main checkout.
  # A removed worktree is no longer listed, so its folder is dropped by shape.
  def repository_key($roots):
    if (.key | type) == "object" and (.key.path | type) == "string"
    then .key.path as $path
      | ([ $roots | split("\n")[] | select(. != "") | . + "/"
           | select(. as $root | $path | startswith($root)) ] | max_by(length)) as $root
      | if $root == null then .
        else .key.path = ($path | ltrimstr($root) | sub("^\\.claude/worktrees/[^/]+/"; "")) end
    else . end;
  def cluster_path:
    if (.key | type) == "object" and (.key.path | type) == "string" and (.key.path | length) > 0
    then .key.path else body_path end;
  def tree_objects($listing):
    reduce ($listing | split("\n")[] | select(. != "") | split("\t")) as $line
      ({}; .[$line[1]] = ($line[0] | split(" ")[2]));
  def names($path): ($path | ltrimstr("./")) as $plain | . == $plain or endswith("/" + $plain);
  # A body token stops at whitespace, so `dir/A B.md:1` yields `B.md`: the
  # longest tracked name with a space that ends where the body cites that token.
  def spaced_name($objects; $token):
    body_token as $found
    | (.body // "")[: (($found.offset // 0) + ($found.length // 0))] as $cited
    | [ $objects | keys_unsorted[] | select(contains(" ")) | split("/") as $parts
        | range(0; $parts | length) as $start | $parts[$start:] | join("/")
        | . as $name
        | select(contains(" ") and endswith($token)
            and ($name[:-($token | length)] | test("[" + stops + "]$"))
            and ($cited | endswith($name))) ]
    | max_by(length);
  # The cited path as $objects spells it, or null. The legacy package root maps
  # as in debt-path-probe.sh, held without a slash for the same reason.
  def cited_name($objects; $path):
    ($path | ltrimstr("./") | rtrimstr("/")) as $plain
    | (if (.key | type) == "object" and .key.path == $path then null
       else spaced_name($objects; $plain) end)
      // ([ ($plain, ($plain | sub("^[\\[*_<{~|]+"; "")))
            | ., (select(startswith("frontend" + "/")) | "apps/web/" + ltrimstr("frontend" + "/")) ] as $spellings
          # An exact path under any spelling beats a path that only ends in one.
          | first($spellings[] | select(. as $name | $objects | has($name)))
            // first($spellings[] | . as $name | select(any($objects | keys_unsorted[]; names($name)))))
      // null;
  def state_in($objects; $path):
    if $path == null then null
    else (cited_name($objects; $path) // $path | ltrimstr("./")) as $name
      | $objects[$name]
        // ([$objects | to_entries[] | select(.key | names($name)) | .value]
            | if length == 0 then "absent" else join(",") end)
    end;
'

# load_main_checkout: sets main_root, reference (the default branch's ref) and
# worktree_roots (every directory an absolute key path may start with), and
# writes the default branch's tree to $tree_file and the main checkout's HEAD
# tree to $checkout_file, one `<mode> <type> <object><tab><path>` line each.
# Returns non-zero when either tree cannot be read.
load_main_checkout() {
  local script_directory="${BASH_SOURCE[0]%/*}" default_branch from="${root_argument:-$PWD}" up
  [ "$script_directory" = "${BASH_SOURCE[0]}" ] && script_directory="."
  # shellcheck source=/dev/null
  . "$script_directory/main-root-lib.sh" || die "cannot load main-root-lib.sh"
  # shellcheck source=/dev/null
  . "$script_directory/usage-lib.sh" || die "cannot load usage-lib.sh"
  main_root="$(gaia_resolve_main_root "${root_argument:-$PWD}" 2>/dev/null)" || die "cannot resolve the main checkout"
  default_branch="$(gaia_usage_default_branch "$main_root")"
  reference="refs/remotes/origin/$default_branch"
  git -C "$main_root" show-ref --verify --quiet "$reference" || reference="refs/heads/$default_branch"
  temporary_directory="$(mktemp -d "${TMPDIR:-/tmp}/debt-backlog.XXXXXX")" || die "cannot create a temporary folder"
  tree_file="$temporary_directory/tree"
  checkout_file="$temporary_directory/checkout"
  # git prints physical paths; a key may spell this checkout through a symlink.
  # shellcheck disable=SC2034 # read by the sourcing script.
  worktree_roots="$(git -C "$main_root" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p'
    up="$(git -C "$from" rev-parse --show-cdup 2>/dev/null)" && cd "$from/$up" 2>/dev/null && pwd)"
  git -C "$main_root" -c core.quotePath=false ls-tree -r -t --full-tree "$reference" >"$tree_file" 2>/dev/null &&
    git -C "$main_root" -c core.quotePath=false ls-tree -r -t --full-tree HEAD >"$checkout_file" 2>/dev/null
}
