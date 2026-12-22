---
paths:
  - '**/*.ts'
  - '**/*.tsx'
  - '**/*.js'
  - '**/*.jsx'
  - '**/*.mjs'
  - '**/*.cjs'
  - '**/*.sh'
  - '**/*.bash'
  - '**/*.zsh'
  - '**/*.bats'
  - '**/*.py'
  - '**/*.go'
  - '**/*.rs'
  - '**/*.rb'
  - '**/*.java'
  - '**/*.kt'
  - '**/*.kts'
  - '**/*.cs'
  - '**/*.php'
  - '**/*.swift'
  - '**/*.sql'
  - '**/*.tf'
  - '**/*.yml'
  - '**/*.yaml'
  - '**/Dockerfile'
  - '**/Dockerfile.*'
---

# Naming

Spell out words in full unless the abbreviation is universally known (`url`, `id`, `api`).

It applies wherever a name is coined, not only in application code: a GitHub Actions job, an env var name, a Dockerfile `ARG` or `ENV` name.

- Functions are verb phrases: `findUserByEmailAddress`.
- Name a value for what it holds, with its unit, never for its type: `totalSeconds`, not `n`; `availableExercises`, not `exerciseArray`.

## Examples

```ts
// BAD
const calcBMI = (ht: number, wt: number) => { ... }
const usrPref = getUserPref();
const animDur = 300;

// GOOD
const calculateBodyMassIndex = (heightInCentimeters: number, weightInKilograms: number) => { ... }
const userDisplayPreferences = getUserDisplayPreferences();
const animationDurationInMilliseconds = 300;
```

```bash
# BAD
tmp_f=$(mktemp)
err_msg="Build failed"
max_ret=3

# GOOD
temporary_file=$(mktemp)
error_message="Build failed"
maximum_retry_count=3
```
