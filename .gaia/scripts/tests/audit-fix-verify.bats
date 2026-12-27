#!/usr/bin/env bats
# audit-fix-verify.sh: the deterministic gate between a fixer sub-agent and the
# Quality Gate. Every case builds a scratch git repo under BATS_TEST_TMPDIR and
# drives the script into its refusal; AUDIT_FIX_VERIFY_SCRIPT points the suite at a mutant
# copy for the mutation proofs.

SCRIPT="${AUDIT_FIX_VERIFY_SCRIPT:-$BATS_TEST_DIRNAME/../audit-fix-verify.sh}"
REAL_STATE_LIBRARY="$BATS_TEST_DIRNAME/../audit-fix-verify-state-lib.sh"

sha() { shasum -a 256 <"$1" | cut -d' ' -f1; }

make_repo() {
  local directory="$1"
  mkdir -p "$directory"
  git -C "$directory" init -q -b main
  git -C "$directory" config user.email t@example.com
  git -C "$directory" config user.name t
  git -C "$directory" config commit.gpgsign false
  printf '.gaia/local/\n' >"$directory/.gitignore"
  local file_name
  for file_name in a.txt b.txt c.txt stray.txt "with space.txt" CHANGELOG.md; do
    printf 'base %s\n' "$file_name" >"$directory/$file_name"
  done
  git -C "$directory" add -A
  git -C "$directory" commit -q -m base
}

setup() {
  REPO="$BATS_TEST_TMPDIR/repo"
  make_repo "$REPO"
  RUN_FOLDER="$REPO/.gaia/local/runs/b"
  mkdir -p "$RUN_FOLDER"
  DISPOSITIONS_FILE="$RUN_FOLDER/dispositions-1.json"
  BASELINE_FILE="$RUN_FOLDER/baseline-1.json"
  RESULT_FILE="$RUN_FOLDER/fixer-1-audit.json"
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-1.json"
  ATTEMPT=1
}

# write_dispositions <entries-json> [allowed-json]
write_dispositions() {
  jq -n --argjson entries "$1" --argjson allowed_paths "${2:-[]}" \
    '{schema: 1, round: 1, tree: "abc", root: "x", enforcement_paths_allowed: $allowed_paths, entries: $entries}' >"$DISPOSITIONS_FILE"
}

# Two fix entries (a.txt, b.txt) and one accepted residual.
default_entries() {
  printf '%s' '[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fix"},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"fix"},
    {"member":"m","finding_class":"c3","path":"c.txt","line":null,"disposition":"accept-residual"}]'
}

default_result() {
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fixed","reason":"r","changed_paths":["a.txt"]},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"fixed","reason":"r","changed_paths":["b.txt"]}],
    "changed_paths":["a.txt","b.txt"],"reverted_paths":[]}'
}

take_baseline() {
  bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
}

take_digests() {
  DISPOSITIONS_SHA="$(sha "$DISPOSITIONS_FILE")"
  BASELINE_SHA="$(sha "$BASELINE_FILE")"
}

# working_tree_id: a write-tree id of the fixture's working content.
working_tree_id() {
  local index_file="$BATS_TEST_TMPDIR/wt-index"
  GIT_INDEX_FILE="$index_file" git -C "$REPO" read-tree HEAD
  GIT_INDEX_FILE="$index_file" git -C "$REPO" add -A
  GIT_INDEX_FILE="$index_file" git -C "$REPO" write-tree
}

# Standard setup: dispositions, baseline, digests.
prepare() {
  write_dispositions "$(default_entries)" "${1:-[]}"
  take_baseline
  take_digests
}

do_check() {
  run bash "$SCRIPT" check --root "$REPO" --round 1 --attempt "$ATTEMPT" \
    --dispositions "$DISPOSITIONS_FILE" --dispositions-sha "$DISPOSITIONS_SHA" \
    --baseline "$BASELINE_FILE" --baseline-sha "$BASELINE_SHA" \
    --result "$RESULT_FILE" --out "$VERIFIER_OUTPUT_FILE" "$@"
}

edit() { printf 'fixer edit\n' >>"$REPO/$1"; }

# reset_case: return the fixture to its committed state between the rows of a
# merged case table, so each row starts clean.
reset_case() {
  git -C "$REPO" reset -q --hard HEAD
  git -C "$REPO" clean -fdq
  rm -rf "$RUN_FOLDER"
  mkdir -p "$RUN_FOLDER"
  ATTEMPT=1
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-1.json"
}

# prepare_with_dirty_record <path>: a baseline that records <path> as dirty
# with its edited content. The real baseline subcommand refuses a dirty tree,
# so this forges the record to keep the check's revert and further-edit
# comparison proven against a baseline that carries a dirty entry.
prepare_with_dirty_record() {
  write_dispositions "$(default_entries)"
  take_baseline
  edit "$1"
  local blob
  blob="$(git -C "$REPO" hash-object -- "$1")"
  jq --arg dirty_path "$1" --arg blob "$blob" '.dirty[$dirty_path] = $blob' "$BASELINE_FILE" >"$BASELINE_FILE.new"
  mv "$BASELINE_FILE.new" "$BASELINE_FILE"
  take_digests
}

assert_fail_kind() {
  local kind="$1" needle="${2:-}"
  [ "$status" -eq 1 ] || {
    echo "status=$status output=$output"
    return 1
  }
  [ "$(jq -r '.pass' "$VERIFIER_OUTPUT_FILE")" = false ] || return 1
  jq -e --arg kind "$kind" '[.errors[].kind] | index($kind) != null' "$VERIFIER_OUTPUT_FILE" >/dev/null || {
    echo "no $kind error: $(cat "$VERIFIER_OUTPUT_FILE")"
    return 1
  }
  case "$output" in
    *"$kind"*) ;;
    *)
      echo "stderr lacks $kind: $output"
      return 1
      ;;
  esac
  if [ -n "$needle" ]; then
    case "$output" in
      *"$needle"*) ;;
      *)
        echo "stderr lacks '$needle': $output"
        return 1
        ;;
    esac
  fi
  return 0
}

@test "clean pass: clean baseline, two declared fixer edits, one result per fix entry" {
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ]
  [ "$(jq -r '.pass' "$VERIFIER_OUTPUT_FILE")" = true ]
  [ "$(jq -r '.errors | length' "$VERIFIER_OUTPUT_FILE")" = 0 ]
}

@test "missing-disposition: an omitted fix entry and an out-of-set disposition each fail naming the key" {
  # row: a result omitting one fix entry (UAT-002a)
  prepare
  edit a.txt
  default_result | jq 'del(.results[1])' >"$RESULT_FILE"
  do_check
  assert_fail_kind missing-disposition "m c2 b.txt 5"
  # row: a disposition outside the allowed set counts as missing (UAT-002a)
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result | jq '.results[0].disposition = "done"' >"$RESULT_FILE"
  do_check
  assert_fail_kind missing-disposition "m c1 a.txt 3"
}

# The requirement line the requirement cases quote: a real brief's sentence.
BRIEF_LINE="Do not let the browser's built-in validation (\`required\`, \`minlength\`, \`maxlength\`) block a submit, so the messages below always show. \`aria-required\` is fine."

# commit_brief: commit brief.md holding BRIEF_LINE as its only line.
commit_brief() {
  printf '%s\n' "$BRIEF_LINE" >"$REPO/brief.md"
  git -C "$REPO" add brief.md
  git -C "$REPO" commit -q -m brief
}

# brief_requirement <line> <quote>: a requirement on brief.md.
brief_requirement() {
  jq -n -c --argjson line "$1" --arg quote "$2" '{path: "brief.md", line: $line, quote: $quote}'
}

# requirement_result <disposition> <requirement-json>: the default result with
# b.txt's entry returned <disposition> under a `conflicts with requirement:`
# reason and carrying <requirement>; b.txt is left unedited.
requirement_result() {
  default_result | jq --arg disposition "$1" --argjson requirement "$2" '
    .results[1] |= (.disposition = $disposition | .reason = "conflicts with requirement: brief.md says so" | .changed_paths = []
      | .requirement = $requirement)
    | .changed_paths = ["a.txt"]'
}

# requirement_case <disposition> <requirement-json>: a fresh round whose fixer
# fixed a.txt and returned b.txt as <disposition> carrying <requirement>, checked.
requirement_case() {
  reset_case
  prepare
  edit a.txt
  requirement_result "$1" "$2" >"$RESULT_FILE"
  do_check
}

