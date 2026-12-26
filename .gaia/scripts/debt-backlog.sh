#!/usr/bin/env bash
#
# The /gaia-debt backlog pass: takes the ordered backlog, sets aside the issues
# that must not be picked up, and groups the rest into related-fix clusters.
# Called by .claude/skills/gaia/references/debt.md, which owns the ordering
# query and reads this script's report instead of clustering by hand, and by
# .claude/skills/gaia-next/SKILL.md.
#
# Usage:
#   <the ordering command> | bash .gaia/scripts/debt-backlog.sh
#   bash .gaia/scripts/debt-backlog.sh --backlog <file>
#   ... [--withheld "<numbers>"]   comma-separated issue numbers the caller holds
#                                  back as security-class; may be empty
#   ... [--skip-handed-back]       also set aside what /gaia-debt handed back
#                                  unfixed and nothing has changed since
#   bash .gaia/scripts/debt-backlog.sh --record-handback <number> --backlog <file>
#   ... [--root <path>]            the checkout whose main checkout holds the
#                                  records and, with --record-handback, the
#                                  tree the screen read; default the working
#                                  directory
#
# A hand-back record, <main checkout>/.gaia/local/debt/handed-back/<number>.json,
# holds the issue number, the issue's updated time read when the record is
# written (so write it after the claim is released), the cited path (the cluster
# path below) and that path's object on the default branch (file_state) and at
# HEAD of the tree the screen read (checkout_state, from --root), which may be
# behind; `uncommitted` when a
# tracked file at the path, or under it when it is a directory, differs from HEAD
# there, or, in a tree that does not hold the path, one whose path ends in it.
# Only the cluster path is tracked, whatever else the issue cites. It is matched
# to each tree's spelling: a name with spaces is restored from the body, leading
# Markdown marks are dropped, and the legacy package root maps to apps/web. In a
# tree that does not hold the path, the objects of the files whose path ends in
# it stand in, else `absent`; an issue that cites none has null for all three. A
# body path that no tree and no deletion in history names is `unresolved`, which
# never matches. The record hides the issue only while the updated time and both
# objects are unchanged, on the default branch and at the main checkout's HEAD. A record that
# is missing, unreadable or malformed hides nothing.
#
# The backlog is the array the ordering query emits, already in backlog order.
# Fields read per issue: number, labels (name strings), key ({class, path, line}
# or null), body, updatedAt (for --skip-handed-back). DATA, NOT COMMAND TEXT: a key and a body come from
# an editable issue body, so everything is compared by jq as strings and never
# placed in a shell string.
#
# Exclusions, first match wins, each issue in exactly one bucket and never in a
# cluster:
#   in_progress   label `in-progress`
#   security      number listed in --withheld
#   investigate   label `severity:investigate`
#   handed_back   a standing hand-back record, with --skip-handed-back only
# The severity label matches in any letter case.
# Exclusion runs before clustering so an excluded issue cannot drag a sibling
# that shares its path into a batch.
#
# Cluster path: key.path. A keyless issue falls back to the first token in its
# body shaped `<path>:<digits>` not followed by another digit, where <path> is a
# run of characters other than whitespace, backtick, colon, quotes and
# parentheses that contains a `/` or a `.`. No such token: the issue stands
# alone. Example body token: .claude/hooks/x.sh:12
#
# Pair relation, candidates only: the same path (byte-equal); or the same
# key.class and the same directory (text before the last `/`, `.` when there is
# none). The sentinel class `holistic/unclassified` never satisfies the class
# rule: it is what an unclassified filing falls back to, so two issues sharing
# it share no root-cause signal. A shared directory alone is too weak to join
# anything. A keyless issue has no class. A cluster is a connected component of
# that relation with two or more members.
#
# Output, one JSON object on stdout:
#   {"candidates":[N...],
#    "excluded":{"in_progress":[...],"security":[...],"investigate":[...]},
#    "clusters":[{"members":[N...],"paths":[...],"signal":"path"|"class-dir"|"mixed"}]}
# Number lists are in backlog order; clusters are ordered by first member.
# With --skip-handed-back, `excluded` also holds "handed_back":[...], and a
# non-empty one is named on one stderr line.
# signal is `path` when every member shares one path, `class-dir` when no pair
# shares a path, else `mixed`.
#
# Exit:
#   0  the report is printed, or the record is written
#   2  usage or unreadable input: an unknown flag, --backlog without a value or
#      naming a missing file, jq not installed (the message names jq), input
#      that is empty, not JSON, not an array, or holding an issue without a
#      numeric number, a --withheld value that is not comma-separated numbers
#      or names an issue the backlog does not hold. stdout empty, one
#      `debt-backlog: <reason>` line on stderr. With --record-handback also: the issue, the tree or the record
#      cannot be read or written; nothing is recorded, and
#      git's or gh's own error may come first. A caller of the report
#      treats any non-zero exit as a stop before claiming.
#
# bash 3.2 safe; jq 1.6-compatible builtins only.

