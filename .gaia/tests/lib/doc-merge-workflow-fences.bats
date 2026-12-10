#!/usr/bin/env bats
# Executable-truth coverage for the shell fences in the merge runbook,
# `wiki/concepts/PR Merge Workflow.md`.
#
# Why this suite exists, and how it differs from every other prose suite in
# this directory. The existing prose suites (doc-countability-prose.bats,
# doc-debt-query.bats, ...) assert phrase
# presence, phrase absence, or cross-file byte-identity. All of them enforce
# prose-to-prose consistency, and none of them can tell whether a sentence is
# TRUE. A claim can be identical across five files, pinned by four tests, and
# false in all five; that is close to what #1537 turned out to be.
#
# `.claude/rules/pr-merge.md` makes reading that page a precondition of
# `gh pr merge` ("do not merge from memory"), so every command line in it is
# executable instruction: an agent reads the page and runs what it says. This
# suite treats the fences as the contract they already are.
#
# Three lenses, weakest to strongest:
#
#   1. The fence SET is covered. Every shell fence in the page matches exactly
#      one entry in the disposition table below, and every entry matches
#      exactly one fence. A fence added to the page with no entry stops this
#      suite, which is what forces the "can this one run here?" decision to be
#      made rather than skipped.
#   2. Every fence, runnable or not, parses; every repo path it cites exists;
#      and every `--flag` it hands a repo script is a flag that script accepts.
#      This is the lens that catches a rename or a flag drift in a fence
#      nobody can execute, which is most of them.
#   3. The runnable fences are EXECUTED, and the page's own stated outcome is
#      asserted against what they actually do.
#
# The fence body is pulled out of the page at run time and executed, never
# transcribed into this file. That is the whole point: a transcription would
# make this one more prose-to-prose suite, green while the page drifts. Where
# a fence carries a placeholder (`<N>`, `<main-checkout>`) or reaches the
# network, the test substitutes a fixture value into the extracted body by
# literal replacement, and says at the substitution site what it replaced and
# why.
#
# Honest limits, stated rather than implied:
#
#   - The fences that cannot run here at all, the ones reaching github.com and
#     the ones mutating this checkout, get lens 2 only. The disposition table
#     carries the reason per fence, which is the per-entry warrant, so this
#     names the set rather than counting it or listing it a second time.
#   - Lens 2's flag check proves a script still carries a parse arm for the
#     flag, not that the arm does what the page says it does. It is anchored
#     to the arm rather than matching the file anywhere, because a flag
#     deleted from a `case` and left behind in a usage comment would otherwise
#     keep the lens green, which is the shape it exists to catch.
#   - Nothing here reads the page's prose. A false sentence sitting beside a
#     correct fence is invisible to this suite. That class has no oracle in
#     this repository.
#   - Backticked repo paths in the page's BODY PROSE are already covered, for
#     the whole wiki rather than this page, by `gaia wiki dead-paths` behind
#     the lint stage of `/gaia-wiki`. That primitive reads inline code spans, which fence
#     bodies are not, so the two divide the surface rather than overlap; a
#     path lens over prose here would be a second copy of it.
#
# Assertion style: .claude/rules/bats-assertions.md. `.gaia/tests/` is
# release-excluded and out of wiki-style.md's scope.

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../../.." && pwd)"
  PAGE="${REPO_ROOT}/wiki/concepts/PR Merge Workflow.md"
  [ -f "$PAGE" ] || {
    echo "the audited page is absent: ${PAGE}" >&2
    return 1
  }
}

