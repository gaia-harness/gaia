#!/usr/bin/env bash
# A stand-in for the main checkout's `gaia` bundle, for the suites of the two
# merge hooks that run `gaia audit exempt`. Source it from `setup()`.

# plant_exempt_bundle <directory> <answer>: a stub bundle in <directory> that
# logs its arguments and then gives <answer>.
plant_exempt_bundle() {
  local answer
  case "$2" in
    exempt) answer='printf "exempt %s\n" "$8"' ;;
    not-exempt) answer='printf "not exempt: apps/web/app/x.ts changes more than comments\n"; exit 1' ;;
    exempt-with-exit-1) answer='printf "exempt %s\n" "$8"; exit 1' ;;
    unknown-command) answer='echo "unknown subcommand: exempt" >&2; exit 2' ;;
    another-head) answer='printf "exempt 0123456789abcdef0123456789abcdef01234567\n"' ;;
    silent) answer=':' ;;
    *) echo "plant_exempt_bundle: no answer named $2" >&2; return 1 ;;
  esac
  mkdir -p "$1/.gaia/cli"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s"\n%s\n' "$1/.gaia/cli/calls.log" "$answer" > "$1/.gaia/cli/gaia"
  chmod +x "$1/.gaia/cli/gaia"
}