set -uo pipefail

die() {
  printf 'debt-backlog: %s\n' "$1" >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || die "jq is not installed; the backlog pass cannot run without it"

# jq definitions both programs share.
# shellcheck disable=SC2016
path_definitions='
  # The characters a body token stops at, as the inside of a regex class.
  def stops: "\\s`:\u0027\"()";
  def body_token:
    [ (.body // "") | match("([^" + stops + "]+):[0-9]+(?![0-9])"; "g") | .captures[0]
      | select(.string | contains("/") or contains(".")) ][0];
  def body_path: body_token | .string;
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
    ($path | ltrimstr("./")) as $plain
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

records_directory=".gaia/local/debt/handed-back"
temporary_directory=""
trap '[ -z "$temporary_directory" ] || rm -rf "$temporary_directory"' EXIT

# load_main_checkout: sets main_root and reference (the default branch's ref),
# and writes the default branch's tree to $tree_file and the main checkout's
# HEAD tree to $checkout_file, one `<mode> <type> <object><tab><path>` line
# each. Returns non-zero when either cannot be read.
load_main_checkout() {
  local script_directory="${BASH_SOURCE[0]%/*}" default_branch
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
  git -C "$main_root" -c core.quotePath=false ls-tree -r -t --full-tree "$reference" >"$tree_file" 2>/dev/null &&
    git -C "$main_root" -c core.quotePath=false ls-tree -r -t --full-tree HEAD >"$checkout_file" 2>/dev/null
}

backlog_file=""
withheld=""
root_argument=""
record_number=""
skip_handed_back=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --backlog)
      [ "$#" -ge 2 ] || die "--backlog needs a file"
      backlog_file="$2"
      shift 2
      ;;
    --withheld)
      [ "$#" -ge 2 ] || die "--withheld needs a value"
      withheld="$2"
      shift 2
      ;;
    --skip-handed-back)
      skip_handed_back=1
      shift
      ;;
    --record-handback)
      [ "$#" -ge 2 ] || die "--record-handback needs an issue number"
      record_number="$2"
      [[ "$record_number" =~ ^[1-9][0-9]*$ ]] || die "--record-handback needs an issue number"
      shift 2
      ;;
    --root)
      [ "$#" -ge 2 ] || die "--root needs a path"
      root_argument="$2"
      shift 2
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

case "$withheld" in *[!0-9,]*) die "--withheld must be comma-separated issue numbers" ;; esac

if [ -n "$backlog_file" ]; then
  [ -f "$backlog_file" ] || die "cannot read the backlog file: $backlog_file"
  backlog="$(cat "$backlog_file")" || die "cannot read the backlog file: $backlog_file"
else
  backlog="$(cat)" || die "cannot read the backlog from stdin"
fi

case "$backlog" in *[![:space:]]*) ;; *) die "the backlog is empty" ;; esac
printf '%s' "$backlog" | jq -e . >/dev/null 2>&1 || die "the backlog is not valid JSON"
printf '%s' "$backlog" | jq -e 'type == "array"' >/dev/null 2>&1 \
  || die "the backlog is not a JSON array"
printf '%s' "$backlog" | jq -e 'all(.[]; type == "object" and (.number | type) == "number")' >/dev/null 2>&1 \
  || die "every backlog issue needs a numeric number"

# A mistyped number would leave the issue it meant to hold back a candidate.
unknown="$(printf '%s' "$backlog" | jq -r --arg withheld "$withheld" '
  map(.number) as $numbers
  | [ $withheld | split(",")[] | select(. != "") | tonumber
      | . as $number | select($numbers | index($number) | not) ][0] // empty')" ||
  die "--withheld must be comma-separated issue numbers"
[ -z "$unknown" ] || die "withheld issue $unknown is not in the backlog"

tree_file=/dev/null
checkout_file=/dev/null
records='{}'

