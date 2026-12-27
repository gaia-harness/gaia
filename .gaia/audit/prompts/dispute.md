The audit's fixer declined to repair this finding. Decide the dispute from the requirements in {{BRIEF_FILE}} alone; read the code only to locate what the finding names.

Finding: {{LOCATION}}
Summary: {{SUMMARY}}
Failure scenario: {{SCENARIO}}
The fixer's reason: {{REASON}}

Report exactly one verdict line, then stop, except as the last paragraph says:

- `BRIEF-REQUIRES: <quote the requirement that requires the fix>`
- `BRIEF-CONTRADICTS: <quote the requirement that supports the fixer>`
- `BRIEF-SILENT: <say what the requirements would need to state to decide it>`

After a `BRIEF-REQUIRES` line, when the repair that requirement asks for has to change files besides the finding's own, add one more line, `FIX-FILES: ["<path>", "<path>"]`: paths from the top of the repository, at most 8, a file to create written `new: <path>`. It replaces the reviewer's list, and the fixer may be refused an edit to a file you leave out.
