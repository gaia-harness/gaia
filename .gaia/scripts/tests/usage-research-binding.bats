#!/usr/bin/env bats
#
# Research attribution path form: a research Write binds session spend to
# research:<date>-<topic> only when it goes through the main checkout's absolute
# notebook research path. The same Write through a linked worktree's notebook
# symlink, or under the retired local research root, binds nothing;
# `usage.sh declare` is the route that does.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-research-binding.bats
#
# The ledger is built by running usage-flush.sh over transcripts this suite
# writes (never by hand-writing ledger files), and every assertion reads only
# `usage.sh initiative` output. Token totals are hand-added from the fixture
# usage blocks: sess-wt = (100+10) + (200+20) = 330, sess-main =
# (1000+100) + (2000+200) = 3300 (no cache tokens, so total = input + output).

bats_require_minimum_version 1.5.0

setup_file() {
  REAL="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd -P)"
  export REAL
  telemetry_names "$REAL/.gaia/local/telemetry" >"$BATS_FILE_TMPDIR/real-before"
}

# Entry names only, so a live session's flush growing usage.jsonl changes
# nothing. The dot-prefixed `.tmp.` names are the writers' temp files, which a
# live session's flush or branch-memo save creates in the shared main checkout
# mid-suite. The `.lock.d` directories and `specs.lock` are the ledger and
# sweep locks a live flush holds while it writes; a flush over a large ledger
# holds them for longer the more loaded the machine is, so a snapshot taken
# while one is held differs from one taken after with nothing wrong. In the
# real directory other sessions also leave and reclaim dead-owner locks
# mid-suite, so every `.lock.d` is ignored there; `list-dead-locks`, for a
# directory only the test writes, lists one whose owner process has ended.
telemetry_names() {
  local entry_name
  [ -d "$1" ] || return 0
  ls -A "$1" | { grep -vE '^\..*\.tmp\.|^specs\.lock$' || true; } | LC_ALL=C sort |
    while IFS= read -r entry_name; do
      case "$entry_name" in
        *.lock.d)
          [ "${2:-}" = list-dead-locks ] || continue
          lock_is_in_use "$1/$entry_name" && continue
          ;;
      esac
      printf '%s\n' "$entry_name"
    done
}

# lock_is_in_use <lock directory>: its owner is running, or it is being taken or
# released (no owner to read).
lock_is_in_use() {
  local owner=""
  read -r owner 2>/dev/null <"$1/owner" || return 0
  kill -0 "$owner" 2>/dev/null
}

assert_telemetry_names_unchanged() {
  local changes
  changes="$(diff "$1" <(telemetry_names "$2" "${3:-}"))" && return 0
  printf 'telemetry names changed (< removed, > added):\n%s\n' "$changes"
  return 1
}

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  USAGE="$SCRIPTS/usage.sh"
  FLUSH="$SCRIPTS/usage-flush.sh"
  RATES="$BATS_TEST_DIRNAME/fixtures/usage/resolve/rates-a.json"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  WORKTREE="$TEMPORARY_DIRECTORY/wt"
  PROJECTS_DIRECTORY="$TEMPORARY_DIRECTORY/projects"
  TEL="$MAIN/.gaia/local/telemetry"
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT
  mkdir -p "$MAIN" "$MAIN/.notebook/research" "$PROJECTS_DIRECTORY/$(encode_project_path "$MAIN")"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false \
    commit -q --allow-empty -m init
  git -C "$MAIN" worktree add -q -b side "$WORKTREE"
  ln -s "$MAIN/.notebook" "$WORKTREE/.notebook"
  register_hooks "$MAIN"
  # Every call below runs from outside any repo, so a missing --main-root
  # fails instead of resolving the real checkout.
  cd "$BATS_TEST_TMPDIR" || return 1
}

encode_project_path() { printf '%s' "$1" | LC_ALL=C sed 's/[^A-Za-z0-9]/-/g'; }

register_hooks() {
  mkdir -p "$1/.claude"
  cat >"$1/.claude/settings.json" <<'JSON'
{"hooks": {
  "Stop": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}],
  "SessionStart": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}]
}}
JSON
}

