Review only the changes in {{CONTEXT_FILE}}: each changed hunk shown with its whole enclosing function or section. Earlier reviews read the rest of the branch, and any other change in the range came from the base branch. Read the surrounding code when a hunk needs it, and report only defects the changes introduce or expose.

<!-- re-check -->
Then re-check each earlier finding in {{PRIOR_FINDINGS_FILE}} against the current tree, and report again, with its severity and its "id" when it has one, every one that still stands. A report carrying an "id" keeps that finding's "file" unchanged; when the defect has moved, say where in the summary. The one exception: a report you flag "security" whose defect has moved to another file gives that file as its "file".
