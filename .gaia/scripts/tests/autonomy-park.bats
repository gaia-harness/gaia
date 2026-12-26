#!/usr/bin/env bats
# Guards .gaia/scripts/autonomy-park.sh, the park procedure.
#
# Each test runs the real script, copied with its sibling libraries into a
# throwaway repository whose origin is a bare remote. `gh` is a stub on PATH
# that logs its argv and keeps the comment body.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  # An inherited GAIA_AUDIT_CHILD=1 would refuse every park in this suite.
  unset GAIA_AUDIT_CHILD
  WORK="$BATS_TEST_TMPDIR/work"
  REMOTE="$BATS_TEST_TMPDIR/origin.git"
  BIN="$BATS_TEST_TMPDIR/bin"
  export GH_LOG="$BATS_TEST_TMPDIR/gh.log"
  export GH_BODY="$BATS_TEST_TMPDIR/gh-body.md"
  export GH_STUB_FAIL=""
  mkdir -p "$WORK/.gaia/scripts" "$BIN"
  local library
  for library in autonomy-park.sh autonomy-park-paths-lib.sh autonomy-lib.sh main-root-lib.sh branch-name-lib.sh usage-lib.sh machine-local-ref-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$library" "$WORK/.gaia/scripts/$library"
  done
  cp "$REPO_ROOT/.gaia/autonomy-park-reasons.json" "$WORK/.gaia/autonomy-park-reasons.json"
  REASONS="$WORK/.gaia/autonomy-park-reasons.json"
  export GH_EXISTING_COMMENT=""
  printf '%s\n' '#!/usr/bin/env bash' \
    'printf "%s\n" "$*" >> "$GH_LOG"' \
    'if [ "$1" = api ] && [ "$2" = user ]; then echo park-bot; exit 0; fi' \
    'if [ "$1" = api ] && [[ "$2" == */comments ]]; then printf "%s\n" "$GH_EXISTING_COMMENT"; exit 0; fi' \
    'if [ -n "$GH_STUB_FAIL" ]; then echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2; exit 4; fi' \
    'while [ "$#" -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "$GH_BODY"; [[ "$1" == body=@* ]] && cp "${1#body=@}" "$GH_BODY"; shift; done' > "$BIN/gh"
  chmod +x "$BIN/gh"
  export PATH="$BIN:$PATH"

  git init -q --bare "$REMOTE"
  git -C "$WORK" init -q -b main
  git -C "$WORK" config user.email park@example.invalid
  git -C "$WORK" config user.name park
  git -C "$WORK" add -A
  git -C "$WORK" commit -q -m base
  git -C "$WORK" remote add origin "$REMOTE"
  git -C "$WORK" push -q origin main
  git -C "$WORK" checkout -q -b feat/12-park-me
  git -C "$WORK" commit -q --allow-empty -m work
  RUN_DIRECTORY="$WORK/.gaia/local/runs/feat/12-park-me"
  MARKER="$RUN_DIRECTORY/$(jq -r .marker_file "$REASONS")"
}

# limited <command...>: the command, killed after 60 s, so one that never ends
# fails its test and not the run. bats' own BATS_TEST_TIMEOUT can leave its
# countdown running, which holds the suite's output open until it ends.
limited() { perl -e 'alarm 60; exec @ARGV' "$@"; }

park() {
  run limited bash -c 'cd "$1" && shift && exec bash .gaia/scripts/autonomy-park.sh "$@"' park "$WORK" "$@"
}

remote_head() {
  git -C "$REMOTE" rev-parse --verify --quiet "refs/heads/$1"
}

# no_side_effects: nothing pushed, no comment, no marker, no state.
no_side_effects() {
  [ -z "$(remote_head feat/12-park-me)" ] || return 1
  [ ! -e "$GH_LOG" ] || return 1
  [ ! -e "$MARKER" ] || return 1
  [ ! -e "$RUN_DIRECTORY/STATE.md" ]
}