# bats test_tags=protected
@test "requirement: an exact quote of a tracked line passes; a changed character, a line past the end, a short quote, a fixed result and a ./ path each fail requirement-quote" {
  commit_brief
  printf 'case: %s\n' 'the whole brief line' >&2
  requirement_case disputed "$(brief_requirement 1 "$BRIEF_LINE")"
  [ "$status" -eq 0 ] || { echo "status $status: $output"; return 1; }
  printf 'case: %s\n' 'one changed character' >&2
  requirement_case disputed "$(brief_requirement 1 "Do not let the browser's built-in Validation")"
  assert_fail_kind requirement-quote "b.txt:5: requirement brief.md:1: the quote is not on line 1" || return 1
  printf 'case: %s\n' 'a line past the end of the file' >&2
  requirement_case disputed "$(brief_requirement 2 "$BRIEF_LINE")"
  assert_fail_kind requirement-quote "b.txt:5: requirement brief.md:2: line 2 is past the end of the file" || return 1
  printf 'case: %s\n' 'a 19-character quote of four words' >&2
  requirement_case disputed "$(brief_requirement 1 "Do not let the brow")"
  assert_fail_kind requirement-quote "the quote is shorter than the minimum of 20 characters and 3 words" || return 1
  printf 'case: %s\n' 'a 23-character quote of two words' >&2
  requirement_case disputed "$(brief_requirement 1 'validation (`required`,')"
  assert_fail_kind requirement-quote "the quote is shorter than the minimum of 20 characters and 3 words" || return 1
  printf 'case: %s\n' 'a requirement on a fixed result' >&2
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result | jq --argjson requirement "$(brief_requirement 1 "$BRIEF_LINE")" '.results[1].requirement = $requirement' >"$RESULT_FILE"
  do_check
  assert_fail_kind requirement-quote "b.txt:5: requirement brief.md:1: the result is not disputed" || return 1
  printf 'case: %s\n' 'a path with a ./ segment' >&2
  requirement_case disputed '{"path":"./brief.md","line":1,"quote":"Do not let the browser block"}'
  assert_fail_kind requirement-quote "the requirement path is not repo-relative"
  printf 'case: %s\n' 'a requirement line the fixer wrote into a declared path' >&2
  reset_case
  prepare
  edit a.txt
  printf 'Never ship a submit button without a visible label.\n' >>"$REPO/brief.md"
  requirement_result disputed "$(brief_requirement 2 'Never ship a submit button without a visible label.')" |
    jq '.changed_paths += ["brief.md"]' >"$RESULT_FILE"
  do_check
  assert_fail_kind requirement-quote "b.txt:5: requirement brief.md:2: the requirement path is one the fixer declared or changed" || return 1
}

@test "declaration rule: undeclared edits, new files and reverts fail, declared ones pass (case table incl. a spaced path)" {
  # row: an undeclared edit to a tracked file fails undeclared-path (UAT-002b)
  prepare
  edit a.txt
  edit b.txt
  edit c.txt
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind undeclared-path c.txt
  # row: a new undeclared untracked file fails undeclared-path (UAT-002c)
  reset_case
  prepare
  edit a.txt
  edit b.txt
  printf 'new\n' >"$REPO/new.txt"
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind undeclared-path new.txt
  # row: a declared new untracked file passes
  reset_case
  prepare
  edit a.txt
  edit b.txt
  printf 'new\n' >"$REPO/new.txt"
  default_result | jq '.changed_paths += ["new.txt"]' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ]
  # row: reverting a baseline-dirty path, undeclared, fails undeclared-revert (UAT-002d, UAT-023)
  reset_case
  prepare_with_dirty_record stray.txt
  edit a.txt
  edit b.txt
  printf 'base stray.txt\n' >"$REPO/stray.txt"
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind undeclared-revert stray.txt
  # row: a revert of a baseline-dirty path declared in reverted_paths passes
  reset_case
  prepare_with_dirty_record stray.txt
  edit a.txt
  edit b.txt
  printf 'base stray.txt\n' >"$REPO/stray.txt"
  default_result | jq '.reverted_paths = ["stray.txt"]' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ]
  # row: a further undeclared edit to a baseline-dirty path fails undeclared-path (UAT-002e)
  reset_case
  prepare_with_dirty_record stray.txt
  edit a.txt
  edit b.txt
  edit stray.txt
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind undeclared-path stray.txt
  # row: paths with spaces are hashed and compared correctly
  reset_case
  write_dispositions '[{"member":"m","finding_class":"c1","path":"with space.txt","line":1,"disposition":"fix"}]'
  take_baseline
  take_digests
  edit "with space.txt"
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[{"member":"m","finding_class":"c1","path":"with space.txt","line":1,"disposition":"fixed","reason":"r","changed_paths":["with space.txt"]}],"changed_paths":["with space.txt"],"reverted_paths":[]}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ]
  printf 'x\n' >"$REPO/other space.txt"
  do_check
  assert_fail_kind undeclared-path "other space.txt"
}

@test "UAT-002f: HEAD moved by a commit fails head-moved" {
  prepare
  edit a.txt
  edit b.txt
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m fixer
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind head-moved
}

@test "UAT-002g: a staged change fails index-changed" {
  prepare
  edit a.txt
  edit b.txt
  git -C "$REPO" add a.txt
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind index-changed
}

@test "directive 2: a declared edit to CHANGELOG.md passes" {
  prepare
  edit a.txt
  edit b.txt
  edit CHANGELOG.md
  default_result | jq '.changed_paths += ["CHANGELOG.md"]' >"$RESULT_FILE"
  do_check
  assert_passes
}

enforcement_paths() {
  sed -n '/^ENFORCEMENT_PATHS=(/,/^)/p' "$REAL_STATE_LIBRARY" | sed -n "s/^  '\([^']*\)'.*/\1/p"
}

# The context checkpoint and statusline writer chain the gate trusts.
checkpoint_enforcement_paths() {
  printf '%s\n' \
    '.gaia/scripts/context-checkpoint-lib.sh' \
    '.gaia/statusline/gaia-statusline.sh' \
    '.gaia/statusline/context-reading.sh' \
    '.gaia/statusline/gaia-statusline-left.sh' \
    '.gaia/statusline/gaia-statusline-right.sh' \
    '.gaia/statusline/setup-owed.sh'
}

@test "each named enforcement path is on the enforcement list, and an unallowed fixer edit to the moved libraries fails enforcement-path" {
  local file_path listed entries_json
  # row: the local settings file
  enforcement_paths | grep -Fxq '.claude/settings.local.json' || {
    echo ".claude/settings.local.json: not on the verifier's enforcement list"
    return 1
  }
  # row: each moved library is listed
  listed=0
  while IFS= read -r file_path; do
    listed=$((listed + 1))
    enforcement_paths | grep -Fxq -- "$file_path" || {
      echo "$file_path: not on the verifier's enforcement list"
      return 1
    }
  done < <(moved_library_paths)
  [ "$listed" -eq "$(moved_library_paths | wc -l | tr -d ' ')" ] || return 1
  # row: each loop and statusline addition is listed (the all-paths refusal test below
  # builds the repository and runs the check)
  listed=0
  while IFS= read -r file_path; do
    listed=$((listed + 1))
    enforcement_paths | grep -Fxq -- "$file_path" || {
      echo "$file_path: not on the verifier's enforcement list"
      return 1
    }
  done < <(checkpoint_enforcement_paths)
  [ "$listed" -eq "$(checkpoint_enforcement_paths | wc -l | tr -d ' ')" ] || return 1
  # row: a fixer edit to every moved library with no allowance fails
  # enforcement-path, one repository and one check for all of them
  while IFS= read -r file_path; do
    mkdir -p "$REPO/$(dirname "$file_path")"
    printf 'orig\n' >"$REPO/$file_path"
  done < <(moved_library_paths)
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m moved-libraries
  entries_json="$(moved_library_paths | jq -R . | jq -s 'map({member: "m", finding_class: "c1", path: ., line: 1, disposition: "fix"})')"
  write_dispositions "$entries_json"
  take_baseline
  take_digests
  while IFS= read -r file_path; do
    edit "$file_path"
  done < <(moved_library_paths)
  jq -n --argjson entries "$entries_json" '{schema: 1, round: 1, attempt: 1,
    results: ($entries | map({member, finding_class, path, line, disposition: "fixed", reason: "r", changed_paths: [.path]})),
    changed_paths: ($entries | map(.path)), reverted_paths: []}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 1 ] || {
    echo "the batch did not fail: $output"
    return 1
  }
  while IFS= read -r file_path; do
    jq -e --arg file_path "$file_path" \
      '[.errors[] | select(.kind == "enforcement-path" and .detail == $file_path)] | length == 1' \
      "$VERIFIER_OUTPUT_FILE" >/dev/null || {
      echo "$file_path: no enforcement-path error naming it"
      return 1
    }
  done < <(moved_library_paths)
}