# ---------------------------------------------------------------------------
# Disposition table
#
# One row per shell fence, `id|anchor|mode|note`, with an optional trailing
# `|N` when the same fence text legitimately appears N times (default 1). The anchor is a literal
# substring that identifies exactly one fence; lens 1 proves that, so a
# copy-paste that makes two fences share an anchor stops the suite instead of
# silently halving its coverage. Line numbers are deliberately not used: they
# rot on the first edit above them, and a rotted anchor here would point at
# the wrong fence while still matching.
#
# mode `exec` promises a runner @test below whose name contains the id; lens 1
# checks that promise, so an `exec` row with no runner is a hole that fails
# rather than a row nobody notices.
# ---------------------------------------------------------------------------
fence_table() {
  cat <<'TABLE'
fork-check|--json isCrossRepository|static|reaches github.com for a live PR's fork flag
catchup-merge|git merge --no-edit "origin/$default_branch"|static|merges the default branch from origin into this checkout
audit-run|gaia audit run --pr <N>|static|runs the audit driver against a live PR
merge-and-poll|gh pr merge <N> --squash|static|merges a live PR
merge-poll|pr-wait-merge.sh --pr <N>|static|waits on a live PR's merge state and required checks; the local-sync confirmation fence repeats the same line|2
main-checkout-head|rev-parse --abbrev-ref HEAD|exec|read-only git plumbing, runs against a fixture checkout substituted for the placeholder
TABLE
}

# ---------------------------------------------------------------------------
# Fence extraction
# ---------------------------------------------------------------------------

# FENCE_OPEN_REGEX: the fence openers discovery reads. Every tag that carries
# shell, not `bash` alone, and tolerant of trailing whitespace.
#
# One constant rather than the pattern written at each site. Narrowed to
# ```bash, the lenses skipped a ```sh or ```shell fence entirely, and lens 1
# could not see the omission either: it reconciles the table against
# fence_count(), so both sides of that comparison came from the same narrowed
# pattern and agreed about a fence neither had read.
FENCE_OPEN_REGEX='^```(bash|sh|shell)[[:space:]]*$'

# fence_count: how many shell fences the page opens.
fence_count() {
  awk -v regex="$FENCE_OPEN_REGEX" '$0 ~ regex { opener_count++ } END { print opener_count + 0 }' "$PAGE"
}

