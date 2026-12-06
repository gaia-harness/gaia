---
globs:
  - ".github/workflows/*.yml"
  - ".github/workflows/*.yaml"
  - ".github/actions/**/*.yml"
  - ".github/actions/**/*.yaml"
audience: all
---
For GitHub workflow and composite action files, also check for these defects:

1. An attacker-controlled `${{ github.event.* }}` value or action input interpolated into a `run:` body instead of passed through `env:` and quoted (script injection with the job's token).
2. A `pull_request_target` or other elevated trigger that checks out and runs pull request head code.
3. A secret echoed, written to an output or artifact, or passed to a step or action that does not need it.
4. A job `permissions:` grant wider than its steps use.
5. A change that leaves a required check unsatisfiable (a `GITHUB_TOKEN` push that fires no run, a required job whose `if:` rejects the recovery dispatch).
6. A gate whose `if:` fails open, or reads `needs.<job>.outputs` or `steps.<id>.outputs` from a skipped step or removed output, which expands empty and takes the wrong branch.
7. A composite action whose inputs or outputs changed while a caller still passes a removed `with:` key or reads an old output.