@test "merge-ready: saves state, pushes, comments, then writes the marker and prints the next step" {
  mkdir -p "$RUN_DIRECTORY"
  printf '# State\n\n## Facts\n\n- kept line\n\nNEXT: re-run the audit\n' > "$RUN_DIRECTORY/STATE.md"
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  [ "$output" = "Parked merge-ready on feat/12-park-me (PR #34). Next: send a PushNotification if that tool is available, then end this iteration and schedule no work on this item." ]
  [ "$(remote_head feat/12-park-me)" = "$(git -C "$WORK" rev-parse HEAD)" ]
  grep -qx 'pr comment 34 --body-file .*' "$GH_LOG"
  grep -qF "$(jq -r '.reasons["merge-ready"].resume' "$REASONS")" "$GH_BODY"
  grep -qxF '**The audit cleared this pull request.** Review it and merge it when you are ready.' "$GH_BODY"
  jq -e --arg head "$(git -C "$WORK" rev-parse HEAD)" \
    '.schema == 1 and .reason == "merge-ready" and .branch == "feat/12-park-me" and .pr == 34 and .head == $head
     and (.parked_at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$"))' "$MARKER"
  grep -qx -- '- kept line' "$RUN_DIRECTORY/STATE.md"
  grep -qx 'NEXT: re-run the audit' "$RUN_DIRECTORY/STATE.md"
  grep -qx -- '- Reason: merge-ready (a merge waiting for you)' "$RUN_DIRECTORY/STATE.md"
  grep -qx -- '- PR: #34' "$RUN_DIRECTORY/STATE.md"
}

@test "a conflicted autonomy-lib.sh does not stop the park" {
  printf '<<<<<<< HEAD\n' >"$WORK/.gaia/scripts/autonomy-lib.sh"
  # The sweep's hold on the tree, which the park lifts without that library.
  physical=$(cd -P "$WORK" && pwd -P)
  hold="$physical/.gaia/local/protected/autonomy-pending-park/${physical//\//+}"
  mkdir -p "${hold%/*}"
  printf '{}\n' >"$hold"
  park --reason question --detail 'resolve the conflict'
  [ "$status" -eq 0 ]
  [ -f "$MARKER" ]
  [ ! -e "$hold" ]
}

# bats test_tags=protected
@test "an audit child is refused before any input check or side effect; the same call without the marker parks" {
  GAIA_AUDIT_CHILD=1 park --reason merge-ready --pr 34
  [ "$status" -eq 2 ]
  [[ "$output" == "autonomy-park: refused: an audit child never parks"* ]]
  no_side_effects
  # Input the park would otherwise reject: the refusal still comes first.
  GAIA_AUDIT_CHILD=1 park --reason later --pr 3x
  [ "$status" -eq 2 ]
  [[ "$output" == "autonomy-park: refused: an audit child never parks"* ]]
  GAIA_AUDIT_CHILD=1 park
  [[ "$output" == "autonomy-park: refused: an audit child never parks"* ]]
  no_side_effects
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  [ -e "$MARKER" ]
}

@test "audit: needs --pr; the comment carries the detail and the resume step, the marker the reason" {
  park --reason audit --detail "final gate: typecheck"
  [ "$status" -eq 2 ]
  [[ "$output" == *"needs --pr"* ]]
  no_side_effects
  park --reason audit --pr 34 --detail "final gate: typecheck"
  [ "$status" -eq 0 ]
  grep -qxF "**$(jq -r '.reasons.audit.headline' "$REASONS")**" "$GH_BODY"
  grep -qx 'final gate: typecheck' "$GH_BODY"
  grep -qF "$(jq -r '.reasons.audit.resume' "$REASONS")" "$GH_BODY"
  jq -e '.reason == "audit" and .pr == 34' "$MARKER"
  grep -qx -- '- Reason: audit (an audit that did not clear this PR)' "$RUN_DIRECTORY/STATE.md"
}

@test "--unpushed-branch parks that branch at its own commit, detached or on another branch, and pushes nothing" {
  local place
  for place in '--detach' '-b other'; do
    # shellcheck disable=SC2086 # two words for the second one
    git -C "$WORK" checkout -q $place
    git -C "$WORK" commit -q --allow-empty -m unreviewed
    rm -f "$MARKER"
    park --reason audit --pr 34 --detail "HEAD moved" --unpushed-branch feat/12-park-me
    [ "$status" -eq 0 ]
    [ "$(git -C "$REMOTE" for-each-ref --format='%(refname)')" = refs/heads/main ]
    jq -e --arg head "$(git -C "$WORK" rev-parse refs/heads/feat/12-park-me)" \
      '.branch == "feat/12-park-me" and .head == $head' "$MARKER"
    grep -qx 'HEAD moved' "$GH_BODY"
    grep -qx -- '- Push: skipped, HEAD moved during the audit' "$RUN_DIRECTORY/STATE.md"
  done
}

@test "--unpushed-branch refuses a branch the clone does not have" {
  park --reason audit --pr 34 --detail "HEAD moved" --unpushed-branch feat/none
  [ "$status" -eq 2 ]
  no_side_effects
}

@test "question with no PR: pushes and parks without a comment; the detail lands in the state" {
  park --reason question --detail "Which name should the flag take?"
  [ "$status" -eq 0 ]
  [ -n "$(remote_head feat/12-park-me)" ]
  [ ! -e "$GH_LOG" ]
  jq -e '.reason == "question" and .pr == null' "$MARKER"
  grep -qx -- '- Detail: Which name should the flag take?' "$RUN_DIRECTORY/STATE.md"
}

@test "question with a PR puts the question in the comment" {
  park --reason question --pr 9 --detail "Which name should the flag take?"
  [ "$status" -eq 0 ]
  grep -qxF '**A run on this pull request has a question only you can answer.**' "$GH_BODY"
  grep -qx 'Which name should the flag take?' "$GH_BODY"
  # Its own marker, so a later audit or merge-ready park never edits over it.
  [ "$(head -n 1 "$GH_BODY")" = '<!-- gaia:autonomy-park:question -->' ]
}

# No case covers a plan-style branch name: the comment never carries the branch,
# so the machine-local reference scan, which reads only the caller's text, never
# sees one.

@test "--no-comment saves the state, pushes and writes the marker, with no gh call" {
  park --reason audit --pr 34 --detail "final gate: typecheck" --no-comment
  [ "$status" -eq 0 ]
  [ "$(remote_head feat/12-park-me)" = "$(git -C "$WORK" rev-parse HEAD)" ]
  [ ! -e "$GH_LOG" ]
  jq -e '.reason == "audit" and .pr == 34' "$MARKER"
  grep -qx -- '- Detail: final gate: typecheck' "$RUN_DIRECTORY/STATE.md"
}

@test "--body-file posts that text, under the marker, in place of the headline and detail" {
  printf '**The audit stopped on this pull request and needs you.**\n' > "$BATS_TEST_TMPDIR/body.md"
  park --reason audit --pr 34 --detail "final gate: typecheck" --body-file "$BATS_TEST_TMPDIR/body.md"
  [ "$status" -eq 0 ]
  [ "$(cat "$GH_BODY")" = "$(printf '<!-- gaia:autonomy-park -->\n**The audit stopped on this pull request and needs you.**')" ]
  jq -e '.reason == "audit" and .pr == 34' "$MARKER"
}

@test "--body-file is refused with --no-comment, without --pr, empty, or naming a machine-local reference, before any side effect" {
  printf 'body\n' > "$BATS_TEST_TMPDIR/body.md"
  park --reason audit --pr 34 --detail d --no-comment --body-file "$BATS_TEST_TMPDIR/body.md"
  [ "$status" -eq 2 ]
  [[ "$output" == *"exclusive"* ]]
  park --reason question --detail d --body-file "$BATS_TEST_TMPDIR/body.md"
  [ "$status" -eq 2 ]
  [[ "$output" == *"--body-file needs --pr"* ]]
  : > "$BATS_TEST_TMPDIR/empty.md"
  park --reason audit --pr 34 --detail d --body-file "$BATS_TEST_TMPDIR/empty.md"
  [ "$status" -eq 2 ]
  [[ "$output" == *"missing or empty"* ]]
  printf 'see .gaia/local/runs/feat/12-park-me/findings.json\n' > "$BATS_TEST_TMPDIR/body.md"
  park --reason audit --pr 34 --detail d --body-file "$BATS_TEST_TMPDIR/body.md"
  [ "$status" -eq 2 ]
  [[ "$output" == *"--body-file names a machine-local reference"* ]]
  no_side_effects
}

@test "a PR that already carries the park comment gets it edited in place, not a second one" {
  GH_EXISTING_COMMENT=4242 park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -qx 'api --method PATCH repos/{owner}/{repo}/issues/comments/4242 -F body=@.*' "$GH_LOG"
  grep -q '^pr comment' "$GH_LOG" && return 1
  [ "$(head -n 1 "$GH_BODY")" = '<!-- gaia:autonomy-park -->' ]
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -qx 'pr comment 34 --body-file .*' "$GH_LOG"
}

@test "a gh notice on stderr does not turn the in-place edit into a second comment" {
  printf '%s\n' '#!/usr/bin/env bash' \
    'printf "%s\n" "$*" >> "$GH_LOG"' \
    'if [ "$1" = api ] && [ "$2" = user ]; then echo park-bot; exit 0; fi' \
    'if [ "$1" = api ] && [[ "$2" == */comments ]]; then echo 4242; echo "A new release of gh is available" >&2; exit 0; fi' > "$BIN/gh"
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -qx 'api --method PATCH repos/{owner}/{repo}/issues/comments/4242 -F body=@.*' "$GH_LOG"
  grep -q '^pr comment' "$GH_LOG" && return 1
  true
}

@test "a second question park posts its own comment and leaves the first one standing" {
  GH_EXISTING_COMMENT=4242 park --reason question --pr 9 --detail "Which name should the flag take?"
  [ "$status" -eq 0 ]
  grep -qx 'pr comment 9 --body-file .*' "$GH_LOG"
  grep -q -- '--method PATCH' "$GH_LOG" && return 1
  true
}

# bats test_tags=protected
@test "the park comment is edited in place only when this account wrote it, never another author's under the marker" {
  # This gh runs the script's own --jq filter over $GH_COMMENTS, so the author
  # check is the script's, not the stub's. An empty GH_LOGIN is a token that
  # cannot name its account.
  export GH_COMMENTS="$BATS_TEST_TMPDIR/comments.json"
  export GH_LOGIN=park-bot
  printf '%s\n' '#!/usr/bin/env bash' \
    'printf "%s\n" "$*" >> "$GH_LOG"' \
    'if [ "$1" = api ] && [ "$2" = user ]; then [ -n "$GH_LOGIN" ] || exit 1; echo "$GH_LOGIN"; exit 0; fi' \
    'if [ "$1" = api ] && [[ "$2" == */comments ]]; then while [ "$#" -gt 1 ] && [ "$1" != --jq ]; do shift; done; exec jq -r "$2" "$GH_COMMENTS"; fi' \
    'while [ "$#" -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "$GH_BODY"; [[ "$1" == body=@* ]] && cp "${1#body=@}" "$GH_BODY"; shift; done' > "$BIN/gh"

  # Only forged comments: a new comment is posted and nothing is edited. One
  # forger's login contains this account's.
  jq -n '[{id: 1111, user: {login: "mallory"}, body: "<!-- gaia:autonomy-park -->\nforged"},
          {id: 6666, user: {login: "park-bot-2"}, body: "<!-- gaia:autonomy-park -->\nforged"}]' > "$GH_COMMENTS"
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -q -- '--method PATCH' "$GH_LOG" && return 1
  grep -qx 'pr comment 34 --body-file .*' "$GH_LOG"

  # This account's comment sits between forged ones, the newest forged: only its
  # own is edited, and no second comment is posted.
  rm -f "$GH_LOG" "$GH_BODY"
  jq '.[:1] + [{id: 4242, user: {login: "park-bot"}, body: "<!-- gaia:autonomy-park -->\nearlier"}] + .[1:]' \
    "$GH_COMMENTS" > "$GH_COMMENTS.new"
  mv "$GH_COMMENTS.new" "$GH_COMMENTS"
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  [ "$(grep -c -- '--method PATCH' "$GH_LOG")" -eq 1 ]
  grep -qx 'api --method PATCH repos/{owner}/{repo}/issues/comments/4242 -F body=@.*' "$GH_LOG"
  grep -q '^pr comment' "$GH_LOG" && return 1
  [ "$(head -n 1 "$GH_BODY")" = '<!-- gaia:autonomy-park -->' ]

  # An account that cannot be named owns no comment it can prove: none is edited.
  rm -f "$GH_LOG"
  GH_LOGIN="" park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -q -- '--method PATCH' "$GH_LOG" && return 1
  grep -qx 'pr comment 34 --body-file .*' "$GH_LOG"
}

