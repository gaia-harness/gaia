---
type: concept
status: active
created: 2026-10-13
updated: 2026-12-31
tags: [concept, setup, update-gaia, config]
---

# Setup Features

A setup feature is one decision `/setup-gaia` owns: a machine tool, a GitHub setting, a team preference. GAIA ships the list of them with each release and records, per project and per machine, which ones have been decided. Comparing the two lets a project or machine whose setup is already complete learn about a feature a later release adds.

## The list

`.gaia/setup-features.json` is the shipped list. Each entry carries:

- `id`: kebab-case and unique. Ids are stable forever. A feature whose behavior changes gets a new id and the old one retires from the list. A recorded id no longer listed is ignored and kept.
- `scope`: `machine` (gitignored or user-level state) or `project` (the committed `.gaia/project.json` or a GitHub setting).
- `required`: mirrors what the feature's phase does today. True means the phase applies it without asking, false means it asks. The list reclassifies nothing.
- `admin`: applying it needs a repository admin.
- `standalone`: its reference runs on what it probes itself, with nothing from the calling phase. Every feature added after 2.0.0 must be standalone, so it runs without the full setup flow.
- `reference`: the repo-relative file that holds the feature's logic.
- `checks`: on `required-ci-checks` only, the tests workflow jobs the default branch should require. This is their one definition, and the list can grow under the same id: see `## A list that grows`.

## Decisions

A decision is `applied`, `declined` or `not-applicable`. `not-applicable` records a feature that cannot apply here: no global statusline, an incapable sandbox, an origin that is not on github.com, a GitHub plan without required checks. `/setup-gaia` drops the records it made for that origin or that plan once the reason is gone, so those ids are owed again.

Project-scope decisions live in `.gaia/project.json` under `setup_decisions` (see [[Project Config]]); machine-scope decisions live in `.gaia/local/setup-state.json` under `decisions` (see [[Local Working State]]).

- `gaia setup record <id> <value>` writes one decision to the scope the list gives the id, and refuses an unknown id or a value outside the three.
- `gaia setup drift` compares a feature list with the records and reports the undecided ids, each with the action that settles it.

## A list that grows

Taking a check off the list unregisters nothing, and a required check whose job is gone blocks every merge, so a release that drops a job ships a migration note that has the check removed ([[Migration Notes]]).

A release can add a check to `required-ci-checks`, and a recorded project is not undecided, so drift alone never reports it. `.gaia/scripts/required-ci-checks.sh missing` compares the list with what the default branch requires now, through branch protection or a ruleset, and names each listed check whose job is on the default branch but is not required. When the workflow does not run for pull requests into that branch it names none, because a required check that never reports blocks every merge. The update's drift step passes `--local-jobs`, so it also reports a job the update itself brings. No record of the settled checks is kept, because GitHub holds the answer.

- Only an `applied` record is compared, and `/setup-gaia` compares it only where the GitHub plan offers required checks.
- `/setup-gaia` asks an admin on the default branch, on each run until the check is required or skipped. An admin may have removed a check on purpose, so a recorded project never gets one added without a question. Skipping records `declined`, which ends the offers for later checks too, and leaves the checks already required in place.
- Registration writes to classic branch protection only. When an admin's run cannot read required status checks there (a classic rule without them, or no rule because `/setup-gaia` could not create one), the admin is told to add the check in the repository settings. On a branch only a ruleset protects, `/setup-gaia` first creates a classic rule, so it asks and registers there.
- `/update-gaia` never asks about or registers these checks, for an undecided project either: it reports them and points to `/setup-gaia`. The new job reaches the default branch when the update merges, and requiring it earlier would block every other pull request.
- Anyone else is told that an admin's `/setup-gaia` still owes it. The comparison needs only read access.
- When GitHub cannot be read, the run says so and changes nothing.
- When a listed job is in this checkout but not on the default branch, `/setup-gaia` changes nothing and says to push or merge the job when it is new, or to update the checkout when the job was removed there.

## Who uses it

- **`/gaia-init`** records the shipped defaults for the sandbox recommendation and the isolation policy, asking nothing.
- **`/setup-gaia`** treats a phase whose id is undecided as owed on every run, even once setup is complete, and probes first: a feature already in place is recorded with no question. The command routes; the phase bodies live in its setup references (`.claude/skills/gaia/references/setup/`), and `.claude/skills/setup-gaia/SKILL.md` is the map. Project-scope records are made only by a run on the default branch, which lands them there: an admin run on a github.com origin, or a run on another host's origin that records only `not-applicable` for the GitHub ids. A standalone feature is run by its own reference.
- **`/update-gaia`**'s drift step compares the target bundle's list with the records. It applies or asks only standalone features other than `required-ci-checks` (`## A list that grows`) and `merge-approval`, whose answer for a team makes GitHub hold the update's own pull request. It names every other undecided feature as "run /setup-gaia", and never applies or asks a non-admin what needs an admin. See [[Update Workflow]].
- **Pull mode** applies the machine-scope features the pulled release lists, with the same `APPLY`, `ASK` and `SETUP` handling as the update's drift step, and leaves project-scope features to the full update. See [[Update Workflow]] (`## Pull mode`).
- **The statusline** arms a `/setup-gaia` nudge on the main checkout when setup is complete and a machine-scope id has no recorded decision or a project-scope id this machine can act on is owed (`.gaia/statusline/setup-owed.sh` owns which).

## Precedence

A feature's own state (the sandbox marker, the user's statusline setting, a `.gaia/project.json` key, a GitHub setting) governs behavior and its phase's own gate. The record only answers whether the id has been decided.

- A `declined` record satisfies the phase's gate on a plain run, so only `--reconfigure` re-asks a declined feature. The one exception is a `sandbox` record with no sandbox marker: that is the shipped default-off, not an answer, so a later team recommendation still asks the machine. Of the standalone features, `--reconfigure` re-asks only `merge-approval`.
- A feature with a shipped default (the isolation policy, the sandbox recommendation, and the sandbox when the team does not recommend it) records the default on a plain run without asking.
- An `applied` or `not-applicable` record never suppresses a gate that says the feature is owed. The phase asks or applies again and the new answer overwrites the record.

## Known limits

- On a non-GitHub origin the team settings (the isolation policy and the sandbox recommendation) are never recorded by `/setup-gaia`, so on a project `/gaia-init` did not record them they stay undecided and `/update-gaia` names them as "run /setup-gaia" on every update.
- A non-admin's run, and any run off the default branch, records machine decisions only. Project ids wait for an admin run of `/setup-gaia` on the default branch. A non-admin's run names the admin-gated ids it left unapplied in its closing message instead of the done line, and so does a run on a github.com origin whose admin check failed (`gh` not signed in, GitHub not answering, or no repository yet when setup checked), which has no cached answer to go by; the statusline nudge counts them only on a machine whose cached admin answer is true, since `/setup-gaia` cannot clear them for anyone else.

## See also

- [[Migration Notes]]: the other thing a release carries to an existing project.
- [[Project Config]]: where project-scope decisions are stored.