# transcript <session_id> <input-a> <output-a> <input-b> <output-b> <write-path>:
# one user line, then two assistant messages; the second carries the Write.
# Prints the transcript path.
transcript() {
  local session_id="$1" transcript_file
  transcript_file="$PROJECTS_DIRECTORY/$(encode_project_path "$MAIN")/$session_id.jsonl"
  {
    jq -nc --arg session_id "$session_id" --arg cwd "$MAIN" \
      '{type:"user",uuid:"u0",timestamp:"2026-10-01T00:00:00.000Z",cwd:$cwd,sessionId:$session_id,gitBranch:"main",message:{role:"user",content:"start"}}'
    jq -nc --arg session_id "$session_id" --arg cwd "$MAIN" --argjson input_tokens "$2" --argjson output_tokens "$3" \
      '{type:"assistant",uuid:"u-m1",timestamp:"2026-10-01T00:00:01.000Z",cwd:$cwd,sessionId:$session_id,gitBranch:"main",message:{id:"m1",model:"claude-opus-5-5",role:"assistant",usage:{input_tokens:$input_tokens,cache_creation_input_tokens:0,cache_read_input_tokens:0,output_tokens:$output_tokens},content:[{type:"text",text:"ok"}]}}'
    jq -nc --arg session_id "$session_id" --arg cwd "$MAIN" --argjson input_tokens "$4" --argjson output_tokens "$5" --arg write_path "$6" \
      '{type:"assistant",uuid:"u-m2",timestamp:"2026-10-01T00:00:02.000Z",cwd:$cwd,sessionId:$session_id,gitBranch:"main",message:{id:"m2",model:"claude-opus-5-5",role:"assistant",usage:{input_tokens:$input_tokens,cache_creation_input_tokens:0,cache_read_input_tokens:0,output_tokens:$output_tokens},content:[{type:"tool_use",id:"tu",name:"Write",input:{file_path:$write_path,content:"x"}}]}}'
    jq -nc --arg session_id "$session_id" --arg cwd "$MAIN" \
      '{type:"user",uuid:"u1",timestamp:"2026-10-01T00:00:03.000Z",cwd:$cwd,sessionId:$session_id,gitBranch:"main",message:{role:"user",content:[{type:"tool_result",tool_use_id:"tu",content:"done"}]}}'
  } >"$transcript_file"
  touch -t 202001010000 "$transcript_file"
  printf '%s' "$transcript_file"
}

flush() {
  bash "$FLUSH" --session "$1" --transcript "$2" --finished-main \
    --projects-root "$PROJECTS_DIRECTORY" --main-root "$MAIN" --telemetry-dir "$TEL"
}

# make_worktree_session <write-path>: sess-wt, 330 tokens.
make_worktree_session() { flush sess-wt "$(transcript sess-wt 100 10 200 20 "$1")"; }
# make_main_session <write-path>: sess-main, 3300 tokens.
make_main_session() { flush sess-main "$(transcript sess-main 1000 100 2000 200 "$1")"; }

init() {
  bash "$USAGE" initiative "$1" --main-root "$MAIN" --rate-table "$RATES" --projects-root "$PROJECTS_DIRECTORY"
}

has_line() { grep -qxF -- "$1" <<<"$output" || { printf 'missing line: [%s]\nin:\n%s\n' "$1" "$output" >&2; return 1; }; }

RESEARCH_WRITE_PATH="research/topic-x-2026-10-01/README.md"

# binding_refs: the research refs of the ledger's binding rows, one per line.
binding_refs() { jq -r 'select(.kind == "binding") | .ref' "$TEL/usage.jsonl"; }

@test "research Write path form: the main notebook path binds its topic; a worktree symlink path and the retired root bind nothing" {
  echo "case: a main-path Write binds its session; a worktree-path Write binds nothing"
  make_worktree_session "$WORKTREE/.notebook/$RESEARCH_WRITE_PATH"
  make_main_session "$MAIN/.notebook/$RESEARCH_WRITE_PATH"
  run init research:topic-x-2026-10-01
  [ "$status" -eq 0 ]
  has_line "  total (distinct segments): tokens 3,300  est. \$0.01"
  echo "case: a notebook Write binds its topic and a retired-root Write binds nothing, counted by rows"
  rm -rf "$TEL"
  flush sess-nb "$(transcript sess-nb 100 10 200 20 "$MAIN/.notebook/research/topic-a-2026-10-01/x.md")"
  flush sess-old "$(transcript sess-old 100 10 200 20 "$MAIN/.gaia/local/research/topic-b-2026-10-01/x.md")"
  [ "$(jq -s '[.[] | select(.kind == "binding")] | length' "$TEL/usage.jsonl")" -eq 1 ]
  [ "$(binding_refs)" = research:topic-a-2026-10-01 ]
  [ "$(jq -s '[.[] | select(.kind == "binding" and .ref == "research:topic-b-2026-10-01")] | length' "$TEL/usage.jsonl")" -eq 0 ]
  echo "case: a Write through a linked worktree's notebook symlink binds no row"
  rm -rf "$TEL"
  flush sess-link "$(transcript sess-link 100 10 200 20 "$WORKTREE/.notebook/research/topic-c-2026-10-01/x.md")"
  [ "$(jq -s '[.[] | select(.kind == "binding")] | length' "$TEL/usage.jsonl")" -eq 0 ]
  [ "$(jq -s '[.[] | select(.kind == "segment")] | length' "$TEL/usage.jsonl")" -ge 1 ]
  echo "case: the main-root operand picks the research root: a flush from outside any repo binds into the fixture"
  rm -rf "$TEL"
  [ ! -d "$BATS_TEST_TMPDIR/.git" ]
  flush sess-tree "$(transcript sess-tree 100 10 200 20 "$MAIN/.notebook/$RESEARCH_WRITE_PATH")"
  [ "$(binding_refs)" = research:topic-x-2026-10-01 ]
}

