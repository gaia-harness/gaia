Review only the changes in {{CONTEXT_FILE}}: each changed hunk shown with its whole enclosing function or section. Earlier runs reviewed the rest of the branch, and any other change in the range came from the base branch. Read the surrounding code when a hunk needs it, and report only defects the changes introduce or expose.

Then re-check each earlier finding in {{PRIOR_FINDINGS_FILE}} against the current tree, and report again, with its severity, every one that still stands. One marked `"security": true` keeps that field when you report it again.