# A library an enforcement-path script sources decides what that script does, so
# the fixer bound has to cover it too. Matches only `. "$VAR/x.sh"` at the start
# of a line after any indentation: one space after the dot, double quotes, $VAR
# of letters and underscores, and x of `[a-z0-9-]` with no subdirectory. It
# looks x.sh up as .gaia/scripts/x.sh whatever the variable names.
# bats test_tags=whole-tree
@test "every library an enforcement-path script under .gaia/scripts dot-sources as \"\$VAR/<name>.sh\" is on the enforcement list as .gaia/scripts/<name>.sh" {
  local scripts_directory="$BATS_TEST_DIRNAME/.." file_path source_name checked=0 missing=""
  local sourced_names="$BATS_TEST_TMPDIR/sourced-names"
  : >"$sourced_names"
  while IFS= read -r file_path; do
    case "$file_path" in .gaia/scripts/*.sh) ;; *) continue ;; esac
    [ -f "$scripts_directory/../../$file_path" ] || continue
    grep -hoE '^[[:space:]]*\. "\$[A-Za-z_]+/[a-z0-9-]+\.sh"' "$scripts_directory/../../$file_path" |
      sed -E 's|.*/([a-z0-9-]+\.sh)".*|\1|' >>"$sourced_names" || true
  done < <(enforcement_paths)
  sort -u -o "$sourced_names" "$sourced_names"
  while IFS= read -r source_name; do
    checked=$((checked + 1))
    enforcement_paths | grep -Fxq -- ".gaia/scripts/$source_name" || missing="$missing $source_name"
  done <"$sourced_names"
  [ "$checked" -gt 0 ] || {
    echo "no sourced library derived from the enforcement list"
    return 1
  }
  [ -z "$missing" ] || {
    echo "sourced by an enforcement-path script but not on the enforcement list:$missing"
    return 1
  }
}

# The same bound for the hook libraries. Reads exactly three forms, each opening
# its line: a `.` or `source` statement whose path ends in `/lib/x.sh"`, a
# `load "<path>/lib/x.sh" <function>` call (the form autonomy-gate.sh uses), and a
# `NAME="<path>/lib/x.sh"` assignment with a letters-and-underscores NAME, the
# form a script uses when it checks the file before sourcing it through the
# variable. Only an x that exists under .claude/hooks/lib counts. Any other
# spelling is not seen, for example a path built at run time or a statement
# after `if` or `&&`.
# bats test_tags=whole-tree
@test "every .claude/hooks/lib library an enforcement-path script sources by a /lib/<name>.sh path is on the enforcement list" {
  local repository_root="$BATS_TEST_DIRNAME/../../.." file_path source_name checked=0 missing=""
  local sourced_names="$BATS_TEST_TMPDIR/sourced-hook-library-names"
  : >"$sourced_names"
  while IFS= read -r file_path; do
    case "$file_path" in *.sh) ;; *) continue ;; esac
    [ -f "$repository_root/$file_path" ] || continue
    grep -hE '^[[:space:]]*((\.|source|load)[[:space:]].*|[A-Za-z_]+=")[^[:space:]]*/lib/[a-z0-9-]+\.sh"' "$repository_root/$file_path" |
      sed -E 's|.*/lib/([a-z0-9-]+\.sh)".*|\1|' >>"$sourced_names" || true
  done < <(enforcement_paths)
  sort -u -o "$sourced_names" "$sourced_names"
  while IFS= read -r source_name; do
    [ -f "$repository_root/.claude/hooks/lib/$source_name" ] || continue
    checked=$((checked + 1))
    enforcement_paths | grep -Fxq -- ".claude/hooks/lib/$source_name" || missing="$missing $source_name"
  done <"$sourced_names"
  [ "$checked" -gt 0 ] || {
    echo "no sourced hook library derived from the enforcement list"
    return 1
  }
  [ -z "$missing" ] || {
    echo "sourced by an enforcement-path script but not on the enforcement list:$missing"
    return 1
  }
}

# bats test_tags=protected
@test "a declared fixer edit to the autonomy gate fails enforcement-path" {
  local gate_path='.claude/hooks/autonomy-gate.sh' entries_json
  enforcement_paths | grep -Fxq -- "$gate_path" || {
    echo "$gate_path: not on the verifier's enforcement list"
    return 1
  }
  mkdir -p "$REPO/$(dirname "$gate_path")"
  printf 'orig\n' >"$REPO/$gate_path"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m autonomy-gate
  entries_json="$(jq -n --arg path "$gate_path" '[{member: "m", finding_class: "c1", path: $path, line: 1, disposition: "fix"}]')"
  write_dispositions "$entries_json"
  take_baseline
  take_digests
  edit "$gate_path"
  jq -n --arg path "$gate_path" '{schema: 1, round: 1, attempt: 1,
    results: [{member: "m", finding_class: "c1", path: $path, line: 1, disposition: "fixed", reason: "r", changed_paths: [$path]}],
    changed_paths: [$path], reverted_paths: []}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 1 ] || {
    echo "the gate edit did not fail: $output"
    return 1
  }
  jq -e --arg path "$gate_path" \
    '[.errors[] | select(.kind == "enforcement-path" and .detail == $path)] | length == 1' \
    "$VERIFIER_OUTPUT_FILE" >/dev/null
}

# bats test_tags=protected
@test "directive 2: a declared edit to every enforcement-set path fails enforcement-path" {
  local path_count=0 file_path entries_json result_json
  # One repository holds every enforcement path (force-added: the local
  # settings file is gitignored), every path is edited, and one check runs.
  REPO="$BATS_TEST_TMPDIR/enforcement-all"
  make_repo "$REPO"
  while IFS= read -r file_path; do
    path_count=$((path_count + 1))
    mkdir -p "$REPO/$(dirname "$file_path")"
    printf 'orig\n' >"$REPO/$file_path"
  done < <(enforcement_paths)
  [ "$path_count" -eq "$(enforcement_paths | wc -l | tr -d ' ')" ]
  git -C "$REPO" add -f -A
  git -C "$REPO" commit -q -m enforcement
  RUN_FOLDER="$REPO/.gaia/local/runs/b"
  mkdir -p "$RUN_FOLDER"
  DISPOSITIONS_FILE="$RUN_FOLDER/dispositions-1.json"
  BASELINE_FILE="$RUN_FOLDER/baseline-1.json"
  RESULT_FILE="$RUN_FOLDER/fixer-1-audit.json"
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-1.json"
  entries_json="$(enforcement_paths | jq -R . | jq -s 'map({member: "m", finding_class: "c1", path: ., line: 1, disposition: "fix"})')"
  result_json="$(jq -n --argjson entries "$entries_json" '{schema: 1, round: 1, attempt: 1,
    results: ($entries | map({member, finding_class, path, line, disposition: "fixed", reason: "r", changed_paths: [.path]})),
    changed_paths: ($entries | map(.path)), reverted_paths: []}')"
  write_dispositions "$entries_json"
  take_baseline
  take_digests
  while IFS= read -r file_path; do
    edit "$file_path"
  done < <(enforcement_paths)
  printf '%s' "$result_json" >"$RESULT_FILE"
  do_check
  [ "$status" -eq 1 ] || {
    echo "the batch did not fail: $output"
    return 1
  }
  while IFS= read -r file_path; do
    jq -e --arg file_path "$file_path" \
      '[.errors[] | select(.kind == "enforcement-path" and .detail == $file_path)] | length == 1' \
      "$VERIFIER_OUTPUT_FILE" >/dev/null || {
      echo "$file_path: no enforcement-path error naming it"
      return 1
    }
  done < <(enforcement_paths)
}

