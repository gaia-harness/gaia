#!/usr/bin/env bash
# Shared bats primitives for proving a script makes its temp folders under
# TMPDIR. On macOS a bare `mktemp -d` or `mktemp -d -t <prefix>` ignores
# TMPDIR, so a folder lands under TMPDIR only when the call passes a template
# there; the audit driver relies on that to keep a killed script's folder
# inside its run root. The check reads the arguments, not where the folder
# landed, because Linux honors TMPDIR either way.
#
# Sourced inside the test that uses it, through whatever path its suite
# reaches the repository by, for example:
#   . "$REPO_ROOT/.gaia/tests/helpers/mktemp-log.sh"
#
# API:
#   install_mktemp_log BIN LOG       - put a `mktemp` in BIN that appends its
#                                      arguments to LOG, one call per line,
#                                      then runs the real one; BIN must lead
#                                      PATH
#   assert_mktemp_under_tmpdir LOG   - return 1 unless LOG holds a `-d` call
#                                      and every `-d` call passes a template
#                                      under $TMPDIR

install_mktemp_log() {
  local bin="$1" log="$2" real
  real="$(command -v mktemp)"
  mkdir -p "$bin"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >>"%s"\nexec "%s" "$@"\n' "$log" "$real" >"$bin/mktemp"
  chmod +x "$bin/mktemp"
}

assert_mktemp_under_tmpdir() {
  local log="$1" line found=0
  [ -f "$log" ] || {
    printf 'no mktemp call was logged\n' >&2
    return 1
  }
  while IFS= read -r line; do
    case " $line " in
      *' -d '*) ;;
      *) continue ;;
    esac
    found=1
    case "$line" in
      *" $TMPDIR/"*) ;;
      *)
        printf 'mktemp -d without a template under TMPDIR: %s\n' "$line" >&2
        return 1
        ;;
    esac
  done <"$log"
  [ "$found" -eq 1 ] || {
    printf 'no mktemp -d call was logged\n' >&2
    return 1
  }
}