if [ -n "$record_number" ]; then
  command -v gh >/dev/null 2>&1 || die "gh is required to record a hand-back"
  load_main_checkout || die "cannot read the tree of the default branch or of HEAD"
  updated_at="$(cd "$main_root" && gh issue view "$record_number" --json updatedAt --jq '.updatedAt')" ||
    die "cannot read issue #$record_number"
  [ -n "$updated_at" ] || die "issue #$record_number has no updated time"
  # What the screen read is this tree, which may not be the main checkout.
  screened_root="${root_argument:-$PWD}"
  screened_file="$temporary_directory/screened"
  changed_file="$temporary_directory/changed"
  deleted_file="$temporary_directory/deleted"
  { git -C "$screened_root" -c core.quotePath=false ls-tree -r -t --full-tree HEAD >"$screened_file" &&
    git -C "$screened_root" diff --name-only --no-renames --no-relative -z HEAD >"$changed_file" &&
    : >"$deleted_file"; } ||
    die "cannot read the checkout at $screened_root"
  # build_record: the record on stdout, from the trees, $changed_file and $deleted_file.
  build_record() {
    printf '%s' "$backlog" | jq -ce --argjson number "$record_number" --arg updated_at "$updated_at" \
      --rawfile tree "$tree_file" --rawfile checkout "$checkout_file" --rawfile screened "$screened_file" \
      --rawfile changed "$changed_file" --rawfile deleted "$deleted_file" "$path_definitions"'
    map(select(.number == $number))[0] // empty
    | cluster_path as $path
    | tree_objects($screened) as $objects
    | tree_objects($tree) as $default_objects
    | ($default_objects + tree_objects($checkout) + $objects
       + (reduce ($deleted | split("\n")[] | select(. != "")) as $gone ({}; .[$gone] = true))) as $known
    # A body path no tree or deletion names is misread, not gone: it never matches.
    # A key path is a structured field, so it is never misread: with no match it is `absent`.
    | ($path != null
       and ((.key | type) != "object" or .key.path != $path)
       and cited_name($known; $path) == null) as $unresolved
    # The changed names too: a newly staged file is in no tree and no deletion, yet
    # may be the exact match for a respelled citation (legacy root, spaces). They
    # and the screened tree go first: an old spelling that history deleted would
    # otherwise win over the file that now holds it.
    | (if $path == null then null
       else (reduce ($changed | split("\u0000")[] | select(. != "")) as $file ({}; .[$file] = true)) as $edited
       | cited_name($objects + $edited; $path) // cited_name($known + $edited; $path) // $path
       | ltrimstr("./")
       end) as $name
    | {issue: $number, updated_at: $updated_at, path: $path,
       file_state:
         (if $unresolved then "unresolved" else state_in($default_objects; $path) end),
       checkout_state:
         (if $unresolved then "unresolved"
          elif $path != null and any($changed | split("\u0000")[] | select(. != "");
              . as $file
              | if $objects | has($name) then $file == $name or ($file | startswith($name + "/"))
                else $file | names($name) end)
          then "uncommitted" else state_in($objects; $path) end)}'
  }
  record="$(build_record)" || die "issue #$record_number is not in the backlog"
  # The history walk is slow on a long history, and deleted names change the
  # record only when no tree names the cited path.
  if printf '%s' "$record" | jq -e '.file_state == "unresolved"' >/dev/null; then
    git -C "$screened_root" -c core.quotePath=false log --diff-filter=D --no-renames --no-relative \
      --name-only --format= HEAD "$reference" >"$deleted_file" ||
      die "cannot read the checkout at $screened_root"
    record="$(build_record)" || die "jq could not build the record"
  fi
  { mkdir -p "$main_root/$records_directory" &&
    printf '%s\n' "$record" >"$temporary_directory/record" &&
    mv -f "$temporary_directory/record" "$main_root/$records_directory/$record_number.json"; } ||
    die "cannot write the hand-back record for #$record_number"
  exit 0
fi

# Without the tree no record can be checked, so none hides anything.
if [ "$skip_handed_back" = 1 ] && load_main_checkout; then
  records="$(
    printf '%s' "$backlog" | jq -r '.[].number' | while IFS= read -r number; do
      record_file="$main_root/$records_directory/$number.json"
      [ -f "$record_file" ] || continue
      # One bad record must not fail the pipeline and drop the good ones.
      jq -c --arg number "$number" 'select(type == "object") | {($number): .}' "$record_file" 2>/dev/null || :
    done | jq -cs 'add // {}'
  )" || records='{}'