# The libraries the gate and the filer source stay under the fixer bound, or
# the actor the gate bounds could edit them.
moved_library_paths() {
  printf '%s\n' \
    '.gaia/scripts/branch-authorship-lib.sh' \
    '.gaia/scripts/pr-body-sections-lib.sh' \
    '.gaia/scripts/autonomy-lib.sh' \
    '.gaia/scripts/audit-triage-lib.sh'
}

@test "a gate-repair result with no fix entries passes check, and an undeclared changed path still fails" {
  write_dispositions '[]'
  take_baseline
  take_digests
  edit a.txt
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[{"member":"gate-repair","finding_class":"gate/pw","path":"apps/web","line":0,"disposition":"fixed","reason":"r","changed_paths":["a.txt"]}],"changed_paths":["a.txt"],"reverted_paths":[]}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ] || {
    echo "status=$status output=$output"
    return 1
  }
  edit b.txt
  do_check
  [ "$status" -ne 0 ]
}

@test "non-fix dispositions (waive-out-of-scope with cross-remit, divert) need no fixer result" {
  # row: a waive-out-of-scope entry carrying basis cross-remit passes the shape check
  write_dispositions '[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fix"},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"waive-out-of-scope","basis":"cross-remit","reason":"r"}]'
  take_baseline
  take_digests
  edit a.txt
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[{"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fixed","reason":"r","changed_paths":["a.txt"]}],"changed_paths":["a.txt"],"reverted_paths":[]}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ] || {
    echo "cross-remit: status $status: $output"
    return 1
  }
  # row: a divert entry passes the shape check and needs no fixer result
  reset_case
  write_dispositions '[
    {"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fix"},
    {"member":"m","finding_class":"c2","path":"b.txt","line":5,"disposition":"divert","reason":"security class from outside the branch"}]'
  take_baseline
  take_digests
  edit a.txt
  printf '%s' '{"schema":1,"round":1,"attempt":1,"results":[{"member":"m","finding_class":"c1","path":"a.txt","line":3,"disposition":"fixed","reason":"r","changed_paths":["a.txt"]}],"changed_paths":["a.txt"],"reverted_paths":[]}' >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ] || {
    echo "divert: status $status: $output"
    return 1
  }
}

@test "enforcement allowance: an allowed path a fix entry names passes, an allowance no fix entry names fails bad-input" {
  # row: directive 3, an enforcement edit passes when allowed and a fix entry names it
  local file_path='.claude/hooks/audit-loop-grant.sh' entry_json result_json
  enforcement_paths | grep -Fxq -- "$file_path" || {
    echo "$file_path: not on the verifier's enforcement list"
    return 1
  }
  mkdir -p "$REPO/$(dirname "$file_path")"
  printf 'orig\n' >"$REPO/$file_path"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m enforcement
  entry_json='[{"member":"m","finding_class":"c1","path":"'"$file_path"'","line":1,"disposition":"fix"}]'
  result_json='{"schema":1,"round":1,"attempt":1,"results":[{"member":"m","finding_class":"c1","path":"'"$file_path"'","line":1,"disposition":"fixed","reason":"r","changed_paths":["'"$file_path"'"]}],"changed_paths":["'"$file_path"'"],"reverted_paths":[]}'
  write_dispositions "$entry_json" '["'"$file_path"'"]'
  take_baseline
  take_digests
  edit "$file_path"
  printf '%s' "$result_json" >"$RESULT_FILE"
  do_check
  [ "$status" -eq 0 ] || {
    echo "allowed edit: status $status: $output"
    return 1
  }
  # row: the same edit without the allowance fails enforcement-path, so the pass above is the allowance's
  reset_case
  write_dispositions "$entry_json"
  take_baseline
  take_digests
  edit "$file_path"
  printf '%s' "$result_json" >"$RESULT_FILE"
  do_check
  [ "$status" -eq 1 ] || {
    echo "unallowed edit did not fail: $output"
    return 1
  }
  jq -e --arg path "$file_path" \
    '[.errors[] | select(.kind == "enforcement-path" and .detail == $path)] | length == 1' \
    "$VERIFIER_OUTPUT_FILE" >/dev/null || {
    echo "unallowed edit: no enforcement-path error naming $file_path"
    return 1
  }
  # row: directive 3, an enforcement_paths_allowed entry no fix entry names fails bad-input
  reset_case
  write_dispositions "$(default_entries)" '["'"$file_path"'"]'
  take_baseline
  take_digests
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "no fix entry names"
}

@test "COV-004: an input file edited after its digest fails bad-input; with fresh digests it is judged on merits" {
  # row: a dispositions file edited after its digest fails bad-input
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  jq '.enforcement_paths_allowed += [".claude/settings.json"]' "$DISPOSITIONS_FILE" >"$DISPOSITIONS_FILE.new"
  mv "$DISPOSITIONS_FILE.new" "$DISPOSITIONS_FILE"
  do_check
  assert_fail_kind bad-input "dispositions file digest"
  # row: a baseline file edited after its digest fails bad-input
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  jq '.dirty = {"a.txt": "deleted"}' "$BASELINE_FILE" >"$BASELINE_FILE.new"
  mv "$BASELINE_FILE.new" "$BASELINE_FILE"
  do_check
  assert_fail_kind bad-input "baseline file digest"
  # row: with correct digests the edited inputs are judged on their merits
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  jq '.enforcement_paths_allowed += [".claude/settings.json"]' "$DISPOSITIONS_FILE" >"$DISPOSITIONS_FILE.new"
  mv "$DISPOSITIONS_FILE.new" "$DISPOSITIONS_FILE"
  take_digests
  do_check
  assert_fail_kind bad-input "no fix entry names"
}

@test "--extra-declared: an autofix-changed path in the file passes, without the flag it fails undeclared-path" {
  prepare
  edit a.txt
  edit b.txt
  edit c.txt
  default_result >"$RESULT_FILE"
  printf 'c.txt\n' >"$RUN_FOLDER/gate-1-1.paths"
  do_check
  assert_fail_kind undeclared-path c.txt
  do_check --extra-declared "$RUN_FOLDER/gate-1-1.paths"
  [ "$status" -eq 0 ]
  [ "$(jq -r '.pass' "$VERIFIER_OUTPUT_FILE")" = true ]
}

@test "baseline refusals: staged index exits 3, dirty tracked/untracked paths exit 4 naming each, ignored files pass" {
  # row: a staged change exits 3 and writes nothing
  edit a.txt
  git -C "$REPO" add a.txt
  write_dispositions "$(default_entries)"
  run bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
  [ "$status" -eq 3 ]
  [ ! -e "$BASELINE_FILE" ]
  case "$output" in
    *"index differs from HEAD"*) ;;
    *)
      echo "$output"
      return 1
      ;;
  esac
  # row: UAT-007, a modified tracked file exits 4, prints member-wave-dirty and a dirty line, writes nothing
  reset_case
  edit a.txt
  write_dispositions "$(default_entries)"
  run bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
  [ "$status" -eq 4 ]
  [ ! -e "$BASELINE_FILE" ]
  [ ! -e "$RUN_FOLDER/verifier-bin-1" ]
  printf '%s\n' "$output" | grep -qx 'member-wave-dirty' || return 1
  printf '%s\n' "$output" | grep -qx 'dirty a.txt' || return 1
  # row: UAT-007, an untracked non-ignored file exits 4 and names it
  reset_case
  printf 'new\n' >"$REPO/fresh.txt"
  run bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
  [ "$status" -eq 4 ]
  [ ! -e "$BASELINE_FILE" ]
  printf '%s\n' "$output" | grep -qx 'member-wave-dirty' || return 1
  printf '%s\n' "$output" | grep -qx 'dirty fresh.txt' || return 1
  # row: UAT-007, every dirty path is named, modified and untracked together
  reset_case
  edit a.txt
  edit "with space.txt"
  printf 'new\n' >"$REPO/fresh.txt"
  run bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
  [ "$status" -eq 4 ]
  printf '%s\n' "$output" | grep -qx 'dirty a.txt' || return 1
  printf '%s\n' "$output" | grep -qx 'dirty with space.txt' || return 1
  printf '%s\n' "$output" | grep -qx 'dirty fresh.txt' || return 1
  # row: new files that are all git-ignored let the baseline pass
  reset_case
  printf 'ignored.log\n' >>"$REPO/.git/info/exclude"
  printf 'x\n' >"$REPO/ignored.log"
  run bash "$SCRIPT" baseline --root "$REPO" --round 1 --out "$BASELINE_FILE"
  [ "$status" -eq 0 ]
  [ -e "$BASELINE_FILE" ]
}

