# /gaia-codify

Human-gated codifying for the policy-memory loop. `/gaia-codify` is the ONLY code path that authors or activates anything in this loop, and it runs only under explicit human invocation. For each recurring finding it judges the lowest-context-weight form that fits, checks edit-vs-new first, and recommends exactly one action with rationale. It explains every item in plain language, presents the whole recommended plan once, and asks the human to accept it, change some items, or stop. Nothing is authored or activated unattended.

Contents: Execution model, READ FIRST; Invocation; Fetch the live candidate list; Judge-the-form logic (the heart of the command); Per-form action handling; The prose-rule template (fill in, then write); Unclassified recurrence signal (seed-a-class-or-investigate); Record the review (end of run); Publish the run's changes (end of run); Cost record (run end); Guardrails.

v1 owns prose-rule create/edit end to end. Skills and deterministic checks are recommended and scaffolded only (a skill-creator handoff; a hook+script sketch), never auto-authored or auto-activated.

## Execution model, READ FIRST

Execute the playbook yourself in the current conversation. This is an interactive, human-gated flow. The invariant is **no disposition without an explicit human answer**: every candidate's approve / decline / defer / redirect outcome comes from the human, never the agent. Accepting the presented plan as a whole is one explicit answer and counts for every item it covers. Do not dispatch a subagent to make these calls, and do not apply any disposition before the human has answered.

The agent never runs `git add`, `git commit`, or `git push` *while dispositions are collected and applied*: each approve / decline / defer lands in the working tree (or persists nothing), and the human owns every call. A decline writes one new file into the committed decline folder, `.gaia/codify-declines/`, on the run's own branch, and the unclassified-signal suppression is written the same way. A defer persists nothing of its own. After the last candidate is dispositioned, one end-of-run publish step (`## Publish the run's changes (end of run)`) carries approvals, declines and the suppression through one PR, and merges only on the human's answer. A completed review also writes the review snapshot, a file that stays on this clone, and clears the cached statusline nudge; see `## Record the review (end of run)`.

## Invocation

`/gaia-codify` takes no arguments: every run is the full interactive review. The statusline nudge points here: it counts recurring patterns until the first completed review, then names what changed since the last one, and stays silent while nothing has. See `wiki/concepts/Policy-Memory Loop.md` for the trigger model.

## Fetch the live candidate list

Read the live list from the tally primitive. Re-run it; never trust a stale count. It counts the `gaia-audit-finding: v1` lines of every revision of each merged PR's audit summary comment (`gaia audit run`), dropping refuted findings and classing each as `audit/<category>`; a PR merged before the audit driver replaced the old audit loop is read from its legacy `gaia-codify:findings` block instead. Save the tally to a file and read it from there, since the end-of-run Record section needs the same run's tally:

```bash
mkdir -p .gaia/local/codify && .gaia/cli/gaia codify-tally > .gaia/local/codify/review-tally.json
```

Structured errors on stderr, one JSON line each, never fatal:

- `malformed_snapshot`: the prior review snapshot is ignored for this run's triggers; the next completed review replaces it.
- `skipped_decline_file` (carries `path` and `reason`): a file in the decline folder could not be read or has an unknown format version, so it suppresses nothing.
- `malformed_decline_ledger` (carries `path` and `message`): the clone's legacy per-clone ledger is unreadable, so it suppresses nothing while the committed declines still apply.

Name every reported path to the human in this run's output, with its reason; never drop a report silently. The tally prints JSON to stdout:

```jsonc
{
  "candidate_count": 2,
  "window_days": 90,
  "gh_ok": true,
  "candidates": [
    {
      "finding_class": "rule/use-effect-derived-state",
      "distinct_pr_count": 4,
      "pr_numbers": [311, 314, 318, 320],
      "area_tags": ["apps/web"],
      "severity_max": "major",
      "is_oracle": false
    }
  ],
  "unclassified": {
    "distinct_pr_count": 3,
    "pr_numbers": [401, 405, 409],
    "area_tags": ["apps/web"],
    "severity_max": "minor"
  },
  "audited_pr_count": 400,
  "tally_schema_version": 2,
  "class_inventory": [
    {"finding_class": "holistic/a", "distinct_pr_count": 40}
  ],
  "team_declined": [
    {
      "finding_class": "rule/example-declined",
      "distinct_pr_count": 5,
      "pr_numbers": [330, 331, 335, 338, 340],
      "area_tags": [".gaia/cli"],
      "severity_max": "minor",
      "is_oracle": false
    }
  ],
  "unclassified_window_count": 120,
  "snapshot_present": true,
  "snapshot_reviewed_at": "2026-09-18T10:00:00.000Z",
  "triggers": [
    {"type": "schema_change"},
    {"type": "new_class", "finding_class": "holistic/c"},
    {"type": "rising_class", "finding_class": "holistic/drifting-duplicate"},
    {"type": "rising_unclassified"}
  ]
}
```