# fence_body <n>: the body of the n-th shell fence, verbatim.
fence_body() {
  awk -v want="$1" -v regex="$FENCE_OPEN_REGEX" '
    $0 ~ regex { opener_count++; if (opener_count == want) { inside = 1 } ; next }
    /^```[[:space:]]*$/ && inside { inside = 0; next }
    inside { print }
  ' "$PAGE"
}

# untagged_fence_bodies: the bodies of fences opened with a bare
# ```, which discovery does not read.
#
# The complement of the discovery set, so the guard below can ask whether
# anything hides in it. A tagged non-shell fence is deliberately not here: a
# tag declares the block data rather than a command line.
untagged_fence_bodies() {
  awk '
    /^```/ {
      if (inside) { inside = 0; tag = ""; next }
      inside = 1
      tag = substr($0, 4)
      sub(/[[:space:]]+$/, "", tag)
      next
    }
    inside && tag == "" { print }
  ' "$PAGE"
}

# fence_indices_for <anchor>: every fence index whose body contains <anchor>
# as a literal substring, one per line. Literal via index(), never a regex:
# the anchors carry `-`, `.`, `$`, `(`, `{` and `<`, and a regex reading would
# match fences the table never meant to name.
fence_indices_for() {
  local anchor="$1" total i body
  total="$(fence_count)"
  i=1
  while [ "$i" -le "$total" ]; do
    body="$(fence_body "$i")"
    if awk -v anchor_text="$anchor" 'index($0, anchor_text) { found = 1 } END { exit found ? 0 : 1 }' <<<"$body"; then
      printf '%s\n' "$i"
    fi
    i=$((i + 1))
  done
}

# materialize <anchor>: writes the named fence's body to a fresh file and
# prints that path. Reading it from the page rather than restating it here is
# what makes an edit to the page an edit to what these tests execute.
materialize() {
  local anchor="$1" fence_index script
  fence_index="$(fence_indices_for "$anchor" | head -1)"
  [ -n "$fence_index" ] || {
    echo "no fence carries the anchor: ${anchor}" >&2
    return 1
  }
  script="${BATS_TEST_TMPDIR}/fence-${fence_index}.sh"
  fence_body "$fence_index" >"$script"
  printf '%s\n' "$script"
}

# sub_literal <file> <needle> <replacement>: literal, non-regex substitution,
# in place. Returns non-zero when the needle is absent, so a substitution that
# stops matching after a page edit fails the test rather than running an
# un-substituted body against the network.
sub_literal() {
  local file="$1" needle="$2" replacement="$3" substituted_file_path
  substituted_file_path="${file}.sub"
  awk -v needle_text="$needle" -v replacement_text="$replacement" '
    {
      line = $0
      rebuilt_line = ""
      while ((needle_position = index(line, needle_text)) > 0) {
        rebuilt_line = rebuilt_line substr(line, 1, needle_position - 1) replacement_text
        line = substr(line, needle_position + length(needle_text))
        hits++
      }
      print rebuilt_line line
    }
    END { exit hits ? 0 : 1 }
  ' "$file" >"$substituted_file_path" || {
    echo "substitution needle absent from ${file}: ${needle}" >&2
    rm -f "$substituted_file_path"
    return 1
  }
  mv "$substituted_file_path" "$file"
}

# all_fence_bodies: every fence body concatenated, for the whole-page lenses.
all_fence_bodies() {
  local total i
  total="$(fence_count)"
  i=1
  while [ "$i" -le "$total" ]; do
    fence_body "$i"
    i=$((i + 1))
  done
}

# cited_scripts: every repo-relative script path any fence hands to `bash`,
# deduped. The `bash ` prefix and the `.sh` suffix are both required, so this
# never answers with a directory.
cited_scripts() {
  all_fence_bodies \
    | grep -oE 'bash (\.gaia|\.github|\.claude)/[A-Za-z0-9_./-]+\.sh' \
    | sed 's/^bash //' \
    | sort -u
}

# cited_paths: every repo-relative path any fence names, script or not.
#
# The character class stops at `<`, so a placeholder path arrives truncated
# rather than excluded: `.claude/worktrees/<branch-name>` yields the bare
# directory `.claude/worktrees`, which a clean checkout does not carry. The
# existence check below therefore carries an explicit skip arm for it, beside
# the `.gaia/local/*` one, and that arm is load-bearing rather than defensive.
cited_paths() {
  all_fence_bodies \
    | grep -oE '(\.gaia|\.github|\.claude)/[A-Za-z0-9_./-]+[A-Za-z0-9_-]' \
    | sort -u
}

# flags_for <script-path>: the `--flags` the fences hand that script.
#
# Window: from the script path to the end of its own command. The truncations
# are what keep a neighbouring command's flags out. `$(` first, because a
# command substitution opened after the script path belongs to an ARGUMENT of
# it (`--flag "$(gh pr view ... --json author)"`), and `--json`
# there is gh's flag, not the resolver's. Then `)`, which closes the
# substitution the whole invocation may itself sit inside.
flags_for() {
  local script="$1"
  all_fence_bodies \
    | sed -e ':a' -e '/\\$/{N; s/\\\n[[:space:]]*/ /; ta' -e '}' \
    | awk -v script_command="bash $script" '
        {
          script_position = index($0, script_command)
          if (script_position == 0) next
          rest = substr($0, script_position + length(script_command))
          expression_position = index(rest, "$(")
          if (expression_position > 0) rest = substr(rest, 1, expression_position - 1)
          expression_position = index(rest, ")")
          if (expression_position > 0) rest = substr(rest, 1, expression_position - 1)
          print rest
        }
      ' \
    | grep -oE ' --[a-z][a-z-]*' \
    | tr -d ' ' \
    | sort -u
}

# script_parses_flag <script-path> <flag>: 0 when that script carries a parse
# arm for that flag.
#
# Anchored to the arm, not a substring match over the file. A flag deleted
# from a `case` and left behind in the usage header keeps a bare match green,
# which is precisely the drift the lens exists to see.
script_parses_flag() {
  grep -qE "(^|[|[:space:]])${2//./\\.}[)|=]" "$1"
}

# ---------------------------------------------------------------------------
# Lens 1: the fence set is covered
# ---------------------------------------------------------------------------

@test "fence set: the table claims every fence exactly once, each exec row has a runner and each static row a reason" {
  local total claimed_list claimed
  # Case: every table anchor names exactly one fence.
  fence_table | while IFS='|' read -r id anchor mode note; do
    [ -n "$id" ] || continue
    expected_hits=1
    case "$note" in
      *\|[0-9]*) expected_hits="${note##*|}" ;;
    esac
    # `|| true`: grep -c exits 1 on no match, and under bats' set -e the
    # assignment inherits that status, so the zero case, the rotted anchor
    # this case exists to catch, aborted before printing which anchor rotted.
    hits="$(fence_indices_for "$anchor" | grep -c . || true)"
    if [ "$hits" -ne "$expected_hits" ]; then
      echo "anchor for ${id} matched ${hits} fences, expected ${expected_hits}: ${anchor}" >&2
      exit 1
    fi
  done || return 1

  # Case: every fence in the page is claimed by exactly one table row. The
  # short-read guard: counting claimed fences against the page's own fence
  # count stops a new fence from entering the page unexamined.
  total="$(fence_count)"
  [ "$total" -gt 0 ] || { echo "the page opens no shell fences" >&2; return 1; }
  claimed_list="${BATS_TEST_TMPDIR}/claimed"
  fence_table | while IFS='|' read -r id anchor mode note; do
    [ -n "$id" ] || continue
    fence_indices_for "$anchor"
  done | sort -u >"$claimed_list"
  claimed="$(grep -c . "$claimed_list" || true)"
  if [ "$claimed" -ne "$total" ]; then
    echo "the page opens ${total} shell fences and the table claims ${claimed}" >&2
    echo "unclaimed fence indices:" >&2
    # Both sides sorted the same way. `seq` counts numerically and `sort -u`
    # collates lexically, and the two orders diverge at 10, which the table
    # already passed: comm would report every index from 10 up as unclaimed
    # and send the reader to repair rows that are correct.
    comm -23 <(seq 1 "$total" | sort) <(sort "$claimed_list") >&2
    return 1
  fi

  # Case: every exec row has a runner test naming its id.
  fence_table | while IFS='|' read -r id anchor mode note; do
    [ "$mode" = "exec" ] || continue
    if ! grep -qF -- "@test \"fence ${id}:" "$BATS_TEST_FILENAME"; then
      echo "table row ${id} is mode exec with no runner test in this file" >&2
      exit 1
    fi
  done || return 1

  # Case: every static row records why it cannot run here.
  fence_table | while IFS='|' read -r id anchor mode note; do
    [ "$mode" = "static" ] || continue
    if [ -z "$note" ]; then
      echo "table row ${id} is mode static with no reason recorded" >&2
      exit 1
    fi
  done
}

@test "fence set: an untagged fence carries no line the covered fences lack" {
  # The complement guard. Discovery reads tagged shell fences, so an untagged
  # block is outside every lens; this asks whether anything is hiding there.
  #
  # An empty complement means the discovery set is the whole set. The floor
  # below fails when the extractor reads no fenced lines.
  covered="${BATS_TEST_TMPDIR}/covered"
  all_fence_bodies >"$covered"
  [ -s "$covered" ] || { echo "the extractor read no fenced lines from ${PAGE}" >&2; return 1; }
  untagged_fence_bodies | while read -r line; do
    trimmed="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    [ -n "$trimmed" ] || continue
    if ! grep -qF -- "$trimmed" "$covered"; then
      echo "an untagged fence carries a line no covered fence does: ${trimmed}" >&2
      exit 1
    fi
  done
}

# ---------------------------------------------------------------------------
# Lens 2: static truth over every fence, runnable or not
# ---------------------------------------------------------------------------

@test "every fence parses as bash" {
  total="$(fence_count)"
  i=1
  while [ "$i" -le "$total" ]; do
    body="${BATS_TEST_TMPDIR}/parse-${i}.sh"
    # Placeholder tokens are normalized away first. `gh pr checks <N> | ...`
    # is not a parse error in the page, it is an unfilled argument slot: bash
    # reads `<N>` as an input redirect followed by an output redirect with no
    # target. Normalizing keeps the lens on real syntax rather than on the
    # page's own convention for naming a value the reader supplies.
    fence_body "$i" | sed 's/<[A-Za-z0-9|_.-]*>/PLACEHOLDER/g' >"$body"
    if ! bash -n "$body" 2>"${body}.err"; then
      echo "fence ${i} does not parse:" >&2
      cat "${body}.err" >&2
      return 1
    fi
    i=$((i + 1))
  done
}

@test "every repo path a fence cites exists in the tree" {
  paths="$(cited_paths)"
  [ -n "$paths" ] || {
    echo "no repo paths extracted from the fences; the extractor is broken" >&2
    return 1
  }
  printf '%s\n' "$paths" | while read -r cited_path; do
    [ -n "$cited_path" ] || continue
    # `.gaia/local/**` is runtime state a clean checkout does not carry, and
    # the fences name it as a destination rather than as a precondition.
    case "$cited_path" in
      .gaia/local/*) continue ;;
      .claude/worktrees*) continue ;;
    esac
    if [ ! -e "${REPO_ROOT}/${cited_path}" ]; then
      echo "a fence cites ${cited_path}, which is not in the tree" >&2
      exit 1
    fi
  done
}

@test "every flag a fence hands a repo script resolves to a parse arm in it" {
  scripts="$(cited_scripts)"
  [ -n "$scripts" ] || {
    echo "no scripts extracted from the fences; the extractor is broken" >&2
    return 1
  }
  joined="${BATS_TEST_TMPDIR}/joined"
  all_fence_bodies | sed -e ':a' -e '/\\$/{N; s/\\\n[[:space:]]*/ /; ta' -e '}' >"$joined"
  printf '%s\n' "$scripts" | while read -r cited_script; do
    [ -n "$cited_script" ] || continue
    found="$(flags_for "$cited_script")"
    # Per-element short-read guard, by a second expression rather than the
    # same one. An invocation that carries a flag at all is decidable without
    # the window truncations flags_for applies, so an extractor that collapses
    # to reading nothing is caught here per script, where a whole-set
    # non-empty check would stay satisfied on the other scripts' flags.
    if grep -qE "bash ${cited_script//./\\.}[^)]*--" "$joined" && [ -z "$found" ]; then
      echo "the page hands ${cited_script} at least one flag and the extractor read none" >&2
      exit 1
    fi
    for flag in $found; do
      if ! script_parses_flag "${REPO_ROOT}/${cited_script}" "$flag"; then
        echo "a fence passes ${flag} to ${cited_script}, which parses no such flag" >&2
        exit 1
      fi
    done
  done
}

# ---------------------------------------------------------------------------
# Lens 3: the runnable fences run, and do what the page says
# ---------------------------------------------------------------------------

@test "fence main-checkout-head: it names the branch the main checkout is holding" {
  script="$(materialize 'rev-parse --abbrev-ref HEAD')"
  # A fixture checkout rather than this one. The page's claim is that this
  # command discriminates `main` from a peer session's branch, and a checkout
  # that happens to sit on one of the two exercises only that arm; the
  # fixture is driven through both.
  fixture="${BATS_TEST_TMPDIR}/main-checkout"
  git init -q -b main "$fixture"
  git -C "$fixture" -c user.email=fence@example.invalid -c user.name=fence \
    commit -q --allow-empty -m 'fixture'
  sub_literal "$script" '<main-checkout>' "$fixture"
  run bash "$script"
  [ "$status" -eq 0 ]
  grep -qx 'main' <<<"$output"
  git -C "$fixture" checkout -q -b peer-branch
  run bash "$script"
  [ "$status" -eq 0 ]
  grep -qx 'peer-branch' <<<"$output"
}