@test "an unanswered question comment posted under the shared marker is never edited over" {
  export GH_COMMENTS="$BATS_TEST_TMPDIR/comments.json"
  printf '%s\n' '#!/usr/bin/env bash' \
    'printf "%s\n" "$*" >> "$GH_LOG"' \
    'if [ "$1" = api ] && [ "$2" = user ]; then echo park-bot; exit 0; fi' \
    'if [ "$1" = api ] && [[ "$2" == */comments ]]; then while [ "$#" -gt 1 ] && [ "$1" != --jq ]; do shift; done; exec jq -r "$2" "$GH_COMMENTS"; fi' > "$BIN/gh"
  # The older park comment is edited; the newer question one is passed over.
  jq -n '[{id: 4242, user: {login: "park-bot"}, body: "<!-- gaia:autonomy-park -->\n**Parked: a merge waiting for you.** A run stopped."},
          {id: 5555, user: {login: "park-bot"}, body: "<!-- gaia:autonomy-park -->\n**Parked: a question only a human can answer.** A run stopped."}]' > "$GH_COMMENTS"
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  grep -qx 'api --method PATCH repos/{owner}/{repo}/issues/comments/4242 -F body=@.*' "$GH_LOG"
  grep -qF 'comments/5555' "$GH_LOG" && return 1
  true
}

