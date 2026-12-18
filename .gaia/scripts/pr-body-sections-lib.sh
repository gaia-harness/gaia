# shellcheck shell=bash
#
# The PR-body headings the audit writes its conclusions under, one variable per
# heading, and gaia_pr_body_audit_headings, the set as a list. The writers take
# their heading from here, and the PR review's input bundle strips this set
# from the body so the reviewer never reads what the audit concluded: a heading
# a writer adds here reaches the strip with no edit to the bundle builder.
# Sourced; defines variables and functions, runs nothing else at source time.
# Never `cd`s. Bash 3.2 and BWK awk safe.

# shellcheck disable=SC2034 # each variable is read by the writer that owns it
PR_BODY_HEADING_AUDIT_ROUNDS='## Audit rounds'
# The residuals heading, current spelling first, then each older one a merged
# body still carries; the strip removes every spelling.
# sanctioned copy of .gaia/cli/src/residue/attribution.ts#RESIDUALS_HEADINGS
PR_BODY_HEADINGS_RESIDUALS=('## Residuals (found, not fixed)' '## Accepted residuals (recorded, not fixed)')
PR_BODY_HEADING_DECIDED_UNATTENDED='## Decided unattended'
PR_BODY_HEADING_OUT_OF_SCOPE='## Out-of-scope machinery findings (recorded, not filed)'
PR_BODY_HEADING_WAIVED='## Waived below triage threshold (not filed)'
PR_BODY_HEADING_CROSS_REMIT_FIXED='## Cross-remit findings fixed after their round'
PR_BODY_HEADING_REQUIREMENT_DECIDED='## Decided by a stated requirement'
PR_BODY_HEADING_REVERSAL_DECIDED="## Decided by an earlier round's fix"
PR_BODY_HEADING_NOT_FILED='## Not filed (no issue backend)'
PR_BODY_HEADING_CARRY_FORWARD='## Re-run carry-forward ledger'
PR_BODY_HEADING_RED_ADVISORY='## Red advisory checks at merge'
PR_BODY_HEADING_PR_REVIEW='## PR review'

# gaia_pr_body_audit_headings: every audit-written heading, one per line.
gaia_pr_body_audit_headings() {
  printf '%s\n' \
    "$PR_BODY_HEADING_AUDIT_ROUNDS" \
    "${PR_BODY_HEADINGS_RESIDUALS[@]}" \
    "$PR_BODY_HEADING_DECIDED_UNATTENDED" \
    "$PR_BODY_HEADING_OUT_OF_SCOPE" \
    "$PR_BODY_HEADING_WAIVED" \
    "$PR_BODY_HEADING_CROSS_REMIT_FIXED" \
    "$PR_BODY_HEADING_REQUIREMENT_DECIDED" \
    "$PR_BODY_HEADING_REVERSAL_DECIDED" \
    "$PR_BODY_HEADING_NOT_FILED" \
    "$PR_BODY_HEADING_CARRY_FORWARD" \
    "$PR_BODY_HEADING_RED_ADVISORY" \
    "$PR_BODY_HEADING_PR_REVIEW"
}

# gaia_pr_body_marker_scan <file> <start-marker> <end-marker>: six numbers on
# one line: start markers, end markers, first start line, first end line,
# marker lines inside a fenced code block, marker lines not alone on their line.
gaia_pr_body_marker_scan() {
  LC_ALL=C awk -v start_marker="$2" -v end_marker="$3" '
    {
      line = $0
      trimmed_line = line
      sub(/[ \t\r]+$/, "", trimmed_line)
      has_start = index(line, start_marker) > 0
      has_end = index(line, end_marker) > 0
      if (has_start || has_end) {
        if (in_fence) fenced++
        if (has_start) { start_count++; if (!start_line) start_line = NR; if (trimmed_line != start_marker) not_alone++ }
        if (has_end) { end_count++; if (!end_line) end_line = NR; if (trimmed_line != end_marker) not_alone++ }
        next
      }
      stripped_line = line
      sub(/^ ? ? ?/, "", stripped_line)
      first_character = substr(stripped_line, 1, 1)
      if ((first_character == "`" || first_character == "~") && substr(stripped_line, 1, 3) == first_character first_character first_character) {
        if (!in_fence) { in_fence = 1; fence_character = first_character }
        else if (first_character == fence_character) { in_fence = 0 }
      }
    }
    END { printf "%d %d %d %d %d %d\n", start_count, end_count, start_line, end_line, fenced, not_alone }
  ' "$1"
}

# gaia_pr_body_foreign_sections <file> <start-line> <end-line> <own-heading>:
# from the lines strictly between a writer's two marker lines, print every
# block headed by another audit heading, from its heading to the next `## `
# line, trailing blank lines dropped and one blank line after the whole set.
# A writer that rewrites its span prints these above its start marker, so a
# section another step placed inside the span survives the rewrite. Comment
# lines (`<!--`) are held until the next non-comment line (a blank line
# counts), and print with it when it belongs to a foreign block, or at the
# span's end while a foreign block is open, so a start marker travels with its
# heading.
# When a foreign block ends at a non-foreign heading, the held lines through
# the last `:end -->` print with that block and the rest are dropped, so the
# section keeps its end marker too.
gaia_pr_body_foreign_sections() {
  GAIA_PR_BODY_HEADINGS="$(gaia_pr_body_audit_headings)" GAIA_PR_BODY_OWN_HEADING="$4" \
    LC_ALL=C awk -v first="$2" -v last="$3" '
    BEGIN {
      heading_count = split(ENVIRON["GAIA_PR_BODY_HEADINGS"], headings, "\n")
      for (heading_index = 1; heading_index <= heading_count; heading_index++)
        if (headings[heading_index] != ENVIRON["GAIA_PR_BODY_OWN_HEADING"]) foreign[headings[heading_index]] = 1
    }
    function flush_held(   held_index) {
      if (!held_count) return
      for (; pending_blank_lines > 0; pending_blank_lines--) print ""
      for (held_index = 1; held_index <= held_count; held_index++) print held[held_index]
      held_count = 0
      printed = 1
    }
    function flush_closing(   closing_index, last_end) {
      last_end = 0
      for (closing_index = 1; closing_index <= held_count; closing_index++)
        if (held[closing_index] ~ /:end[ \t]*-->/) last_end = closing_index
      if (last_end) {
        for (; pending_blank_lines > 0; pending_blank_lines--) print ""
        for (closing_index = 1; closing_index <= last_end; closing_index++) print held[closing_index]
        printed = 1
      }
      held_count = 0
    }
    NR <= first || NR >= last { next }
    {
      trimmed_line = $0
      sub(/[ \t\r]+$/, "", trimmed_line)
      if (substr(trimmed_line, 1, 4) == "<!--") { held[++held_count] = $0; next }
      if (substr(trimmed_line, 1, 3) == "## ") {
        was_keeping = keeping
        keeping = (trimmed_line in foreign)
        if (was_keeping && !keeping) flush_closing()
      }
      if (keeping) flush_held(); else held_count = 0
      if (!keeping) next
      if (trimmed_line == "") { pending_blank_lines++; next }
      for (; pending_blank_lines > 0; pending_blank_lines--) print ""
      print
      printed = 1
    }
    END { if (keeping) flush_held(); if (printed) print "" }
  ' "$1"
}