else
  tree_file=/dev/null
  checkout_file=/dev/null
fi

report="$(printf '%s' "$backlog" | jq -c --arg withheld "$withheld" --argjson records "$records" \
  --argjson skip "$skip_handed_back" --rawfile tree "$tree_file" --rawfile checkout "$checkout_file" \
  "$path_definitions"'
  tree_objects($tree) as $objects
  | tree_objects($checkout) as $checkout_objects
  | ($withheld | split(",") | map(select(. != "") | tonumber)) as $held
  | def label_names: (.labels // []) | map(if type == "object" then .name else . end);
  def handed_back:
    cluster_path as $path
    | $records[.number | tostring] as $record
    | $record != null
      # An issue that cites no file computes null for all three, which a
      # record missing those keys would otherwise equal.
      and ($record | has("path") and has("file_state") and has("checkout_state"))
      and $record.issue == .number
      and (.updatedAt | type) == "string" and $record.updated_at == .updatedAt
      and $record.path == $path
      and $record.file_state == state_in($objects; $path)
      and $record.checkout_state == state_in($checkout_objects; $path);
  def bucket:
    label_names as $names
    | if ($names | index("in-progress")) != null then "in_progress"
      elif (.number as $number | $held | index($number)) != null then "security"
      elif ($names | map(ascii_downcase) | index("severity:investigate")) != null then "investigate"
      elif handed_back then "handed_back"
      else "candidate" end;
  def directory: if contains("/") then sub("/[^/]*$"; "") else "." end;
  def seeded_class:
    if (.key | type) == "object" and (.key.path | type) == "string" and (.key.path | length) > 0
       and (.key.class | type) == "string" and (.key.class | length) > 0
       and .key.class != "holistic/unclassified"
    then .key.class else null end;

  map(. + {bucket: bucket}) as $all
  | ($all | map(select(.bucket == "candidate"))) as $candidates
  | ($candidates | map(
      cluster_path as $path
      | seeded_class as $class
      | {number, path: $path,
         tokens: ( (if $path != null then ["p\u0000" + $path] else [] end)
                 + (if $path != null and $class != null
                    then ["c\u0000" + $class + "\u0000" + ($path | directory)] else [] end) )}
    )) as $nodes
  | ($nodes | length) as $count
  # Connected components by label propagation over shared tokens: every node
  # starts as its own position and takes the smallest label among the nodes
  # sharing a token, until nothing changes. Labels only fall, so it ends.
  | def step($labels):
      (reduce range(0; $count) as $position ({};
         reduce $nodes[$position].tokens[] as $token (.;
           .[$token] = ([.[$token], $labels[$position]] | map(select(. != null)) | min)))) as $by_token
      | [range(0; $count) | . as $position
         | ([$nodes[$position].tokens[] | $by_token[.]] + [$labels[$position]]) | min];
    ([range(0; $count)] | until(step(.) == .; step(.))) as $labels
  | ([range(0; $count)] | group_by($labels[.]) | map(select(length >= 2))) as $groups
  | {
      candidates: ($candidates | map(.number)),
      excluded: ({
        in_progress: ($all | map(select(.bucket == "in_progress") | .number)),
        security: ($all | map(select(.bucket == "security") | .number)),
        investigate: ($all | map(select(.bucket == "investigate") | .number))
      } + (if $skip == 1
           then {handed_back: ($all | map(select(.bucket == "handed_back") | .number))}
           else {} end)),
      clusters: ($groups | map(sort) | sort_by(.[0]) | map(
        . as $positions
        | ($positions | map($nodes[.])) as $members
        | ($members | map(.path) | reduce .[] as $path ([]; if index($path) == null then . + [$path] else . end)) as $paths
        | {members: ($members | map(.number)),
           paths: $paths,
           signal: (if ($paths | length) == 1 then "path"
                    elif ($paths | length) == ($members | length) then "class-dir"
                    else "mixed" end)}))
    }
')" || die "jq could not build the report"
printf '%s\n' "$report"

if [ "$skip_handed_back" = 1 ]; then
  named="$(printf '%s' "$report" | jq -r '.excluded.handed_back | map("#\(.)") | join(", ")')"
  [ -z "$named" ] ||
    printf 'debt-backlog: skipped %s: /gaia-debt handed each back unfixed; update or close the issue\n' "$named" >&2
fi