- `audited_pr_count`: the window's audited-PR denominator, the count a decline record binds as `--audited-pr-count`.
- `tally_schema_version`: the tally's counting-semantics version; a mismatch against the review snapshot is the `schema_change` trigger.
- `class_inventory`: every non-fallback class counted at least once in the window that no promoted rule covers and no decline suppresses, below-threshold included.
- `team_declined`: classes at or above the recurrence threshold that a decline suppresses (a committed decline file, or the clone's legacy ledger). Same entry shape as `candidates`. They are never candidates and never count toward `candidate_count`, `class_inventory` or `triggers`.
- `unclassified_window_count`: the classless fallback count, even below its own signal threshold.
- `snapshot_present` / `snapshot_reviewed_at`: whether a schema-valid review snapshot was read, and when it was recorded.
- `triggers`: what changed against the last completed review's snapshot; empty when there is no snapshot or `gh_ok` is `false`.

`unclassified` is `null` when no classless cluster has crossed the recurrence threshold; otherwise it carries `distinct_pr_count`, `pr_numbers`, `area_tags`, and `severity_max` for that one cluster.

Bind to these fields per candidate: `finding_class`, `distinct_pr_count`, `pr_numbers`, `area_tags`, `severity_max`, `is_oracle`. Also bind the top-level `unclassified` field (an object or `null`, see below). The tally already drops classes a promoted rule covers and classes a decline suppresses (those move to `team_declined`), so every entry in `candidates` is an open candidate. Coverage detection is class-level and scope-blind in v1: a promoted rule suppresses its `finding_class` regardless of the rule's `paths:` glob, because coverage keys only on the provenance marker's `finding_class`, not on scope. `codify-tally` is network-dependent and non-fatal: it always exits 0, and the emitted `gh_ok` boolean separates a real all-clear from a window it did not fully read. Branch on the result:

- **`gh_ok` is `false`**: the merged-PR window could not be read (a `gh`/network outage), which is NOT an all-clear. Report "could not read the merged-PR window; this is not an all-clear, re-run when `gh` is available" and stop, never claim no findings. (Run ends here; see `## Cost record (run end)`.)
- **`gh_ok` is `true`, `candidate_count` is `0`, `unclassified` is `null`, `team_declined` is empty**: report "no recurring findings crossed the threshold in the last 90 days". Before stopping, run the combined record-and-clear block from `## Record the review (end of run)` as one Bash call: shell variables do not persist across separate calls, so the record and the clear must run together. On a non-zero `record_status`, report it the way that section says (quote the structured error code); either way this stop does not proceed to Publish. (Run ends here; see `## Cost record (run end)`.)
- **`gh_ok` is `true`, `candidate_count` is `0`, `unclassified` is `null`, `team_declined` is non-empty**: show `#### Declined by the team` and offer the override with one `AskUserQuestion` (header `Team declines`): **Leave all declined (Recommended)** or **Reconsider some**. Leaving every row declined takes the record-and-stop branch above (run the combined record-and-clear block and stop, no publish). Reconsidering picks rows, judges each through the normal form logic (Axis 1 to 3), and routes an approved row through `## Per-form action handling` (isolation included), the unclassified and record steps, and `## Publish the run's changes (end of run)`, exactly as a candidate approval does.
- **`gh_ok` is `true`, `candidate_count` is `0`, `unclassified` is non-null**: do NOT stop. Skip judging and the plan table (there is no candidate to disposition), present the signal in plain language, and ask one `AskUserQuestion` (header `Unclassified signal`) before writing anything: **Record the suppression (Recommended)** or **Do not record it**. A yes isolates first (the same isolate-once step as `## Per-form action handling`, which this path otherwise skips), then writes the suppression and publishes; a no writes nothing. Either answer flows on to `## Unclassified recurrence signal (seed-a-class-or-investigate)` and `## Record the review (end of run)`, so the run still records the review.
- **Otherwise**: judge every candidate (below), then present the plan and ask once (`### Present the plan, then ask once`).

## Judge-the-form logic (the heart of the command)

For each candidate decide two axes and recommend EXACTLY ONE form with a one-line rationale. Bias to the lowest-context-weight form the pattern admits.

<!-- gaia:maintainer-only:start -->
GAIA maintainers: before judging a candidate whose findings sit on harness paths, Read `.claude/maintainers/harness-triage-threshold.md`; draft no check for a class it waives.
<!-- gaia:maintainer-only:end -->

### Axis 1, edit vs new (check this FIRST)

Before choosing a form, check whether an existing artifact already covers the class's territory. Grep the candidate surfaces:

```bash
grep -rln "<keywords derived from the finding_class>" .claude/rules .claude/skills .claude/hooks apps/web/.claude/rules apps/web/.claude/skills
```

Also check whether the quality gate (`wiki/decisions/Quality Gate.md`) already lists a step for it. If an existing rule, skill, or hook covers the territory, recommend EDITING that artifact, not creating a new one. Name the artifact to edit and what to add.

### Axis 2, which form (lowest context weight that fits)

Inspect the candidate's `is_oracle` flag and the pattern's nature:

- **Oracle-class finding** (if `codify-tally` flags the candidate's `is_oracle` true, its `finding_class` is a tool id owned by a deterministic tool).

  A deterministic check already exists for it. Recommend making that check BLOCKING or adding it to the quality gate, an enforcement edit, NOT a new prose rule. Point at `wiki/decisions/Quality Gate.md` and the tool's wiring (`wiki/dependencies/knip.md`, `wiki/dependencies/pnpm-audit.md`, or the relevant CI workflow). A `knip/*` class is the exception to the quality-gate route: the developer Quality Gate intentionally omits knip (see `wiki/dependencies/knip.md`), so route knip enforcement to CI, never the dev gate. Never draft prose for an oracle class.

- **Mechanizable holistic/rule pattern** (the pattern can be caught by a lint rule, a hook, or a test). Recommend a DETERMINISTIC CHECK. v1 produces a hook+script SKETCH only; it activates nothing, writes no `.claude/rules/` file for it, and claims no prune lifecycle over it.

- **A correct procedure** (the lesson is "do these steps in this order"). Recommend a SKILL via skill-creator. v1 produces a skill-creator invocation/scaffold only; it activates nothing.

- **Judgment-based pattern** (a human-judgment anti-pattern with no reliable mechanization, e.g. a holistic/rule class about a design call). Recommend a PROSE RULE. v1 OWNS this end to end: it drafts the path-scoped rule with the provenance marker into the working tree.

A `workflow/*` class (GitHub Actions supply-chain: script injection, unsafe `pull_request_target`, unpinned actions, over-broad permissions) is a closed holistic-style bucket, not an oracle id, so a workflow candidate routes through the mechanizable or judgment branches above. GitHub Actions patterns are usually mechanizable by a workflow linter (actionlint, zizmor), so the deterministic-check sketch is the default form; the finding's area tags give a valid path scope when a prose rule fits better.

When a pattern is mechanizable, the recommendation is the deterministic check, not a skill and not a prose rule.

### Axis 3, will it earn its weight (efficacy lens)

A recurring finding proves the problem is real, the cost of NOT acting. It does not prove the chosen guidance will fix it. Before presenting, ask one question: **what cheap evidence would show this form actually changes behavior, and can I get it?**

Prose is the weakest form on this axis: it advises rather than enforces, a capable agent may already honor it or may rationalize past it, and it costs context on every matching task. A deterministic check enforces. So the efficacy lens reinforces Axis 2: when the pattern is mechanizable, prefer the check.

The evidence bar is deliberately low, a couple of before/after task replays or a single reproduction of the agent ignoring vs following the guidance, never a benchmark. If the recommended form is prose and you cannot name even that cheap evidence (because it restates a principle a strong agent already honors, or the anti-pattern is judgment-laden and easy to talk past), say so in the rationale and make the recommended action **defer** (a snooze until the class rises materially or the tally changes) or **decline**, whichever the evidence supports. It stays a recommendation: nothing is declined or deferred until the human answers, and accepting the plan is that answer. The lens sharpens the recommendation and the rationale, nothing more.

### Explain each item in plain language

The human gate is only worth its cost if the human can judge what they are approving. A class slug, a PR list, and a rationale in this reference's own vocabulary (axis, oracle, efficacy lens, form, marker) are not judgeable by someone who did not write them. So every candidate, and the unclassified signal, is explained in plain terms first, and the taxonomy comes second. Every candidate in the review uses this rendering.

Per item, lead with:

- **What keeps going wrong.** One sentence, no class slug, no reference vocabulary. For example: "Docs and comments describe how a script behaves, and the description no longer matches what the script does."
- **One concrete example**: the file and what was wrong there. The recorded findings carry no prose, so the example comes from a `gaia-debt-key` comment (`<!-- gaia-debt-key: v1 class=<finding_class> path=<path> line=<int> -->`, `.claude/skills/file-tech-debt/SKILL.md` step 1) whose `class=` equals the item's class exactly. Do not use `gh`'s full-text search for this: it tokenizes on `/`, which every class contains (`.gaia/scripts/debt-dedup.sh` header). Parse the keys locally instead, and stop at the first exact match:
  1. The tech-debt issues, read once per run and reused for every item: `gh issue list --label tech-debt --state all --limit 1000 --json number,title,body`. A matching issue's title and body state the defect.
  2. The item's own PRs: `gh pr view <n> --json body` for up to the five most recent numbers in its `pr_numbers`. On a match, the bullet the key comment sits under states the defect.

  For the unclassified signal, match `class=holistic/unclassified`. When neither step finds a match, write "no recorded example" rather than guessing one from a PR title.
- **How often, as a share**: `distinct_pr_count` of `audited_pr_count` over the `window_days` window, with a rounded ratio, e.g. "on 106 of the last 394 audited PRs, about 1 in 4". Never a bare count.
- **What the recommendation would actually do**, in plain words:
  - new prose rule: "add a rule file that loads when editing `<paths>`"
  - edit existing prose rule: "add this guidance to `<file>`"
  - enforcement edit: "make the existing `<tool>` check block the merge"
  - deterministic check: "write an outline of an automated check for you to finish; nothing is switched on"
  - skill: "write an outline of a skill for you to finish; nothing is switched on"
  - decline: "record, for the whole team once merged, that we are not acting on this; it comes back if it gets noticeably worse or after one tally window"
  - defer: "do nothing now; it comes back if it gets worse or the counting changes"
- **Why this recommendation**, in one sentence a non-author can check against the example and the frequency.

Then, as secondary detail: the `finding_class`, the `pr_numbers`, and `severity_max`.

### Present the plan, then ask once

Present the whole plan before asking anything. Print one summary table, one row per candidate in tally order, with columns: row number, what keeps going wrong, how often, recommended action (plain words), and why. When `unclassified` is non-null, add it as a final row marked **not a candidate**, with "record a suppression; the signal returns if it rises materially" as its action (`## Unclassified recurrence signal (seed-a-class-or-investigate)` below owns what that means). Print each row's example and secondary detail below the table, keyed by row number. When `team_declined` is non-empty, print `#### Declined by the team` after it.

Then ask one question through an explicit user-question step (`AskUserQuestion`, header `Codify plan`, single-select), options in this order:

1. **Accept all recommendations (Recommended)**: every candidate takes its recommended action.
2. **Change some**: pick which rows to change, then choose their actions; every other row takes its recommendation.
3. **Stop without changes**: disposition nothing, author nothing, record nothing.

On **Change some**, ask which rows to change. Candidate rows and team-declined rows are selectable (a team-declined row takes only the actions `#### Declined by the team` names): the unclassified row carries no disposition, so it keeps its suppression unless the human chooses **Stop without changes**. Ask in one multi-select `AskUserQuestion` (header `Change rows`, which recommends nothing) naming each row; past four candidates, spread them over further questions of the call, and past sixteen, further calls. Then, for each chosen row only, ask one single-select question (header `Row action`) with the action set **approve / decline / defer / redirect**, the recommended action first and marked `(Recommended)`. `AskUserQuestion` takes up to four questions per call, so group them in fours. Any row the human did not choose takes its recommendation.

On **Stop without changes**, apply nothing, write no decline file, skip the unclassified suppression, and do not reach `## Record the review (end of run)` or `## Publish the run's changes (end of run)`. (Run ends here; see `## Cost record (run end)`.)

Once every candidate has a disposition, from the plan answer or a per-row answer, apply each one through `## Per-form action handling` below, in table order.

Accepting a recommended decline or defer is a decision, the same as choosing it row by row. The two persisting actions differ: `decline` writes a committed decline file, evidence-gated and shared with the team once its PR merges; `defer` persists nothing of its own, but the review snapshot a completed review writes still snoozes it until the class rises materially or the tally's counting changes, the same trigger rule that governs every other candidate; it still appears in the next review.

`redirect` means the engineer overrides the form choice (e.g. "make it a prose rule even though you recommended a skill"). Honor the override and run that form's action handling. Axis-2 guardrails win over a redirect, though: a redirect cannot force a prose rule for an oracle class, and a redirect toward an enforcement-edit cannot manufacture one where no existing check or quality-gate step exists.

#### Declined by the team

Whenever `team_declined` is non-empty, print a short **Declined by the team** list after the candidate table and apart from it. Per row: the plain-language description of what keeps going wrong, its share (`distinct_pr_count` of `audited_pr_count` over the window), and when and at what count it was declined, read from `.gaia/cli/gaia codify-ledger list` (the governing committed file, or the legacy entry). These rows are never candidates, carry no recommended action, and default to **leave declined**. They never reach the statusline nudge.

Under **Change some**, the human may also pick team-declined rows. A picked row's only actions are **approve** (judged through the normal form logic, Axis 1 to 3, then applied by the approve handler) or **leave declined**. An approval never writes, edits or deletes a decline file: a prose-rule approval makes the class promoted (coverage wins once the rule merges); any other approve form writes its change, and the decline lifts on its own terms (a material rise, a tally-schema change, or its timestamp passing one tally window).

## Per-form action handling

**Isolate before the first working-tree write**, once per run: before the first approve handler that writes a file (new prose rule, edit existing prose rule, enforcement edit), the first decline file, or the unclassified suppression file, so every change lands on this run's own branch, or on the linked worktree's branch when the session already runs inside one, and never on whatever branch the main checkout holds. A decline file and the suppression file are working-tree writes, so a run that declines or records the suppression isolates exactly as an approval run does. Mint the name and carry it as a literal, `<CODIFY_BRANCH>`, into every later call, since shell variables do not persist between calls:

```bash
bash .gaia/scripts/branch-name-lib.sh name codify
```

Then read `.claude/skills/gaia/references/isolation.md` and apply it now, with `{{SUBJECT}}` = "this codify run", `{{WORKER}}` = "the run", `{{OWNER}}` = "this codify run", `{{SIBLING}}` = "another task", passing `<CODIFY_BRANCH>` as the branch name. Carry `RESOLVED_MODE` and `RESOLVED_ROOT` to the publish step; every write, and everything after it, runs from `RESOLVED_ROOT`. A run whose dispositions write no file (only scaffolds and defers) never isolates.

### approve, prose rule

Draft the rule file into the working tree from the template below, following its filling rules (the mandatory `paths:` glob and its fallback, the verbatim provenance marker, present-tense body prose).

After writing, tell the engineer the rule is in the working tree. Do not commit or PR here; the end-of-run publish step handles that (`## Publish the run's changes (end of run)`).

### approve, edit existing prose rule

Use this handler, not the new-file path above, when Axis 1 recommended EDITING an existing rule rather than creating one. The new-file template drafts a fresh file; an edit appends to the file Axis 1 named. Reach the new-file path only for a genuinely new rule.

- **Append the new guidance to the existing rule file** Axis 1 named, under the most relevant existing `## …` section or a new `## …` heading in that same file. Body prose is present tense and follows `.claude/rules/wiki-style.md`.
- **Append a provenance marker for the newly-approved `finding_class`**, adjacent to the appended guidance: the verbatim marker (see the frozen marker below) with `<class>` set to that class. The file's existing marker names the class the rule was first promoted from, and the tally drops a class only when a marker for that exact class appears anywhere in the file, so this second marker is required: it drops the candidate on the next tally. It need not be the first line after the frontmatter.
- **Do NOT write a second frontmatter block.** Reconcile the existing `paths:` instead: union the candidate's glob (derived per the template's `paths:` filling rule, never `**/*`) into the existing frontmatter `paths:` list, adding a line only when the glob is not already covered by an entry there.
- After editing, tell the engineer the rule change is in the working tree. Do not commit or PR here; the end-of-run publish step handles that (`## Publish the run's changes (end of run)`).

### approve, deterministic check

Produce ONLY a hook+script SKETCH (a proposed hook entry and a script outline the engineer can finish). Activate nothing: do not wire it into `.claude/settings.json`, do not make any file executable, and write no `.claude/rules/` file for it. Make clear the loop claims no prune lifecycle over it. Hand the sketch to the engineer to finish and wire up themselves.

### approve, skill

Produce ONLY a skill scaffold; activate nothing and write no `.claude/rules/` file for it. LEAD with the plugin-free path: hand-write a `SKILL.md` scaffold, its name, description, trigger conditions, and the ordered steps, for the engineer to drop under `.claude/skills/<name>/`. The `skill-creator` skill is a convenience path only: it is plugin-provided and may be absent on an adopter machine (it is not bundled under `.claude/skills/` and neither `setup-gaia` nor `gaia-init` provisions it). When it IS present, invoke it with the captured intent (what the skill should enable, when it should trigger, the expected output) or print a ready-to-run scaffold invocation in place of hand-writing the file.

### approve, enforcement edit (oracle class)

Make the existing deterministic check blocking or add it to the quality gate. This is an edit to existing enforcement wiring (the tool's rule file, the quality gate doc, or the CI workflow), not a new prose rule. Land the edit in the working tree; the end-of-run publish step commits and PRs it (`## Publish the run's changes (end of run)`).

**No provenance marker (deterministic-check / skill / enforcement-edit forms).** These three approve handlers author no `.claude/rules/` marker. The completed review snapshots the class the way it snapshots every other candidate, so the nudge returns only on a trigger (the class rises materially, or the tally's counting changes). A promoted-rule coverage marker does not silence it the way it silences a prose approval; the review snapshot governs it on the same terms as decline and defer.

### decline

After isolating, record one decline file from `RESOLVED_ROOT`, passing the candidate's current distinct-PR count; the call prints the new file's repo-relative path:

```bash
.gaia/cli/gaia codify-ledger record --finding-class "<finding_class>" --pr-count <distinct_pr_count> --audited-pr-count <audited_pr_count>
```

Check the exit code before reporting the outcome. Exit codes: `0` written; `1` bad arguments; `20` the file could not be written (`decline_write_failed`); it never exits `2`. On `0`, report the decline and the path. On any non-zero exit, say the decline did not persist and why, and do not claim success: nothing was suppressed, so the candidate re-surfaces on the next tally. A failed decline write does not halt the review: the run continues to the next candidate and, after the last one, proceeds through the unclassified section to `## Record the review (end of run)`, so the snapshot still records.

The decline is a team decision once its PR merges: it suppresses the class on every clone whose checkout holds the merge, at that clone's next tally refresh. It lifts when the rise from the count recorded at decline to the live count is material (the same share-based material-rise rule that governs every other trigger, see `wiki/concepts/Policy-Memory Loop.md`, with a floor requiring at least 3 more distinct PRs), when the tally schema version differs from the one recorded, or once its recorded timestamp is older than the tally window. Leaving the window does not lift it. A re-decline adds a newer file, which then governs. A mistaken decline is undone by approving the class from `#### Declined by the team`; nothing edits or deletes a live decline file.

A clone may still hold an earlier GAIA's per-clone decline ledger: it is read only, suppresses on the same terms until it lapses, and is never written.

Under the default worktree isolation the main checkout stays on the default branch, so until this decline's PR merges, this clone's tally still lists the class on a manual `/gaia-codify` run, while the review snapshot keeps the nudge silent. The publish step's merge recommendation is how the decline takes effect here.

### defer

Persist nothing of its own: do not write a decline file, do not draft a file. The review snapshot a completed review writes still snoozes the candidate on the same trigger rule as any other, until the class rises materially or the tally's counting changes. It never hides the candidate from the next review; it only silences the statusline nudge until a trigger fires.

## The prose-rule template (fill in, then write)

Write to `.claude/rules/<slug>.md`, where `<slug>` is a short kebab-case name derived from the finding_class (e.g. `use-effect-derived-state`). Use this exact shape:

```markdown
---
paths:
  - '<glob derived from area_tags, e.g. apps/web/**/*>'
---
<!-- gaia-harden: promoted from recurring finding_class <class>; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->

# <Rule Title>

<Present-tense prose: name the anti-pattern, then state the correct pattern. Follows `.claude/rules/wiki-style.md`. Describe what the rule enforces and why.>

## Anti-pattern

<the wrong shape>

## Correct pattern

<the right shape>
```

Rules for filling it in:

- **`paths:` is mandatory.** Derive the glob from the candidate's `area_tags` (e.g. an `area_tags` of `["apps/web"]` becomes `apps/web/**/*`, and `[".gaia/cli"]` becomes `.gaia/cli/**/*`; the rule file lives in the root `.claude/rules/`, whose globs anchor at the repository root, so the glob keeps the full tag as its prefix). An audit finding's area tag is its path's top folder, two segments under `apps/`, `packages/` or a dot-folder, so its glob comes out package-wide. When `area_tags` is empty, holds `.` (a repository-root file) or holds non-path strings, fall back: derive the glob from the finding's bucket/surface (e.g. a `rule/*` React class scopes to `apps/web/app/**/*`) or ask the human for the intended scope with `AskUserQuestion` (header `Rule scope`), the derived glob first and marked ` (Recommended)`, a typed glob arriving through the tool's own Other. One or more single-quoted globs, one per line. A rule with no `paths:` frontmatter is never produced, and an unscoped `**/*` glob is never emitted; path-scoping is what bounds per-task context weight regardless of how many promoted rules accumulate.
- **The provenance marker is verbatim and single-line**, placed immediately after the closing `---` of the frontmatter, with `<class>` replaced by the actual finding_class. It references the `finding_class`, never a working-document id.
- **Body prose is present tense** and follows `.claude/rules/wiki-style.md` and `.claude/rules/working-doc-ids.md`, which carry the authoritative ban lists. Use repo-relative paths only.
- **Verify every path, script, and owner the rule cites before writing it.** Open each file and confirm it holds what the sentence says it holds. A rule that names the wrong owner teaches the wrong thing, and fixing it after the audit costs a whole extra round.
<!-- gaia:maintainer-only:start -->
- **Keep release-excluded citations inside a maintainer-only block** in any rule that ships (`.gaia/release-exclude` lists them, for example `.gaia/cli/src/**` and `.gaia/tests/**`). Visible, they dangle on an adopter clone and the release scrub's leak check flags them.
<!-- gaia:maintainer-only:end -->

### Frozen provenance marker (PROVENANCE-MARKER CONTRACT)

The marker is this exact line, with `<class>` substituted:

```
<!-- gaia-harden: promoted from recurring finding_class <class>; pruned by /gaia-cleanse on obsolescence/redundancy/supersession/duplication only, never for non-recurrence -->
```

`/gaia-cleanse` recognizes this marker only to apply its existing obsolescence / redundancy / supersession / duplication signals without a policy-memory exemption, and to explicitly NOT treat non-recurrence as a prune signal. The marker grants no special lifecycle. Do not alter its wording: multiple binders key on it. The tally's coverage scan matches its prefix (`gaia-harden: promoted from recurring finding_class`) and is deliberately tail-agnostic. `/gaia-cleanse` (`.claude/skills/gaia/references/cleanse.md`) keys on the same prefix and accepts either tail (`pruned by /gaia-cleanse ...` or the 1.x `pruned by /gaia-audit ...`).

<!-- gaia:maintainer-only:start -->
The marker text lives once, in `.gaia/cli/src/codify/marker.ts`'s `markerComment(...)`, and every doc copy reproduces it byte for byte. A wording change that misses any copy silently breaks one binder or the other.
<!-- gaia:maintainer-only:end -->

## Unclassified recurrence signal (seed-a-class-or-investigate)

Runs once, after the last candidate is dispositioned (or, when `candidate_count` was `0`, after the zero-candidate question). This section sits outside the approve/decline/defer/redirect dispositions above.

When `unclassified` is `null`, skip this section silently and proceed to `## Record the review (end of run)`.

When `unclassified` is non-null, present it to the engineer as a distinct signal, separate from any candidate: the closed finding_class vocabulary may be missing something, or the cluster warrants investigation on its own. Render it the way `### Explain each item in plain language` above renders an item; when there were candidates, the plan table already carried it as its final row, so refer back to that row rather than repeating it. State explicitly:

- It is NEVER placed in the draftable candidate set. `/gaia-codify` NEVER drafts a path-scoped rule, a deterministic-check sketch, a skill scaffold, or any other artifact for it.
- It carries no approve / decline / defer / redirect action; there is nothing to ask the engineer to disposition here.
- A class is seeded in `.gaia/finding-classes.json`: a closed `<prefix>/<slug>` class under `classes`, or the prefix of a project tool whose ids it accepts verbatim under `oracle_prefixes`. A malformed file is reported on `codify-tally`'s stderr as `malformed_finding_classes` and read as empty.
<!-- gaia:maintainer-only:start -->
- In the GAIA repo a class every adopter should get is seeded in the built-in vocabulary, `.gaia/cli/src/schemas/finding-class.ts`, with its parity list, instead of `.gaia/finding-classes.json`.
<!-- gaia:maintainer-only:end -->
- Seeding reclassifies only findings whose pull request recorded the class string itself: the tally buckets each finding on that literal string, and a string outside every vocabulary counts as classless until it is seeded. A finding written down as `holistic/unclassified` stays classless until it ages out of the window, so for those findings seeding reaches forward only, to findings recorded after it.
- Because of that, the signal carries a **suppression**: one committed file keyed `holistic/unclassified`, written by the same `record` call a decline uses, passing the count the signal currently carries. Once its PR merges the signal falls silent on every clone whose checkout holds the merge. It returns on the same share-based material-rise rule as every other trigger (see `wiki/concepts/Policy-Memory Loop.md`), with the same distinct-PR floor and the same tally schema version, or once the file is older than the tally window. The live count is read from the rolling 90-day window, so as old pull requests age out the return can be delayed or never come. A baseline recorded at the wrong count is corrected by recording again with the right one: the newer file governs.
- Write the suppression only when `unclassified` was non-null in this run's tally (shown un-suppressed), on the human's acceptance of the plan or the zero-candidate question's yes. A run that saw the signal already suppressed (`unclassified` null) writes nothing for it, and a no to the zero-candidate question writes nothing.
- Isolate before the write. The suppression file is a working-tree write, and the zero-candidate path reaches this section without passing through `## Per-form action handling`: when the run has not yet isolated, mint the branch and apply `isolation.md` exactly as that section does, once per run.
- Then record it from `RESOLVED_ROOT`: `.gaia/cli/gaia codify-ledger record --finding-class holistic/unclassified --pr-count <distinct_pr_count> --audited-pr-count <audited_pr_count>`. A failed write is reported the way `### decline` reports one.
- The suppression ships through `## Publish the run's changes (end of run)` with the run's other changes. The nudge is rendered by the statusline from the reason the refresher caches, which `## Record the review (end of run)` clears at once. To confirm the file landed without waiting, run `.gaia/cli/gaia codify-ledger list`, which shows the committed files.

Then proceed to `## Record the review (end of run)`.

## Record the review (end of run)

Runs once, after the last candidate is dispositioned and `## Unclassified recurrence signal (seed-a-class-or-investigate)` has run. An abandoned run, one where a candidate was left without an answer or the human chose **Stop without changes**, never reaches this section and writes nothing. A `gh_ok` false fetch never reaches it either.

Record the snapshot from this run's own start-of-run tally (the file `## Fetch the live candidate list` saved), then, only on exit `0`, clear the cached nudge so the next statusline render stops showing it (model on `.claude/skills/gaia/references/cleanse/apply.md`'s cache-bust, main-root-resolved, jq with an `rm -f` fallback). Run both as one Bash call: shell variables do not persist across separate calls.

```bash
.gaia/cli/gaia codify-ledger snapshot record --tally-file .gaia/local/codify/review-tally.json
record_status=$?
if [ "$record_status" -eq 0 ]; then
  CACHE_ROOT="$(bash .gaia/scripts/main-root-lib.sh 2>/dev/null || git rev-parse --show-toplevel)"
  CACHE="$CACHE_ROOT/.gaia/local/cache/shared/update-check.json"
  if [ -f "$CACHE" ]; then
    if command -v jq >/dev/null 2>&1; then
      tmp="$(mktemp)"
      jq '.codifyNudgeReason = "" | .checkedAt = 0' "$CACHE" > "$tmp" && mv "$tmp" "$CACHE"
    else
      rm -f "$CACHE"
    fi
  fi
fi
```

On a non-zero `record_status`, the snapshot did NOT record: report that the review is complete but its snapshot did not, quoting the structured error code (`PAYLOAD_VALIDATION_FAILED` 11 means the saved tally was refused, malformed or read from a `gh_ok: false` run; `STORAGE_INACCESSIBLE` 20 means the saved tally could not be read); the block above already skips the cache clear in that case. Either way, continue to `## Publish the run's changes (end of run)` regardless. A failed record never blocks publishing, and a publish failure never undoes a snapshot that did record.

## Publish the run's changes (end of run)

Runs once, after `## Record the review (end of run)`. It exists so an engineer who approved a change, declined a class, or recorded the suppression does not then have to ask for a branch and PR by hand.

**Precondition.** While applying the dispositions, track whether the run (a) approved a candidate through a handler that writes to the working tree: **new prose rule**, **edit existing prose rule**, or **enforcement edit**, (b) recorded any decline, or (c) recorded the unclassified suppression. The scaffold-only handlers (deterministic-check sketch, skill scaffold) write no file and never count, and a defer produces no change. If none of (a) to (c) happened, there is nothing to publish: say so briefly and stop. (Run ends here; see `## Cost record (run end)`.)

Publish runs from `RESOLVED_ROOT`, on the branch the isolation left it on (`## Per-form action handling`, or the unclassified section, isolated it): `<CODIFY_BRANCH>`, or the linked worktree's own branch when the session was already inside one, whichever branch the main checkout holds.

**Confirm there are real changes.** Before committing, verify the working tree actually carries the edits:

```bash
git status --porcelain
```

If it is empty, no-op (a redirect, an unapplied too-invasive edit, or a failed decline write can leave the run's tally and the tree disagreeing): release the isolation per isolation.md's `## Releasing an isolation that holds nothing`, report that nothing landed, and stop. (Run ends here; see `## Cost record (run end)`.)

**Repo-state safety.** If a merge / cherry-pick / bisect is in progress in `RESOLVED_ROOT`, do not commit: leave the approved changes on `<CODIFY_BRANCH>`, name its path, tell the engineer they ship through normal PR review, and stop. (Run ends here; see `## Cost record (run end)`.)

**Housekeeping for lapsed declines.** Only on a run that already publishes, before committing, list the committed declines older than the tally window and remove them:

```bash
.gaia/cli/gaia codify-ledger lapsed
```

Run `git rm --quiet -- <path>` for each printed path. A run that would otherwise publish nothing never opens a pull request just to delete lapsed files.

A diff whose changes are all under `.gaia/codify-declines/` carries no rule file: it skips the rule-file obligations below, and its pull request holds only decline-folder changes.

Publish runs to a terminal state, the way `/update-deps` does on a main-branch run: merged and cleaned up, left open because the human chose to, or stopped on a named failure. It never ends at "PR opened, audit pending", because nothing else ever dispatches the audit a codify PR owes.

<!-- gaia:maintainer-only:start -->
**Clear the obligations a rule file carries**, before `gh pr create`. Each is invisible in the diff. The first applies only to a new rule file:
- **Answer distribution** through `/distribution-vet`, which regenerates `.gaia/manifest.json`. The release `manifest` command refuses to write while a newly-shipping file has no ship-or-withhold answer.
- **Keep release-excluded citations out of a shipped rule's visible body** (see `## The prose-rule template (fill in, then write)`, its filling rules).
<!-- gaia:maintainer-only:end -->

**Commit and push, then open the PR, as two calls.** Route the commit message through a file, never `-m`. Subject: `chore(codify): <the approved forms and declines, e.g. "promote use-effect-derived-state rule">`.

```bash
git add -A && git commit -F <commit-message-file> && git push -u origin <CODIFY_BRANCH>
```

```bash
gh pr create --draft --title "<commit subject>" --body-file <pr-body-file>
bash .gaia/scripts/pr-body-stamp.sh write --pr <N>
```

<!-- gaia:maintainer-only:start -->
**Clear the CHANGELOG gate** per `wiki/concepts/PR Merge Workflow.md` in a follow-up commit, now that the PR number exists for its `(#<PR>)` reference, and push it before any audit dispatch anchors on HEAD. A promoted policy rule that changes how the agent works usually warrants a `## [Unreleased]` entry. A decline-only diff owes none: skip this follow-up commit.
<!-- gaia:maintainer-only:end -->

**Run the audit, on every path.** Read `wiki/concepts/PR Merge Workflow.md` and run its `#### Before the first audit: verify your own work` checks, then decide per its `## Run the audit` whether the PR needs the audit. A promoted rule or enforcement wiring is always in audit scope. When `bash .gaia/scripts/resolve-audit-members.sh` prints no label and every changed path is under `.gaia/codify-declines/`, the diff is out of audit scope: run no pre-audit verification and no audit; the merge hook's out-of-scope bypass clears it and posts the status, and the check watch and merge question below apply unchanged. When it prints a label, run the audit per its `## Run the audit` before the merge question below; with a person present a park asks that page's parked question (`#### Run it`), and otherwise it stops the run with the PR open.

**Watch the checks.** Read the whole `gh pr checks <N>` output once per look, as a bounded series of single calls, until no required check is pending. Single reads rather than a shell loop: `.claude/hooks/block-handrolled-pr-poll.sh` denies a loop naming `gh pr checks` that reads no `mergeable`, and the merge wait it offers instead is the wrong instrument here: it has no arm that fires on the required checks merely going green, so on that path it can only spend its bound. A failing check is a named-failure stop: read its log, report which check failed and why, and stop with the PR open. A window that closes with checks still pending is not a failure: go on to the merge question, and `--auto` queues the merge behind them.

**Ask the merge question** via `AskUserQuestion`, after the audit has cleared (or the diff was out of audit scope) and the check watch ended without a failing check. A candidate the human deferred is no reason to withhold the merge: the PR carries what they approved and declined.

- **header:** `"Merge codify PR?"`
- **question:** `"PR #<N> is ready to merge. Merge it now, or leave it open for review?"`
- **options (this exact order):**
  1. `{ label: "Merge", description: "Squash-merge PR #<N> now and clean up the branch." }`
  2. `{ label: "Leave open", description: "Keep the PR open; you merge it after review." }`
- **Recommended:** mark `Merge` ` (Recommended)`, unless **Fix these first** below moves the recommendation.
- **Fix these first:** only in an interactive session, when the audit ran and its clean verdict's summary comment holds a row the rule in `wiki/concepts/PR Merge Workflow.md` (**Fix these first**) offers, add `Fix these first`, between `Merge` and `Leave open`, or first when it is Recommended, taking that section's description, recommendation and handling (`Merge` stands for its `Merge it`). After its fix commit and audit run, a clean run returns to **Watch the checks** on the new head and then asks this question again; a parked run asks that page's parked question (`#### Run it`).

**Leave open** → report the PR URL and stop.

**Merge, verify, clean up.** On a PR the merge hook bypasses, run the PR review per `.claude/skills/gaia/references/pr-review.md` before the merge; an audited PR takes none. Then run `gh pr merge <N> --squash --delete-branch --auto --match-head-commit <HEAD>` directly (`<HEAD>`: the pull request's full head sha, per `wiki/concepts/PR Merge Workflow.md` `## Post-merge verification before cleanup`), so a merge reached after the watch window closed with checks pending queues behind them rather than being refused by branch policy. Then run `bash .gaia/scripts/pr-wait-merge.sh --pr <N> --attempts 20` and follow the verdict arms in `wiki/concepts/PR Merge Workflow.md` `## Post-merge verification before cleanup`, with `<branch-name>` = `<CODIFY_BRANCH>`. Every arm but `CONFLICTING` ends the run; see `## Cost record (run end)`, which is written once, as the last thing printed. A stop before the wait that leaves the branch in place (a failing check, **Leave open**) names its worktree path under `RESOLVED_MODE=worktree` too, so a kept worktree never goes unreported.

If any `git` or `gh` command above exits non-zero, print the error and STOP. Do not retry, force-push, or amend; a rejected push is the engineer's call to resolve. (Run ends here; see `## Cost record (run end)`, passing `--pr` only if `gh pr create` already succeeded before the failure.)

## Cost record (run end)

Every path that ends a `/gaia-codify` run appends exactly one cost record, the run-ending paths above:

- The `gh_ok: false`, zero-candidate and leave-all-declined stops from the live candidate fetch.
- **Stop without changes** at the plan question.
- Publish's no-change stop (no approval, decline or suppression was recorded, or `git status --porcelain` came back empty).
- Publish's unsafe-repo-state stop.
- Publish's terminal outcomes, on an approval, decline-only or suppression-only run alike: `MERGED` after cleanup, a merge still queued when the wait's window closes, a "Leave open" the human chose, an audit that parked, a failing check, a pull request closed without merging, a merge wait that refused because it read nothing, or a non-zero-exit STOP on a `git` or `gh` command.

On the publish path the record is written once, at one of those outcomes, and its `Cost:` line is the last thing the run prints. Opening the PR is not a run end: the audit, the checks, and the merge question still follow it.

Apply the shared record recipe in `.claude/skills/gaia/references/cost-record.md` with `{{COMMAND}}` = `gaia-codify`.

## Guardrails

- Never `git add`, `git commit`, or `git push` while dispositions are collected and applied. The single end-of-run publish step (`## Publish the run's changes (end of run)`) is the only writer to git, and it merges only on the human's answer to its merge prompt, never automatically.
- This loop keys only on `finding_class` recurrence from the PR window.
- The `unclassified` signal is never a draftable candidate and is never auto-drafted: it carries no approve/decline/defer/redirect action and authors no artifact. It carries a suppression instead, on the terms `## Unclassified recurrence signal (seed-a-class-or-investigate)` states, including its lapse once its file is older than the tally window. The review snapshot spares the developer the nudge on the same trigger terms as every other candidate; the suppression removes the unclassified section from a review until the signal rises materially, so a review that has already seen it is not asked to re-litigate an unchanged cluster.
