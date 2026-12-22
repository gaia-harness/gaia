#!/usr/bin/env bats
#
# Doc-conformance suite for the testing doctrine's rules (guards, case splits,
# page headings). This suite pins that text.
#
# Presence matches on whitespace-normalized text.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  DOCTRINE_REL=".claude/doctrine/testing.md"
  REACT_REL=".claude/doctrine/testing-react.md"
}

# ---------- helpers ----------

# flat <file>: the file's text with newlines and runs of spaces collapsed.
flat() { tr '\n' ' ' <"$1" | tr -s ' '; }

# has <text> <needle>: the fixed needle occurs in the text.
has() {
  case "$1" in
    *"$2"*) return 0 ;;
    *) return 1 ;;
  esac
}

need() {
  has "$1" "$2" || { printf 'missing: %s\n' "$2" >&2; return 1; }
}

green() {
  run "$1" "$REPO_ROOT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

# ---------- checks (each takes a root and returns non-zero with a reason) ----------

check_absence_and_cases() {
  local text
  text="$(flat "$1/$DOCTRINE_REL")"
  need "$text" 'every change that adds a way for it to reach the forbidden surface tests its absence on that surface while the value is present upstream' || return 1
  need "$text" 'Assert every case a multi-case requirement lists.' || return 1
  need "$text" "A browser test never stands in for a guard's lower-layer test" || return 1
}

# ---------- tests ----------

@test "an absence requirement binds every change that reaches the surface, every case of a multi-case row is asserted, and a browser test never stands in for a guard" {
  green check_absence_and_cases
}

# check_forged_value <root>: the testing doctrine requires a test that sends a
# forged or edited value for a value the app issued.
check_forged_value() {
  local text
  text="$(flat "$1/$DOCTRINE_REL")"
  need "$text" 'For a signed or encrypted value the app issues (a cookie, a session, a token), send a forged or edited one and assert the refusal' || return 1
}

@test "the doctrine requires a forged-value test for a value the app issued" {
  green check_forged_value
}

# check_lens_doctrine_rows <root>: the doctrine keeps the rules tests follow: a
# middleware guard is proven through the real chain and never by
# hand-calling the function (the app's own response to an upstream refusal
# stays tested), a rule at another layer holds one wiring case per outcome with
# a case another requirement states joining the rule's one case table, a
# builder-directing scope boundary or audit directive names no behavior, a
# case table names each case by its values, a stated value-to-display mapping
# has one case per value, a rule stated as sets has one case per member and
# each case varies one dimension alone, and a test of a double is judged by
# what it can catch beyond the app test.
check_lens_doctrine_rows() {
  local doctrine
  doctrine="$(flat "$1/$DOCTRINE_REL")"
  need "$doctrine" "The app's own response to an upstream refusal (no session created, the error shown) is still an access row; only the upstream's verdict itself is unprovable." || return 1
  need "$doctrine" "A case table names each case it holds by its values" || return 1
  need "$doctrine" "- Test a stated mapping from a value the app reads (an API field, a stored or query value) to what the user sees (a stored \`status: 2\` shown as \`Shipped\`) with one case per value, at the layer the layer rule picks for the code that maps it: the route test of a loader or action that maps it, the unit test of a helper that meets the unit-test conditions, or, when a component maps it, itself or through a small helper it calls, one story per value given the raw value. A story given the mapped props never runs the mapping." || return 1
  need "$doctrine" "has one case per action and each role or relationship, inside its set or out, and one per action and each status, inside its from-statuses or out" || return 1
  need "$doctrine" "Each role or relationship case takes a status inside the action's from-statuses, and each status case a role or relationship inside its set, so each case refuses or allows on its own dimension alone." || return 1
  need "$doctrine" 'once another app test, existing or planned, exercises that path. Judge by what the test can catch, not the code it calls' || return 1
  need "$doctrine" 'A test of that rule at another layer holds one case per outcome to prove the wiring' || return 1
  need "$doctrine" 'a case another requirement states goes into the table as a case citing that requirement, never into a second wiring case of the same outcome' || return 1
  need "$doctrine" 'A scope boundary or audit directive that directs the builder rather than stating what the app does' || return 1
  need "$doctrine" 'never a test, at any layer, that hand-calls the middleware function; a new case for that guard extends the row that runs the real chain' || return 1
}

@test "the doctrine keeps the guard, case-split and barred-row rules tests follow" {
  green check_lens_doctrine_rows
}

# check_page_heading_rows <root>: a heading whose text is loader data gets a
# route test that the loader returns it, and every page story, an error page's
# included, carries both halves of the landmark check.
check_page_heading_rows() {
  local doctrine
  doctrine="$(flat "$1/$REACT_REL")"
  need "$doctrine" "A heading whose text is data the loader returns is a route test asserting the loader returns that text, beside the page story that renders it; a story given that text as a prop never shows the loader supplies it." || return 1
  need "$doctrine" "Every page story, an error page an error boundary renders included, carries the landmark check, one \`.test()\` asserting one level-1 heading and one \`main\` landmark; a row asserting a stated heading is that check only when it asserts the \`main\` landmark too." || return 1
}

@test "a loader-data heading has a route row and every page story, an error page's included, has the whole landmark check" {
  green check_page_heading_rows
}