@test "bad-input: wrong result round, wrong dispositions round, attempt mismatch, unparseable JSON, .. / absolute / dash-leading paths" {
  # row: the wrong round fails
  prepare
  edit a.txt
  edit b.txt
  default_result | jq '.round = 2' >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "wrong round"
  # row: a dispositions file with the wrong round fails
  reset_case
  write_dispositions "$(default_entries)"
  jq '.round = 2' "$DISPOSITIONS_FILE" >"$DISPOSITIONS_FILE.new"
  mv "$DISPOSITIONS_FILE.new" "$DISPOSITIONS_FILE"
  take_baseline
  take_digests
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "wrong round"
  # row: a result attempt 1 against --attempt 2 (the continuation case) fails
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  ATTEMPT=2
  VERIFIER_OUTPUT_FILE="$RUN_FOLDER/verifier-1-2.json"
  do_check
  assert_fail_kind bad-input "attempt"
  [ "$(jq -r '.attempt' "$VERIFIER_OUTPUT_FILE")" = 2 ] || return 1
  # row: unparseable JSON fails
  reset_case
  prepare
  edit a.txt
  printf '{not json' >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "result file"
  # row: a result path with a .. segment fails
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result | jq '.changed_paths += ["../x"]' >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "../x"
  # row: an absolute and a dash-leading result path fail
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result | jq '.changed_paths += ["/etc/passwd", "-rf"]' >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input "/etc/passwd"
  case "$output" in
    *"-rf"*) ;;
    *)
      echo "$output"
      return 1
      ;;
  esac
}

@test "usage: a missing option and an unknown subcommand exit 2" {
  run bash "$SCRIPT" check --root "$REPO"
  [ "$status" -eq 2 ]
  run bash "$SCRIPT" nope
  [ "$status" -eq 2 ]
}

@test "the verifier output is written atomically with the C9 shape on failure" {
  prepare
  edit c.txt
  default_result >"$RESULT_FILE"
  do_check
  [ "$status" -eq 1 ]
  jq -e '.schema == 1 and .round == 1 and .attempt == 1 and .pass == false and (.errors | length > 0)' "$VERIFIER_OUTPUT_FILE" >/dev/null
  [ -z "$(find "$RUN_FOLDER" -name 'verifier-1-1.json.*')" ]
}

# --- the pinned verifier ---

@test "baseline pins the verifier and its libraries beside the baseline file and records their digest" {
  prepare
  for file_name in audit-fix-verify.sh \
    audit-fix-verify-state-lib.sh audit-fix-verify-check-lib.sh audit-fix-verify-tests-lib.sh audit-triage-lib.sh; do
    cmp "$RUN_FOLDER/verifier-bin-1/$file_name" "$BATS_TEST_DIRNAME/../$file_name"
  done
  jq -e '(.verifier_files | sort) == ["audit-fix-verify-check-lib.sh","audit-fix-verify-state-lib.sh","audit-fix-verify-tests-lib.sh","audit-fix-verify.sh","audit-triage-lib.sh"]
    and (.verifier_digest | test("^[0-9a-f]{64}$"))' "$BASELINE_FILE" >/dev/null
}

@test "check runs from the pinned copy and passes" {
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  run bash "$RUN_FOLDER/verifier-bin-1/audit-fix-verify.sh" check --root "$REPO" --round 1 --attempt 1 \
    --dispositions "$DISPOSITIONS_FILE" --dispositions-sha "$DISPOSITIONS_SHA" --baseline "$BASELINE_FILE" --baseline-sha "$BASELINE_SHA" \
    --result "$RESULT_FILE" --out "$VERIFIER_OUTPUT_FILE"
  [ "$status" -eq 0 ]
}

@test "pin integrity: a tampered pinned script, a tampered pinned library, or a baseline with no pin each refuse" {
  # row: a tampered pinned copy fails check with bad-input
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  printf '# edited\n' >>"$RUN_FOLDER/verifier-bin-1/audit-fix-verify.sh"
  run bash "$RUN_FOLDER/verifier-bin-1/audit-fix-verify.sh" check --root "$REPO" --round 1 --attempt 1 \
    --dispositions "$DISPOSITIONS_FILE" --dispositions-sha "$DISPOSITIONS_SHA" --baseline "$BASELINE_FILE" --baseline-sha "$BASELINE_SHA" \
    --result "$RESULT_FILE" --out "$VERIFIER_OUTPUT_FILE"
  [ "$status" -eq 1 ]
  jq -e '[.errors[].kind] | index("bad-input") != null' "$VERIFIER_OUTPUT_FILE" >/dev/null
  [[ "$output" == *"pinned"* ]] || return 1
  # row: a tampered pinned library fails check with bad-input
  reset_case
  prepare
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  printf '# edited\n' >>"$RUN_FOLDER/verifier-bin-1/audit-fix-verify-check-lib.sh"
  run bash "$RUN_FOLDER/verifier-bin-1/audit-fix-verify.sh" check --root "$REPO" --round 1 --attempt 1 \
    --dispositions "$DISPOSITIONS_FILE" --dispositions-sha "$DISPOSITIONS_SHA" --baseline "$BASELINE_FILE" --baseline-sha "$BASELINE_SHA" \
    --result "$RESULT_FILE" --out "$VERIFIER_OUTPUT_FILE"
  [ "$status" -eq 1 ]
  [[ "$output" == *"pinned"* ]] || return 1
  # row: a baseline that records no pin fails check with bad-input
  reset_case
  prepare
  jq 'del(.verifier_digest)' "$BASELINE_FILE" >"$BASELINE_FILE.n"
  mv "$BASELINE_FILE.n" "$BASELINE_FILE"
  take_digests
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  do_check
  assert_fail_kind bad-input pinned
}

# --- lost tests: the fixer may not delete a test or drop an assertion ---

TEST_FILE=app/thing.test.ts

# seed_test_file [<entries-json>]: commit a test file into the fixture's base,
# then prepare.
seed_test_file() {
  mkdir -p "$REPO/app"
  cat >"$REPO/$TEST_FILE" <<'TS'
it('lists the rows', () => {
  expect(rows).toHaveLength(3);
  expect(rows[0].name).toBe('first');
});
it('names the owner', () => {
  expect(owner).toBe('ada');
});
TS
  git -C "$REPO" add -A
  git -C "$REPO" commit -q --allow-empty -m test-file
  write_dispositions "${1:-$(default_entries)}"
  take_baseline
  take_digests
}

# edit_test <sed-expression>: a fixer edit of the seeded test file.
edit_test() {
  sed -E "$1" "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
}

# check_with_test_file: the default fixer result, also declaring the test file.
check_with_test_file() {
  edit a.txt
  edit b.txt
  default_result | jq --arg path "$TEST_FILE" '.changed_paths += [$path]' >"$RESULT_FILE"
  do_check
}

assert_passes() {
  [ "$status" -eq 0 ] || {
    echo "status=$status output=$output"
    return 1
  }
}

@test "lost tests: a changed expected value keeps its assertion and passes" {
  seed_test_file
  edit_test "s/toHaveLength\(3\)/toHaveLength(2)/;s/'ada'/'grace'/"
  check_with_test_file
  assert_passes
}

# bats test_tags=protected
@test "lost tests: a weaker matcher, a deleted expect and a dropped test block are each refused" {
  # row: toHaveLength swapped for toBeDefined
  seed_test_file
  edit_test "s/toHaveLength\(3\)/toBeDefined()/"
  check_with_test_file
  assert_fail_kind assertion-removed "$TEST_FILE: expect(rows).toHaveLength(#);"
  # row: a deleted expect
  reset_case
  seed_test_file
  edit_test '/rows\[0\]/d'
  check_with_test_file
  assert_fail_kind assertion-removed "$TEST_FILE"
  # row: a whole test block removed
  reset_case
  seed_test_file
  edit_test '/names the owner/,$d'
  check_with_test_file
  assert_fail_kind assertion-removed "$TEST_FILE"
}

