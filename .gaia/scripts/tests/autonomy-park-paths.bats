#!/usr/bin/env bats
#
# autonomy-park-paths-lib.sh called directly, without a park. What a posted
# comment shows of ordinary paths is in autonomy-park.bats.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

# shorten <detail> <main checkout> <home folder>: what a park comment would post.
shorten() {
  # shellcheck disable=SC2016 # expanded by the inner shell
  HOME="$3" bash -c '. "$1"; park_shorten_paths "$2" "$3"; printf "%s\n" "$posted_detail"' _ \
    "$REPO_ROOT/.gaia/scripts/autonomy-park-paths-lib.sh" "$1" "$2"
}

# bats test_tags=protected
@test "the park comment shortens the home folder and main checkout where a path joins their folders with a dash or a plus" {
  local project="$BATS_TEST_TMPDIR/home/my.app_1" home="$BATS_TEST_TMPDIR/home" home_physical project_physical
  local folder shown dashed joined
  mkdir -p "$project"
  home_physical=$(cd -P "$home" && pwd -P)
  project_physical=$home_physical/my.app_1
  for folder in "$project" "$project_physical" "$home" "$home_physical"; do
    shown='~'
    case "$folder" in */my.app_1) shown=. ;; esac
    dashed=$(printf '%s' "$folder" | LC_ALL=C tr -c 'a-zA-Z0-9' '-')
    joined=${folder//\//+}
    echo "case: $folder"
    run shorten "logs/$dashed/a.txt, logs/$dashed-x/b.txt, x-501-$dashed/c.txt, $dashed. hold/$joined hold/$joined+wt, **$joined**" "$project" "$home"
    [ "$status" -eq 0 ] || return 1
    [ "$output" = "logs/$shown/a.txt, logs/$shown-x/b.txt, x-501-$shown/c.txt, $shown. hold/$shown hold/$shown+wt, **$shown**" ] || return 1
  done
}

@test "the park comment leaves a name that only resembles a folder joined with a dash or a plus as it is" {
  local text='my-home-app, -home-apple, my+home+app, +home+app.old, /srv/x-home-app'
  run shorten "$text" /home/app /home/app
  [ "$output" = "$text" ]
  # A folder right under the root reads like an option or the end of a name.
  text='--app, -app, my-app, a+app, c++app'
  run shorten "$text" /app /app
  [ "$output" = "$text" ]
  run shorten 'projects/-root-src/x, hold/+root+src' /app /root
  [ "$output" = 'projects/~-src/x, hold/~+src' ]
  run shorten 'a - b + c -- d' / /
  [ "$output" = 'a - b + c -- d' ]
}
