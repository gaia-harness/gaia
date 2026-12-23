# Sandbox recommendation question

`AskUserQuestion` (header `Sandbox`), in the user's language, options in this order:

> Recommend Claude Code's OS-level Bash sandbox to your team? Each machine still decides at /setup-gaia; this only records the recommendation.
>
> - **No, don't recommend (Recommended).** No team-level nudge; every machine still decides independently at `/setup-gaia`.
> - **Yes, recommend the sandbox.** `/setup-gaia` shows this as the suggested answer on each machine.

Read the answer by its position, since the labels are translated:

- The first option, `No, don't recommend (Recommended)`, is `false`.
- The second option, `Yes, recommend the sandbox`, is `true`.

"Other" or a dismissal writes and records nothing. On an answer, run `.gaia/cli/gaia setup write-sandbox-recommendation <true|false>`, then `.gaia/cli/gaia setup record sandbox-recommendation applied` for `true` or `.gaia/cli/gaia setup record sandbox-recommendation declined` for `false`.