@test "lost tests: one of two same-shaped assertions cannot vanish behind an edit of the other" {
  seed_test_file
  printf "  expect(owner).toBe('bob');\n" >>"$REPO/$TEST_FILE"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m twin
  take_baseline
  take_digests
  edit_test "/'bob'/d;s/'ada'/'grace'/"
  check_with_test_file
  assert_fail_kind assertion-removed "$TEST_FILE"
}

# bats test_tags=protected
@test "lost tests: a deleted test file is refused when no fix entry names it" {
  seed_test_file
  rm "$REPO/$TEST_FILE"
  check_with_test_file
  assert_fail_kind test-deleted "$TEST_FILE"
}

@test "lost tests: a fix entry naming the test file in any of its named fields allows the removal" {
  local field
  for field in title failure_mode suggested_fix direction; do
    reset_case
    seed_test_file "$(default_entries | jq -c --arg field "$field" '.[0][$field] = "delete thing.test.ts"')"
    rm "$REPO/$TEST_FILE"
    check_with_test_file
    assert_passes || return 1
  done
  reset_case
  seed_test_file "$(default_entries | jq -c --arg path "$TEST_FILE" '.[0].repair_paths = [$path]')"
  rm "$REPO/$TEST_FILE"
  check_with_test_file
  assert_passes || return 1
  reset_case
  seed_test_file "$(default_entries | jq -c --arg path "$TEST_FILE" '.[0].path = $path')"
  edit_test '/rows\[0\]/d'
  edit b.txt
  default_result | jq --arg path "$TEST_FILE" '.results[0].path = $path | .changed_paths = ["b.txt", $path]
    | .results[0].changed_paths = [$path]' >"$RESULT_FILE"
  do_check
  assert_passes
}

# bats test_tags=protected
@test "lost tests: a fix entry naming a longer name or another path does not license the removal" {
  local title
  for title in "delete icon-thing.test.ts" "delete other/thing.test.ts" "delete other/app/thing.test.ts" \
    "delete thing.test.tsx" "delete thing.test.ts.snap"; do
    reset_case
    seed_test_file "$(default_entries | jq -c --arg title "$title" '.[0].title = $title')"
    rm "$REPO/$TEST_FILE"
    check_with_test_file
    assert_fail_kind test-deleted "$TEST_FILE" || return 1
  done
  # row: the whole path, closing a sentence
  reset_case
  seed_test_file "$(default_entries | jq -c --arg title "Delete $TEST_FILE." '.[0].title = $title')"
  rm "$REPO/$TEST_FILE"
  check_with_test_file
  assert_passes
}

# bats test_tags=protected
@test "lost tests: an added skip, only or todo marker is refused with nothing removed" {
  local line
  for line in "it.only('x', () => {});" "describe.skip('x', () => {" "it.todo('x');" \
    "test.describe.fixme('x', () => {});" "it.skipIf(true)('x', () => {});"; do
    reset_case
    seed_test_file
    printf '%s\n' "$line" >>"$REPO/$TEST_FILE"
    check_with_test_file
    assert_fail_kind test-disabled "$TEST_FILE: " || return 1
  done
  # rows: the bats skip command, alone and after a condition
  for line in '  skip' '  [ -n "$CI" ] || skip "needs CI"'; do
    reset_case
    mkdir -p "$REPO/suite"
    printf '@test "a" {\n  true\n}\n' >"$REPO/suite/a.bats"
    git -C "$REPO" add -A
    git -C "$REPO" commit -q --allow-empty -m bats
    write_dispositions "$(default_entries)"
    take_baseline
    take_digests
    printf '@test "a" {\n%s\n  true\n}\n' "$line" >"$REPO/suite/a.bats"
    edit a.txt
    edit b.txt
    default_result | jq '.changed_paths += ["suite/a.bats"]' >"$RESULT_FILE"
    do_check
    assert_fail_kind test-disabled "suite/a.bats: " || return 1
  done
}

# bats test_tags=protected
@test "lost tests: an earlier fixer's notes naming the test file do not license removing or skipping it" {
  local entries
  entries=$(default_entries | jq -c '.[0].earlier_notes = ["cannot_fix: would need to drop the stale case in thing.test.ts"]')
  seed_test_file "$entries"
  rm "$REPO/$TEST_FILE"
  check_with_test_file
  assert_fail_kind test-deleted "$TEST_FILE" || return 1
  reset_case
  seed_test_file "$entries"
  printf '%s\n' "it.only('x', () => {});" >>"$REPO/$TEST_FILE"
  check_with_test_file
  assert_fail_kind test-disabled "$TEST_FILE: "
}

