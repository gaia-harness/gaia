# No Pattern Kills

Other sessions, worktrees and lanes share this machine, and a kill chosen by name or command line stops their processes too.

- Kill only a process you started: a PID you launched (`$!` after a background start) or your own background task, through `TaskStop`.
- Never `pkill`, `pkill -f`, `killall`, or `kill $(pgrep ...)`, and never a PID read from a process listing or `lsof` for a process you did not launch.
- When the user explicitly asks you to stop a process you did not launch (a held dev port they chose to stop), read its PID with `lsof`, then `kill <pid>`.
- Bound a run that may hang before it starts (the Bash tool's `timeout`, a time limit you set) rather than killing it afterwards.

`.claude/hooks/block-pattern-kill.sh` denies the pattern forms; whether the PID in a plain `kill <pid>` is yours is this rule's to settle.
