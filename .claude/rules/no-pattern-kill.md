# No Pattern Kills

Other sessions share this machine. Kill only a process you started: a PID from `$!`, or your own background task through `TaskStop`. Never use `pkill`, `killall` or `kill $(...)`, and never kill a PID you found in `ps` or `lsof`.

Only when the user explicitly asks you to stop a process you did not start, find its PID with `lsof` and run `kill <pid>`.

Give a run that may hang a time limit before it starts.