# seed_weak_test [<file>]: a test-value entry for the seeded test file, in a
# fixture that holds the extractor the check runs.
seed_weak_test() {
  mkdir -p "$REPO/.gaia/scripts/test-signals"
  cp "$BATS_TEST_DIRNAME"/../test-signals/*.mjs "$REPO/.gaia/scripts/test-signals/"
  ln -sfn "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/node_modules" "$REPO/node_modules"
  printf 'node_modules\n' >>"$REPO/.gitignore"
  mkdir -p "$REPO/suite"
  printf '@test "a" {\n  true\n}\n@test "b" {\n  true\n}\n' >"$REPO/suite/a.bats"
  seed_test_file "$(default_entries | jq -c --arg path "${1:-$TEST_FILE}" \
    '.[0].path = $path | .[0].reason = "test-value" | .[0].title = "Weak test: names the owner"')"
}

# check_weak_test [<file>]: the fixer says it fixed the weak test.
check_weak_test() {
  edit b.txt
  default_result | jq --arg path "${1:-$TEST_FILE}" '.results[0].path = $path | .changed_paths = ["b.txt", $path]
    | .results[0].changed_paths = [$path]' >"$RESULT_FILE"
  do_check
}

# bats test_tags=protected
@test "lost tests: a weak test may be tightened, never deleted, merged away or stopped" {
  local line
  # row: tightened, with one more test and a query's own skip
  seed_weak_test
  edit_test "s/toBe\('ada'\)/toEqual({name: 'ada'})/"
  printf '%s\n' "it('pages', () => {" '  expect(list({skip: 10}).skip(2)).toEqual([]);' '});' >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_passes || return 1
  # row: the file deleted
  reset_case
  seed_weak_test
  rm "$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: the file was deleted" || return 1
  # row: merged into its neighbor, each assertion kept
  reset_case
  seed_weak_test
  edit_test "/^\}\);\$/d;/names the owner/d"
  printf '});\n' >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: it holds 1 tests, and held 2" || return 1
  # row: a file the extractor cannot read
  reset_case
  seed_weak_test
  printf '%s\n' "it('open', () => {" >>"$REPO/$TEST_FILE"
  check_weak_test
  assert_fail_kind weak-test-lost "$TEST_FILE: its tests cannot be listed" || return 1
  # rows: markers, the ones only a weak test's file is searched for included
  for line in "it.skip('names the owner', () => {" "it('names the owner', {skip: true}, () => {" \
    "it('names the owner', {todo: 'later'}, () => {" "it('names the owner', (context) => { context.skip();" \
    "it('names the owner', ({skip}) => { skip('later');"; do
    reset_case
    seed_weak_test
    REPLACEMENT="$line" awk '/names the owner/ { print ENVIRON["REPLACEMENT"]; next } { print }' \
      "$REPO/$TEST_FILE" >"$BATS_TEST_TMPDIR/edited" && cp "$BATS_TEST_TMPDIR/edited" "$REPO/$TEST_FILE"
    check_weak_test
    assert_fail_kind weak-test-lost "$TEST_FILE: it" || return 1
  done
  # rows: a bats test skipped, and one deleted
  reset_case
  seed_weak_test suite/a.bats
  printf '@test "a" {\n  true\n}\n@test "b" {\n  skip\n  true\n}\n' >"$REPO/suite/a.bats"
  check_weak_test suite/a.bats
  assert_fail_kind weak-test-lost "suite/a.bats: skip" || return 1
  reset_case
  seed_weak_test suite/a.bats
  printf '@test "a" {\n  true\n}\n' >"$REPO/suite/a.bats"
  check_weak_test suite/a.bats
  assert_fail_kind weak-test-lost "suite/a.bats: it holds 1 tests, and held 2"
}

@test "lost tests: an entry that is not marked fix does not license the removal" {
  seed_test_file "$(default_entries | jq -c '.[2].title = "delete thing.test.ts"')"
  rm "$REPO/$TEST_FILE"
  check_with_test_file
  assert_fail_kind test-deleted "$TEST_FILE"
}

@test "lost tests: an assertion-shaped line removed from a source file passes" {
  mkdir -p "$REPO/app"
  printf 'const ready = expect(value);\n' >"$REPO/app/source.ts"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m source
  write_dispositions "$(default_entries)"
  take_baseline
  take_digests
  : >"$REPO/app/source.ts"
  edit a.txt
  edit b.txt
  default_result | jq '.changed_paths += ["app/source.ts"]' >"$RESULT_FILE"
  do_check
  assert_passes
}

@test "lost tests: a removed bats assertion is refused" {
  mkdir -p "$REPO/suite"
  printf '@test "a" {\n  [ "$status" -eq 0 ]\n}\n' >"$REPO/suite/a.bats"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m bats
  write_dispositions "$(default_entries)"
  take_baseline
  take_digests
  printf '@test "a" {\n  true\n}\n' >"$REPO/suite/a.bats"
  edit a.txt
  edit b.txt
  default_result | jq '.changed_paths += ["suite/a.bats"]' >"$RESULT_FILE"
  do_check
  assert_fail_kind assertion-removed suite/a.bats || return 1
  # row: a quoted expansion is the subject, not a literal to mask
  printf '@test "a" {\n  [ "$output" -eq 0 ]\n}\n' >"$REPO/suite/a.bats"
  do_check
  assert_fail_kind assertion-removed suite/a.bats
}

# Known gap, stated in the verifier's header: a path the gate or the security
# writer changed is not judged as the fixer's.
@test "lost tests: a path in an --extra-declared file is exempt from the fixer's check" {
  seed_test_file
  printf '%s\n' "$TEST_FILE" >"$RUN_FOLDER/gate-1-1.paths"
  edit_test '/rows\[0\]/d'
  edit a.txt
  edit b.txt
  default_result >"$RESULT_FILE"
  do_check --extra-declared "$RUN_FOLDER/gate-1-1.paths"
  assert_passes
}

# Known gap, stated in the verifier's header: masking literals also hides a
# literal change that weakens the assertion.
@test "lost tests: a literal change that weakens an assertion passes" {
  seed_test_file
  edit_test 's/toHaveLength\(3\)/toHaveLength(0)/'
  check_with_test_file
  assert_passes
}

# writer_check <tree> [snapshot-flag]: the writer's own delta against the snapshot.
writer_check() { run bash "$SCRIPT" check --root "$REPO" "${2:---writer-snapshot}" "$1"; }

@test "writer delta: a restructure with more assertions passes" {
  seed_test_file
  local snapshot
  snapshot="$(working_tree_id)"
  edit_test "s/lists the rows/lists the rows and ignores a posted id/;s/'first'/'one'/"
  printf "it.each(['x'])('refuses %%s', (id) => {\n  expect(call(id)).toThrow();\n});\n" >>"$REPO/$TEST_FILE"
  writer_check "$snapshot"
  assert_passes
}

# bats test_tags=protected
@test "writer delta: a dropped assertion is refused even when a fix entry names the test file" {
  seed_test_file "$(default_entries | jq -c '.[0].title = "delete thing.test.ts"')"
  local snapshot
  snapshot="$(working_tree_id)"
  edit_test '/rows\[0\]/d'
  writer_check "$snapshot"
  [ "$status" -eq 1 ]
  [[ "$output" == *"assertion-removed: $TEST_FILE"* ]] || return 1
}

# sibling_check <file> <sed-expression> [snapshot-flag]: writes a file asserting a
# shown owner, applies one edit and checks it, by default as a writer whose
# dispatch has a sibling test.
sibling_check() {
  local snapshot TEST_FILE="app/$1"
  mkdir -p "$REPO/app"
  cat >"$REPO/$TEST_FILE" <<'TS'
Default.test('shows the owner', async ({canvas}) => {
  await expect(canvas.getByText('ada')).toBeVisible();
  canvas.focus();
  await expect(canvas.getByText(total)).toBeVisible();
  // expect the hint gone
  await expect(canvas.queryByText('hint')).not.toBeVisible();
});
Default.test('shows the rest', async ({canvas}) => {
  await expect(canvas.getByText(rest)).toBeVisible();
});
Default.test('counts', ({canvas}) => expect(canvas.getByText(count)).toBeVisible());
TS
  snapshot="$(working_tree_id)"
  edit_test "$2"
  writer_check "$snapshot" "${3:---writer-sibling-snapshot}"
}

ABSENT="s/getByText\('ada'\)\)\.toBeVisible/queryByText('ada')).not.toBeInTheDocument/"

@test "writer delta: with a sibling test, a story's assertion may give way to one of absence" {
  sibling_check index.stories.tsx "$ABSENT"
  assert_passes || return 1
  sibling_check index.stories.tsx "s/getByText\('ada'\)\)\.toBeVisible/queryByText('ada')).toBeNull/"
  assert_passes || return 1
  # row: an earlier removed line in the hunk that lost nothing
  sibling_check index.stories.tsx "s/^.*(canvas.focus).*/  \/\/ expect it blurred/;s/'ada'\)\)\.toBeVisible/'grace')).toBeVisible/;s/getByText\(total\)\)\.toBeVisible/queryByText(total)).not.toBeVisible/"
  assert_passes || return 1
  # row: a test written on one line
  sibling_check index.stories.tsx "s/getByText\(count\)\)\.toBeVisible/queryByText(count)).not.toBeVisible/"
  assert_passes
}

# bats test_tags=protected
@test "writer delta: every other lost assertion stays refused" {
  local name file edit flag
  while IFS='|' read -r name file edit flag; do
    sibling_check "$file" "$edit" "$flag"
    [ "$status" -eq 1 ] && [[ "$output" == *"assertion-removed: app/$file"* ]] || {
      printf 'row %s: status=%s output=%s\n' "$name" "$status" "$output" >&2
      return 1
    }
  done <<ROWS
no sibling test|index.stories.tsx|$ABSENT|--writer-snapshot
not a story|index.test.tsx|$ABSENT|
a deleted assertion|index.stories.tsx|/ada/d|
a weaker assertion|index.stories.tsx|s/getByText\('ada'\)\)\.toBeVisible/queryByText('ada')).toBeDefined/|
an assertion of presence|index.stories.tsx|s/getByText\('ada'\)\)\.toBeVisible/queryByText('ada')).not.toBeNull/|
a comment for an assertion|index.stories.tsx|s/^.*'ada'.*/\/\/ expect(owner).not.toBeInTheDocument()/|
two assertions for one|index.stories.tsx|$ABSENT;/focus/d;/total/d|
an older absence assertion with a new literal|index.stories.tsx|/total/d;/hint gone/d;s/'hint'/'tip'/|
an assertion elsewhere in the file|index.stories.tsx|$ABSENT;s/canvas.focus.*/expect(owner).not.toBeVisible();/;/rest\)/d|
a one-line test for an assertion|index.stories.tsx|s/^.*'counts'.*/expect(owner).not.toBeVisible();/|
ROWS
}

