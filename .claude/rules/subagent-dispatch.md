# Subagent Dispatch

Never take a result you will act on from an agent's reply: a missing report reads as "it found nothing".

1. Name an output file in the session's scratchpad directory, never under `.gaia/local` or `.notebook`: in a worktree, isolation refuses the agent's Write there. With no scratchpad, make a folder with `mktemp -d "${TMPDIR:-/tmp}/gaia-dispatch.XXXXXX"` and delete it when you are done. When a procedure wants the result in a run folder, the agent copies it there with one plain `cp`.
2. `rm -f` the path before the dispatch. In the prompt, say that the file is JSON and holds one array, at the top level or under one key, and that the reply is only a short summary.
3. Wait for the file, never for the `Agent` call to return: it returns before the agent has done anything. Then check it, with a count whenever you know one, because a cut-off file passes without it:

```bash
bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file --path <path> \
  [--report-key <key>] [--expect-count <n> | --min-count <n>]
```

Exit 0: the file is usable. Exit 1: treat it as if the agent never ran, never as "found nothing". Clear the path and dispatch once more; after a second no-op, do the work inline yourself.