@test "every reason code in the data file parks" {
  local code count=0
  for code in $(jq -r '.reasons | keys[]' "$REASONS"); do
    rm -f "$GH_LOG"
    park --reason "$code" --pr 7 --detail "detail for $code"
    [ "$status" -eq 0 ] || return 1
    jq -e --arg code "$code" '.reason == $code' "$MARKER" || return 1
    count=$((count + 1))
  done
  [ "$count" -eq "$(jq '.reasons | length' "$REASONS")" ]
  [ "$count" -gt 0 ]
}

# bats test_tags=protected
@test "an unknown reason code is refused before any side effect and names the known codes" {
  park --reason later --pr 34
  [ "$status" -eq 2 ]
  [[ "$output" == *"unknown reason code 'later'"* ]]
  [[ "$output" == *"merge-ready"* ]]
  no_side_effects
}

@test "a malformed reason entry fails closed" {
  jq '.reasons["merge-ready"].requires_pr = "yes"' "$REASONS" > "$REASONS.new"
  mv "$REASONS.new" "$REASONS"
  park --reason merge-ready --pr 34
  [ "$status" -eq 2 ]
  no_side_effects
}

@test "a reason that needs a PR or a detail is refused without one" {
  park --reason merge-ready
  [ "$status" -eq 2 ]
  [[ "$output" == *"needs --pr"* ]]
  park --reason question
  [ "$status" -eq 2 ]
  [[ "$output" == *"needs --detail"* ]]
  park --reason merge-ready --pr 3x
  [ "$status" -eq 2 ]
  no_side_effects
}

# bats test_tags=protected
@test "a machine-local reference in the comment is refused before any side effect" {
  park --reason question --pr 9 --detail "see .gaia/local/runs/feat/12-park-me/findings.json"
  [ "$status" -eq 2 ]
  [[ "$output" == *"machine-local reference"* ]]
  no_side_effects
}