@test "declare binds a session's spend to a research initiative without a Write" {
  make_worktree_session "$WORKTREE/.notebook/$RESEARCH_WRITE_PATH"
  run bash "$USAGE" declare research:topic-y-2026-10-01 --session sess-wt \
    --main-root "$MAIN" --telemetry-dir "$TEL"
  [ "$status" -eq 0 ]
  run init research:topic-y-2026-10-01
  [ "$status" -eq 0 ]
  has_line "  total (distinct segments): tokens 330  est. \$0.00"
}

@test "a binding whose research folder is absent or later removed is still read and attributed without error" {
  echo "case: a binding to a research folder that never existed is read without error"
  rmdir "$MAIN/.notebook/research"
  make_main_session "$MAIN/.notebook/$RESEARCH_WRITE_PATH"
  [ ! -e "$MAIN/.notebook/research/topic-x-2026-10-01" ]
  run --separate-stderr init research:topic-x-2026-10-01
  [ "$status" -eq 0 ]
  [ -z "$stderr" ]
  has_line "  total (distinct segments): tokens 3,300  est. \$0.01"
  echo "case: a binding whose research folder was removed after the flush is still read and attributed"
  rm -rf "$TEL"
  mkdir -p "$MAIN/.notebook/research/topic-x-2026-10-01"
  make_main_session "$MAIN/.notebook/$RESEARCH_WRITE_PATH"
  rm -rf "$MAIN/.notebook"
  run --separate-stderr init research:topic-x-2026-10-01
  [ "$status" -eq 0 ]
  [ -z "$stderr" ]
  has_line "  total (distinct segments): tokens 3,300  est. \$0.01"
}

@test "the telemetry-untouched check passes over a writer's temp file, a held lock and a grown ledger" {
  local stand_in="$BATS_TEST_TMPDIR/stand-in-telemetry"
  mkdir -p "$stand_in"
  head -c 4000 /dev/zero >"$stand_in/usage.jsonl"
  telemetry_names "$stand_in" >"$BATS_TEST_TMPDIR/stand-in-before"
  : >"$stand_in/.usage-cursors.tmp.4242"
  mkdir "$stand_in/specs.lock.d" "$stand_in/usage-sweep.lock.d"
  printf '%s\n' "$$" >"$stand_in/specs.lock.d/owner"
  : >"$stand_in/specs.lock"
  head -c 9000 /dev/zero >>"$stand_in/usage.jsonl"
  assert_telemetry_names_unchanged "$BATS_TEST_TMPDIR/stand-in-before" "$stand_in"

  # A lock whose owner has ended was left behind. The pid is past every
  # platform's maximum, so no process can ever hold it.
  printf '99999999\n' >"$stand_in/specs.lock.d/owner"
  # The comparison the real directory gets ignores it all the same.
  assert_telemetry_names_unchanged "$BATS_TEST_TMPDIR/stand-in-before" "$stand_in"
  run assert_telemetry_names_unchanged "$BATS_TEST_TMPDIR/stand-in-before" "$stand_in" list-dead-locks
  [ "$status" -eq 1 ]
  grep -qF '> specs.lock.d' <<<"$output"
}

@test "the real checkout's telemetry directory is untouched by this suite" {
  # Keep this case last in the file, so it sees every earlier case's writes.
  assert_telemetry_names_unchanged "$BATS_FILE_TMPDIR/real-before" "$REAL/.gaia/local/telemetry"
}