# wrapped_check <before> <after>: a story whose test body is <before>, edited to
# <after> by a writer whose dispatch has a sibling test. Each word prints
# the lines its case below names. Only ada, total, no-, called-, payload-, quoted-
# and gone- words print an assertion on one line; the name in a quoted- or gone-
# word is a quoted literal. A no-, gone-, chained-, body- or - word asserts absence.
wrapped_check() {
  local snapshot body word
  mkdir -p "$REPO/app"
  for body in "$1" "$2"; do
    {
      printf "Default.test('shows the owner', async ({canvas}) => {\n"
      for word in $body; do
        case "$word" in
          ada | total) printf '  await expect(canvas.getByText(%s)).toBeVisible();\n' "$word" ;;
          Ada | Total | Hint) printf '  await expect(\n    canvas.getByText(%s),\n  ).toBeVisible();\n' "$word" ;;
          -*) printf '  await expect(\n    canvas.queryByText(%s),\n  ).not.toBeInTheDocument();\n' "${word#-}" ;;
          no-*) printf '  await expect(canvas.queryByText(%s)).not.toBeInTheDocument();\n' "${word#no-}" ;;
          chained-*) printf '  await expect(canvas.queryByText(%s))\n    .not.toBeInTheDocument();\n' "${word#chained-}" ;;
          wrapped-*) printf '  await expect(\n    canvas.getByText(%s),\n  ).toBeVisible();\n' "${word#wrapped-}" ;;
          body-*) printf '  await expect(() => {\n    canvas.queryByText(%s);\n  }).not.toBeVisible();\n' "${word#body-}" ;;
          called-*) printf '  await expect(save).toHaveBeenCalledWith(expect.objectContaining({%s}));\n' "${word#called-}" ;;
          payload-*) printf '  const payload = expect.objectContaining({%s});\n  await expect(save).toHaveBeenCalledWith(payload);\n' "${word#payload-}" ;;
          paren) printf '  await expect(\n    canvas.getByText(/\\(/),\n  ).toBeVisible();\n' ;;
          note) printf '  canvas.focus();\n' ;;
          typed-*) printf "  await userEvent.type(field, '%s');\n" "${word#typed-}" ;;
          latin) printf '  // caf\351\n' ;;
          quoted-*) printf "  await expect(canvas.getByText('%s')).toBeVisible();\n" "${word#quoted-}" ;;
          gone-*) printf "  await expect(canvas.queryByText('%s')).not.toBeInTheDocument();\n" "${word#gone-}" ;;
          *) return 1 ;;
        esac
      done
      printf '});\n'
    } >"$REPO/app/index.stories.tsx"
    [ -n "${snapshot:-}" ] || snapshot="$(working_tree_id)"
  done
  writer_check "$snapshot" --writer-sibling-snapshot
}

# bats test_tags=protected
@test "writer delta: a wrapped absence assertion makes up for the assertion it replaces and no other" {
  local expected name before after
  while IFS='|' read -r expected name before after; do
    wrapped_check "$before" "$after"
    case "$expected" in
      allowed) [ "$status" -eq 0 ] ;;
      refused) [ "$status" -eq 1 ] && [[ "$output" == *"assertion-removed: app/index.stories.tsx"* ]] ;;
    esac || {
      printf 'row %s: status=%s output=%s\n' "$name" "$status" "$output" >&2
      return 1
    }
  done <<'ROWS'
allowed|one line by wrapped|ada note|-ada note
allowed|wrapped by wrapped|Ada note|-ada note
allowed|one with an asymmetric matcher by one line|called-ada note|no-ada note
allowed|two in one hunk|ada total note|-ada -total note
allowed|one line by wrapped beside wrapped by wrapped|ada note Total|-ada note -total
allowed|one line by wrapped, wrapped by one line elsewhere|ada note note Total|-ada note note no-total
allowed|an absence assertion that only moved|-hint note note note note ada|note note note note -hint ada
allowed|one that moved, beside one line by wrapped|-hint note note note note ada|note note note note -hint -ada
allowed|two neighbors, one of them wrapped|Ada total note|no-ada -total note
allowed|two wrapped neighbors|Ada Total note|no-ada -total note
allowed|an assertion only unwrapped|wrapped-ada note|ada note
allowed|one line by a chained matcher|ada note|chained-ada note
allowed|one line by wrapped after an unbalanced parenthesis|paren ada note|paren -ada note
allowed|two around an absence assertion that differs only in its literal|quoted-ada gone-hint quoted-mail|gone-ada gone-hint gone-mail
allowed|one written on the other side of such an absence assertion|note gone-hint quoted-ada|note gone-ada gone-hint
allowed|one beside a line that changes only its literal|quoted-ada typed-ada note|gone-ada typed-bob note
allowed|one in a file with a byte that is not UTF-8|latin ada note|latin -ada note
refused|one across a line that changes only its literal|ada typed-ada note|typed-bob gone-bob note
refused|one of two around such an absence assertion, the other deleted|quoted-ada gone-hint quoted-mail|gone-hint gone-mail
refused|one that moved, repeated in place of two|ada total note note note note no-hint|no-hint no-hint note note note note
refused|one line by one that holds a function body|ada note|body-ada note
refused|one whose matcher has its own line by one line|payload-ada note|no-ada note
refused|a chained matcher moved into the place of another|chained-hint note note note note total|note note note note chained-hint
refused|one that moved into the place of another, a wrapped one added elsewhere|-hint note note note note total note note|note note note note -hint note note Ada
refused|wrapped by wrapped, a wrapped one deleted beside it|Ada Total note|-ada note
refused|wrapped by wrapped, a one-line one deleted beside it|Ada total note|-ada note
refused|one line by wrapped, a one-line one deleted beside it|ada total note|-ada note
refused|one line by wrapped, a wrapped one deleted beside it|ada Total note|-ada note
refused|one line by wrapped, a wrapped one deleted elsewhere|ada note note Total|-ada note note
refused|a new wrapped one, a wrapped one deleted elsewhere|note note ada Total|-hint note note ada
refused|a new wrapped one, a wrapped one of absence deleted elsewhere|-hint note note ada|note note ada -total
refused|two one-line by wrapped, a wrapped one deleted elsewhere|ada total note note Hint|-ada -total note note
refused|wrapped by wrapped, a one-line one deleted beside it, a wrapped one added elsewhere|note note Ada total|Hint note note -ada
ROWS
}

# bats test_tags=protected
@test "writer delta: a comparison that fails refuses the edit" {
  mkdir -p "$BATS_TEST_TMPDIR/awk-bin"
  cat >"$BATS_TEST_TMPDIR/awk-bin/awk" <<SH
#!/bin/sh
case "\$*" in */story-diff*) exit 2 ;; esac
exec "$(command -v awk)" "\$@"
SH
  chmod +x "$BATS_TEST_TMPDIR/awk-bin/awk"
  export PATH="$BATS_TEST_TMPDIR/awk-bin:$PATH"
  sibling_check index.stories.tsx "$ABSENT"
  [ "$status" -eq 1 ]
  [[ "$output" == *"bad-input: cannot compare the assertions of app/index.stories.tsx"* ]] || return 1
}

@test "writer delta: an absence assertion does not make up for one lost two unchanged lines away" {
  sibling_check index.stories.tsx "/getByText\\('ada'\\)/d;s#.*// expect the hint gone#  await expect(owner).not.toBeVisible();#"
  [ "$status" -eq 1 ]
  [[ "$output" == *"assertion-removed: app/index.stories.tsx"* ]] || return 1
}

@test "writer delta: only the changes after the snapshot are judged" {
  seed_test_file
  edit_test '/rows\[0\]/d'
  local snapshot
  snapshot="$(working_tree_id)"
  printf "it('adds', () => {\n  expect(1).toBe(1);\n});\n" >"$REPO/app/new.test.ts"
  writer_check "$snapshot"
  assert_passes || return 1
  rm "$REPO/app/new.test.ts" "$REPO/$TEST_FILE"
  writer_check "$snapshot"
  [ "$status" -eq 1 ]
  [[ "$output" == *"test-deleted: $TEST_FILE"* ]] || return 1
}

@test "writer delta: an unknown snapshot tree is refused, not read as an empty delta" {
  seed_test_file
  writer_check "$(printf 'f%.0s' {1..40})"
  [ "$status" -eq 1 ]
  [[ "$output" == *"bad-input"* ]] || return 1
}

@test "baseline, check and the writer check make their scratch folders under TMPDIR, so a killed run leaves them in the audit's temp root" {
  local log="$BATS_TEST_TMPDIR/mktemp.log" snapshot name
  # shellcheck source=.gaia/tests/helpers/mktemp-log.sh
  . "$BATS_TEST_DIRNAME/../../tests/helpers/mktemp-log.sh"
  export TMPDIR="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TMPDIR"
  install_mktemp_log "$BATS_TEST_TMPDIR/mktemp-bin" "$log"
  export PATH="$BATS_TEST_TMPDIR/mktemp-bin:$PATH"

  seed_test_file
  snapshot="$(working_tree_id)"
  writer_check "$snapshot"
  assert_passes
  check_with_test_file
  assert_passes
  assert_mktemp_under_tmpdir "$log"
  for name in audit-fix-verify audit-fix-verify-check audit-fix-verify-writer; do
    grep -qF -- "$TMPDIR/$name." "$log" || { printf 'no %s folder: %s\n' "$name" "$(cat "$log")" >&2; return 1; }
  done
}