# bats test_tags=protected
@test "the park comment carries no absolute path under the main checkout or the home folder from --detail, in either spelling" {
  # HOME is a symlink outside the main checkout, so it has two spellings. The main
  # checkout has two only where the temporary directory is under a symlink, as on macOS.
  mkdir -p "$BATS_TEST_TMPDIR/real-home"
  ln -s "$BATS_TEST_TMPDIR/real-home" "$BATS_TEST_TMPDIR/home-link"
  local work_physical home_physical detail prefix name
  work_physical=$(cd -P "$WORK" && pwd -P)
  home_physical=$(cd -P "$BATS_TEST_TMPDIR/home-link" && pwd -P)
  detail="$(printf '%s\n' \
    "typecheck failed in $WORK/app/main-logical.ts and $work_physical/app/main-physical.ts" \
    "log: \`$BATS_TEST_TMPDIR/home-link/logs/home-logical.log\`" \
    "config=$home_physical/.config/home-physical.json, again $WORK/app/main-repeat.ts")"
  HOME="$BATS_TEST_TMPDIR/home-link" park --reason audit --pr 34 --detail "$detail"
  [ "$status" -eq 0 ] || return 1
  for name in main-logical.ts main-physical.ts home-logical.log home-physical.json main-repeat.ts; do
    grep -qF -- "$name" "$GH_BODY" || return 1
  done
  for prefix in "$WORK/" "$work_physical/" "$BATS_TEST_TMPDIR/home-link/" "$home_physical/"; do
    grep -qF -- "$prefix" "$GH_BODY" && return 1
  done
  true
}

# bats test_tags=protected
@test "the park comment cuts a local path next to Markdown emphasis, a mention, a quote or a scheme" {
  mkdir -p "$BATS_TEST_TMPDIR/real-home"
  ln -s "$BATS_TEST_TMPDIR/real-home" "$BATS_TEST_TMPDIR/home-link"
  ln -s "$BATS_TEST_TMPDIR/real-home" "$BATS_TEST_TMPDIR/other-link"
  local folder shown form before after expected
  # The home folder as HOME spells it, a spelling of it only the comparison by
  # identity finds, and the main checkout. FOLDER stands for each in the forms.
  for folder in "$BATS_TEST_TMPDIR/home-link" "$BATS_TEST_TMPDIR/other-link" "$WORK"; do
    shown='~'
    [ "$folder" != "$WORK" ] || shown=.
    for form in '**FOLDER/x.sh**' '*FOLDER/x.sh*' '_FOLDER/x.sh_' '***FOLDER***' '**FOLDER**' '_FOLDER_' '__FOLDER__.' \
      '@FOLDER/x.sh' '#FOLDER/x.sh' '**-IFOLDER/x**' '_-LFOLDER/x_' '**bold**FOLDER/x.sh' 'log#FOLDER/x.sh' '“FOLDER/x.sh”' '“FOLDER”' "‘FOLDER’" 'vscode://fileFOLDER/x.sh:3' '[x](FOLDER/x.sh)' '…FOLDER…'; do
      echo "case: $form in $folder"
      rm -f "$GH_BODY"
      before=${form%FOLDER*}
      after=${form##*FOLDER}
      expected="$before$shown$after"
      # A path under the main checkout loses the folder and its slash.
      case "$shown$after" in ./*) expected="$before${after#/}" ;; esac
      HOME="$BATS_TEST_TMPDIR/home-link" park --reason question --pr 34 --detail "see $before$folder$after end"
      [ "$status" -eq 0 ] || return 1
      grep -qxF -- "see $expected end" "$GH_BODY" || { cat "$GH_BODY"; return 1; }
    done
  done
}

@test "the walk up a path's folders ends for text that is no path" {
  local text shown
  # Called directly: a park only hands the walk text that starts with a slash.
  printf '. "%s"\n' "$REPO_ROOT/.gaia/scripts/autonomy-park-paths-lib.sh" >"$BATS_TEST_TMPDIR/walk.sh"
  printf '%s\n' 'main_physical=$1 home_folder=$2 posted_detail="see $3 end"' 'cut_by_identity "$3"' \
    'cut_folder "" "" .' 'printf "%s\n" "$posted_detail"' >>"$BATS_TEST_TMPDIR/walk.sh"
  for text in '~' 'no-slash' 'a/b' '' / // //file //file~ '***' "$WORK/x"; do
    echo "case: '$text'"
    shown=$text
    [ "$text" != "$WORK/x" ] || shown=x
    run limited bash "$BATS_TEST_TMPDIR/walk.sh" "$WORK" "$BATS_TEST_TMPDIR" "$text"
    [ "$status" -eq 0 ] || return 1
    [ "$output" = "see $shown end" ] || return 1
  done
}

@test "the park comment leaves a relative path or URL that only contains the home folder or main checkout as it is" {
  local detail
  detail="typecheck fails in src/usr/x.ts, https://example.test/usr/y, vendor$WORK/z.ts, ./usr/a, ~/usr/b, a_b/usr/c, /usr_old/d, /usr-old/e, /usr.old, /usr2, src/__tests__/usr/f.ts, src/**/usr/g.ts, src/page#/usr/h and /usr@host"
  HOME=/usr park --reason audit --pr 34 --detail "$detail"
  [ "$status" -eq 0 ] || return 1
  grep -qxF -- "$detail" "$GH_BODY"
}

@test "the park comment cuts the home folder and main checkout when the detail names them bare" {
  mkdir -p "$BATS_TEST_TMPDIR/real-home"
  ln -s "$BATS_TEST_TMPDIR/real-home" "$BATS_TEST_TMPDIR/home-link"
  ln -s "$BATS_TEST_TMPDIR/real-home" "$BATS_TEST_TMPDIR/other-link"
  local detail
  detail="git config is missing in $BATS_TEST_TMPDIR/home-link, or $BATS_TEST_TMPDIR/other-link. Root ($WORK) with -I$BATS_TEST_TMPDIR/home-link/include and file://$BATS_TEST_TMPDIR/home-link/a"
  HOME="$BATS_TEST_TMPDIR/home-link" park --reason audit --pr 34 --detail "$detail"
  [ "$status" -eq 0 ] || return 1
  grep -qxF -- 'git config is missing in ~, or ~. Root (.) with -I~/include and file://~/a' "$GH_BODY" || return 1

  # Each spelling of either folder, named with nothing under it: opening the
  # detail, before a slash, before a period and closing the detail.
  ln -s "$WORK" "$BATS_TEST_TMPDIR/checkout-link"
  local folder spelling work_physical home_physical
  work_physical=$(cd -P "$WORK" && pwd -P)
  home_physical=$(cd -P "$BATS_TEST_TMPDIR/home-link" && pwd -P)
  local folders=(
    "$WORK" "$work_physical" "$BATS_TEST_TMPDIR/checkout-link"
    "$BATS_TEST_TMPDIR/home-link" "$home_physical" "$BATS_TEST_TMPDIR/other-link"
  )
  for folder in "${folders[@]}"; do
    rm -f "$GH_BODY"
    detail="$(printf '%s\nbroke in %s/ and %s.\nlast seen in %s' "$folder" "$folder" "$folder" "$folder")"
    HOME="$BATS_TEST_TMPDIR/home-link" park --reason audit --pr 34 --detail "$detail"
    [ "$status" -eq 0 ] || return 1
    grep -qF -- "$folder" "$RUN_DIRECTORY/STATE.md" || return 1
    grep -qF -- 'broke in ' "$GH_BODY" || return 1
    grep -qF -- 'last seen in ' "$GH_BODY" || return 1
    for spelling in "${folders[@]}"; do
      grep -qF -- "$spelling" "$GH_BODY" && return 1
    done
  done
  true
}

# bats test_tags=protected
@test "a refused push exits 1, names the push, and writes no marker or comment" {
  printf '#!/bin/sh\necho "rejected by policy" >&2\nexit 1\n' > "$REMOTE/hooks/pre-receive"
  chmod +x "$REMOTE/hooks/pre-receive"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: rejected by policy" ]
  [ ! -e "$MARKER" ]
  [ ! -e "$GH_LOG" ]
}

@test "a push refused by a repository rule names the rule, not the heading above it or the URL that ends it" {
  cat > "$REMOTE/hooks/pre-receive" <<'HOOK'
#!/bin/sh
cat >&2 <<'MESSAGE'
error: GH013: Repository rule violations found for refs/heads/feat/12-park-me.

- GITHUB PUSH PROTECTION
  —————————————————————————————————————————
    Resolve the following violations before pushing again

    - Push cannot contain secrets


     (?) Learn how to resolve a blocked push
     https://docs.github.com/code-security/secret-scanning/working-with-secret-scanning-and-push-protection/working-with-push-protection-from-the-command-line#resolving-a-blocked-push


      —— OpenAI API Key ————————————————————————————————————
       locations:
         - commit: eb9da399b4214ec904ccf700237f4baf3cc238d8
           path: test.py:3

       (?) To push, remove secret from commit(s) or follow this URL to allow the secret.
       https://github.com/o/r/security/secret-scanning/unblock-secret/abc

MESSAGE
exit 1
HOOK
  chmod +x "$REMOTE/hooks/pre-receive"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: error: GH013: Repository rule violations found for refs/heads/feat/12-park-me. Push cannot contain secrets" ]
}

@test "a push refused by branch protection names the rule after the headline" {
  cat > "$REMOTE/hooks/pre-receive" <<'HOOK'
#!/bin/sh
cat >&2 <<'MESSAGE'
error: GH006: Protected branch update failed for refs/heads/feat/12-park-me.
error: Changes must be made through a pull request.
MESSAGE
exit 1
HOOK
  chmod +x "$REMOTE/hooks/pre-receive"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: error: GH006: Protected branch update failed for refs/heads/feat/12-park-me. Changes must be made through a pull request." ]
}

@test "a push refused for an oversized file names the file, not the trace id or help link above it" {
  cat > "$REMOTE/hooks/pre-receive" <<'HOOK'
#!/bin/sh
cat >&2 <<'MESSAGE'
error: Trace: 2ca2a1f0c1a24f0b8f0f6d0a3b7f5c11
error: See https://gh.io/lfs for more information.
error: File big.zip is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB
error: GH001: Large files detected. You may want to try Git Large File Storage - https://git-lfs.github.com.
MESSAGE
exit 1
HOOK
  chmod +x "$REMOTE/hooks/pre-receive"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: error: File big.zip is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB" ]
}

@test "a push refused by the pre-push hook names the failed check, not the summary or git's own lines after it" {
  mkdir -p "$WORK/.git/hooks"
  printf '#!/bin/sh\necho "FAIL  knip apps/web: fix the findings above"\necho "TOTAL 3s"\nexit 1\n' > "$WORK/.git/hooks/pre-push"
  chmod +x "$WORK/.git/hooks/pre-push"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: FAIL  knip apps/web: fix the findings above" ]
}

@test "a push refused as not a fast-forward names git's rejection, not the passing hook's output" {
  mkdir -p "$WORK/.git/hooks"
  printf '#!/bin/sh\necho "PASS  knip apps/web"\n' > "$WORK/.git/hooks/pre-push"
  chmod +x "$WORK/.git/hooks/pre-push"
  git -C "$WORK" push -q origin feat/12-park-me
  git -C "$WORK" commit -q --amend --allow-empty -m rewritten
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [[ "$output" == "autonomy-park: push refused: ! [rejected]"*"(non-fast-forward)" ]]
}

@test "a push whose ssh cannot connect names ssh's own line, not git's advice after it" {
  git -C "$WORK" remote set-url --push origin git@example.invalid:o/r.git
  printf '#!/bin/sh\necho "ssh: could not resolve the host" >&2\nexit 255\n' > "$BATS_TEST_TMPDIR/failing-ssh"
  chmod +x "$BATS_TEST_TMPDIR/failing-ssh"
  GIT_SSH_COMMAND="$BATS_TEST_TMPDIR/failing-ssh" park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: ssh: could not resolve the host" ]
}

@test "an HTTPS push that fails partway names the RPC error, not git's closing line" {
  mkdir -p "$WORK/.git/hooks"
  cat > "$WORK/.git/hooks/pre-push" <<'HOOK'
#!/bin/sh
cat >&2 <<'MESSAGE'
error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413
send-pack: unexpected disconnect while reading sideband packet
fatal: the remote end hung up unexpectedly
Everything up-to-date
MESSAGE
exit 1
HOOK
  chmod +x "$WORK/.git/hooks/pre-push"
  park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ "$output" = "autonomy-park: push refused: error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413" ]
}

# bats test_tags=protected
@test "a failed gh comment exits 1, names gh, and writes no marker" {
  GH_STUB_FAIL=1 park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [[ "$output" == "autonomy-park: gh pr comment on PR #34 failed: "*"gh auth login"* ]]
  [ ! -e "$MARKER" ]
}

@test "a failed in-place edit names the gh api call that failed, not gh pr comment" {
  GH_EXISTING_COMMENT=4242 GH_STUB_FAIL=1 park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [[ "$output" == "autonomy-park: gh api --method PATCH of comment 4242 on PR #34 failed: "*"gh auth login"* ]]
}

@test "a re-park that fails removes the earlier marker; a re-park that succeeds keeps one Parked section" {
  park --reason merge-ready --pr 34
  [ "$status" -eq 0 ]
  park --reason audit --pr 34
  [ "$status" -eq 0 ]
  [ "$(grep -c '^## Parked$' "$RUN_DIRECTORY/STATE.md")" -eq 1 ]
  grep -qx -- '- Reason: audit (an audit that did not clear this PR)' "$RUN_DIRECTORY/STATE.md"
  GH_STUB_FAIL=1 park --reason merge-ready --pr 34
  [ "$status" -eq 1 ]
  [ ! -e "$MARKER" ]
}

@test "on the default branch it saves the state and the marker in the default branch's run folder, with no push and no comment" {
  git -C "$WORK" checkout -q main
  git -C "$WORK" commit -q --allow-empty -m "unpushed on main"
  local main_folder="$WORK/.gaia/local/runs/main"
  park --reason question --detail "Which name should the flag take?"
  [ "$status" -eq 0 ]
  [ "$output" = "Parked question on main. Next: send a PushNotification if that tool is available, then end this iteration and schedule no work on this item." ]
  [ "$(remote_head main)" = "$(git -C "$WORK" rev-parse HEAD~1)" ]
  [ ! -e "$GH_LOG" ]
  jq -e --arg head "$(git -C "$WORK" rev-parse HEAD)" \
    '.reason == "question" and .branch == "main" and .pr == null and .head == $head' \
    "$main_folder/$(jq -r .marker_file "$REASONS")"
  grep -qx -- '## Parked' "$main_folder/STATE.md"
  grep -qx -- '- Detail: Which name should the flag take?' "$main_folder/STATE.md"
}

@test "--pr on the default branch or a detached HEAD, and a detached HEAD with no session id, are refused before any side effect" {
  git -C "$WORK" checkout -q main
  park --reason merge-ready --pr 34
  [ "$status" -eq 2 ]
  [[ "$output" == *"default branch 'main'"*"--pr is refused"* ]]
  [ ! -e "$WORK/.gaia/local/runs/main" ]
  git -C "$WORK" checkout -q --detach feat/12-park-me
  CLAUDE_CODE_SESSION_ID=park-session park --reason merge-ready --pr 34
  [ "$status" -eq 2 ]
  [[ "$output" == *"HEAD is detached"*"--pr is refused"* ]]
  CLAUDE_CODE_SESSION_ID="" park --reason question --detail x
  [ "$status" -eq 2 ]
  [[ "$output" == *"no CLAUDE_CODE_SESSION_ID"*"git switch -c <branch>, then park again"* ]]
  [ ! -e "$WORK/.gaia/local/runs" ]
  [ ! -e "$GH_LOG" ]
}

# bats test_tags=protected
@test "a detached HEAD park saves state, tree and marker in the session's run folder with no push or comment, and a refused second park, there or on the default branch, leaves the sweep's hold" {
  git -C "$WORK" checkout -q --detach feat/12-park-me
  local folder="$WORK/.gaia/local/runs/session-park-session" head
  head="$(git -C "$WORK" rev-parse HEAD)"
  CLAUDE_CODE_SESSION_ID=park-session park --reason question --detail "Which name should the flag take?"
  [ "$status" -eq 0 ]
  [ "$output" = "Parked question on a detached HEAD at ${head:0:12}. Next: send a PushNotification if that tool is available, then end this iteration and schedule no work on this item." ]
  [ -z "$(remote_head feat/12-park-me)" ]
  [ ! -e "$GH_LOG" ]
  jq -e --arg head "$head" '.reason == "question" and .branch == null and .pr == null and .head == $head' \
    "$folder/$(jq -r .marker_file "$REASONS")"
  grep -qx -- "- Head: $head" "$folder/STATE.md"
  grep -qx -- "- Tree: $(cd "$WORK" && pwd -P) (detached HEAD)" "$folder/STATE.md"
  grep -qx -- "- Resume: $(jq -r .reasons.question.detached_resume "$REASONS")" "$folder/STATE.md"
  # A hold the sweep set after the first park: a refused park must not lift it.
  local physical hold
  physical=$(cd -P "$WORK" && pwd -P)
  hold="$physical/.gaia/local/protected/autonomy-pending-park/${physical//\//+}"
  mkdir -p "${hold%/*}"
  printf '{}\n' >"$hold"
  CLAUDE_CODE_SESSION_ID=park-session park --reason question --detail second
  [ "$status" -eq 2 ]
  [[ "$output" == *"a park is already pending on a detached HEAD"* ]]
  [ -e "$hold" ]
  grep -qF -- 'second' "$folder/STATE.md" && return 1
  [ -e "$folder/$(jq -r .marker_file "$REASONS")" ]
  # The default branch is the other place a second park is refused.
  git -C "$WORK" checkout -q main
  park --reason question --detail first
  [ "$status" -eq 0 ]
  # The first park lifted the earlier hold; the sweep sets one again.
  printf '{}\n' >"$hold"
  park --reason question --detail second
  [ "$status" -eq 2 ]
  [[ "$output" == *"a park is already pending on the default branch"* ]] || return 1
  [ -e "$hold" ]
}

@test "--root parks the named tree when the working directory is a different repository" {
  local other="$BATS_TEST_TMPDIR/other"
  git init -q -b main "$other"
  run bash -c 'cd "$1" && bash "$2/.gaia/scripts/autonomy-park.sh" --reason merge-ready --pr 6 --root "$2"' park "$other" "$WORK"
  [ "$status" -eq 0 ]
  [ "$(remote_head feat/12-park-me)" = "$(git -C "$WORK" rev-parse HEAD)" ]
  jq -e '.branch == "feat/12-park-me"' "$MARKER"
}

@test "without --root the tree is the checkout holding the script, not the working directory" {
  local other="$BATS_TEST_TMPDIR/other"
  git init -q -b main "$other"
  run bash -c 'cd "$1" && bash "$2/.gaia/scripts/autonomy-park.sh" --reason merge-ready --pr 6' park "$other" "$WORK"
  [ "$status" -eq 0 ]
  jq -e '.branch == "feat/12-park-me"' "$MARKER"
}

@test "--root that is not a directory is refused before any side effect" {
  park --reason merge-ready --pr 6 --root "$BATS_TEST_TMPDIR/missing"
  [ "$status" -eq 2 ]
  no_side_effects
}

@test "an unreadable STATE.md fails the park naming the file and leaves it unchanged" {
  [ "$(id -u)" -ne 0 ] || skip "root reads any file"
  mkdir -p "$RUN_DIRECTORY"
  printf '# State\n\nprior work\n' > "$RUN_DIRECTORY/STATE.md"
  chmod 000 "$RUN_DIRECTORY/STATE.md"
  park --reason merge-ready --pr 6
  chmod 600 "$RUN_DIRECTORY/STATE.md"
  [ "$status" -eq 1 ]
  [[ "$output" == *"cannot read "*"/STATE.md"* ]]
  [ "$(cat "$RUN_DIRECTORY/STATE.md")" = "$(printf '# State\n\nprior work')" ]
  [ -z "$(remote_head feat/12-park-me)" ]
}
