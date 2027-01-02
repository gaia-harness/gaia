#!/usr/bin/env bats
# The setup reference index: the `*.md` files under
# `.claude/skills/gaia/references/setup/` and the expected list below name the
# same files, the directory has no subdirectory, and
# `.claude/skills/setup-gaia/SKILL.md` reaches each one: by a "Read ... now" line,
# or through the owed-features step, which reads the reference of any feature
# `.gaia/setup-features.json` marks standalone. Every references/setup path the
# command names exists.
#
# Assertion style: .claude/rules/bats-assertions.md.

# Each reference basename is named literally in this list: the change selector
# picks a suite only when it contains a changed file's basename. The
# reference-index check keeps the list and the directory in step.
EXPECTED_SETUP_REFERENCES="auto-merge.md per-machine.md sandbox.md github-repo.md isolation-question.md squash-only.md statusline-left.md setup-decisions.md standalone-features.md migrate-2-machine.md required-ci-checks.md land-decisions.md sandbox-recommendation.md merge-approval.md"

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../../.." && pwd)"
  PAGE="${REPO_ROOT}/.claude/skills/setup-gaia/SKILL.md"
  REFERENCES_DIRECTORY="${REPO_ROOT}/.claude/skills/gaia/references/setup"
  FEATURES="${REPO_ROOT}/.gaia/setup-features.json"
  [ -f "$PAGE" ] || {
    echo "the audited page is absent: ${PAGE}" >&2
    return 1
  }
  [ -d "$REFERENCES_DIRECTORY" ] || {
    echo "the setup references directory is absent: ${REFERENCES_DIRECTORY}" >&2
    return 1
  }
}

# ---------------------------------------------------------------------------
# The reference index: directory, Read lines and standalone features agree
# ---------------------------------------------------------------------------

SETUP_REFERENCES_PATH='.claude/skills/gaia/references/setup/'

# is_standalone_reference <features> <path>: a standalone feature names the
# reference, so the owed-features step reads it without a line in the entry.
is_standalone_reference() {
  jq -e --arg path "$2" 'any(.features[]; .standalone == true and .reference == $path)' "$1" >/dev/null
}

# check_reference_index <entry> <directory> <features>: the *.md files of the
# directory and the expected list name the same files; the entry carries a
# "Read ... now" line for each one no standalone feature names, and every
# references/setup path it names exists.
check_reference_index() {
  local entry="$1" directory="$2" features="$3" expected listed name named file nested
  expected="$(tr ' ' '\n' <<<"$EXPECTED_SETUP_REFERENCES" | sort)"
  [ -n "$expected" ] || {
    echo "the expected reference list is empty" >&2
    return 1
  }
  listed="$(find "$directory" -maxdepth 1 -type f -name '*.md' -exec basename {} \; | sort)"
  [ "$listed" = "$expected" ] || {
    echo "the references directory differs from the expected list:" >&2
    diff <(printf '%s\n' "$expected") <(printf '%s\n' "$listed") >&2 || true
    return 1
  }
  nested="$(find "$directory" -mindepth 1 -type d)"
  [ -z "$nested" ] || {
    echo "the references directory has a subdirectory: ${nested}" >&2
    return 1
  }
  for name in $EXPECTED_SETUP_REFERENCES; do
    grep -qF -- "Read \`${SETUP_REFERENCES_PATH}${name}\` now" "$entry" \
      || is_standalone_reference "$features" "${SETUP_REFERENCES_PATH}${name}" || {
      echo "the entry has no Read line for ${name}, and no standalone feature names it" >&2
      return 1
    }
  done
  named="$(grep -oE 'references/setup/[A-Za-z0-9._-]+\.md' "$entry" | sort -u)"
  [ -n "$named" ] || {
    echo "the entry names no references/setup path" >&2
    return 1
  }
  while IFS= read -r file; do
    [ -f "${directory}/${file#references/setup/}" ] || {
      echo "the entry names a missing reference: ${file}" >&2
      return 1
    }
  done <<<"$named"
}

@test "every setup reference is reached by a Read line or a standalone feature" {
  check_reference_index "$PAGE" "$REFERENCES_DIRECTORY" "$FEATURES"
}
