# shellcheck shell=bash
# Sourced by the workflow suites that read YAML.

# require_yaml_parser: fail in CI without PyYAML, skip elsewhere.
require_yaml_parser() {
  if command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' >/dev/null 2>&1; then
    return 0
  fi
  [ -z "${CI:-}" ] || { echo "python3 with PyYAML is missing in CI" >&2; return 1; }
  skip "needs python3 with PyYAML"
}
