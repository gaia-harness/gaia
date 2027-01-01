---
name: distribution-vet
description: Maintainer-only. Classifies every file that would newly ship to adopters against the written distribution-boundary categories, withholds by default when none matches cleanly, and asks the maintainer to confirm every file that would ship and to settle any the categories leave open, so the release CLI can produce a manifest.
disable-model-invocation: true
---

# /distribution-vet

Maintainer-only. Thin orchestrator over `.gaia/cli/gaia-maintainer`, which owns every deterministic step. This command supplies the one thing the CLI cannot: a classification of each newly-shipping file against the written distribution boundary, and a maintainer's answer on every ship and on the few the taxonomy does not settle.

Contents: Step 1. Find the unanswered files; Step 2. Decide which path applies; Step 3. Classify against the categories, then ask only what needs asking; Step 4. Apply every answer in one call; What this command never does.

`.gaia/release-exclude` is the distribution boundary: a file ships to adopters if and only if git tracks it and no line in that file masks it. `.gaia/manifest.json` is the update policy `/update-gaia` consumes, and incidentally the ledger of which shipping files a maintainer has acknowledged. A file that git tracks, that no exclude line masks, and that the manifest does not yet list is "unanswered": it would ship, but nobody has said so on purpose.

## Step 1. Find the unanswered files

```bash
.gaia/cli/gaia-maintainer release manifest --check --json
```

`--check` is read-only. It exits non-zero whenever it finds any of five conditions. That is not a failure, only the normal signal that something needs attention: capture stdout and parse it as JSON whatever the exit code. The payload shape is:

```json
{"missing": [{"expected": "owned", "file": ".gaia/statusline/example.sh"}], "extra": [], "drift": [], "regionDrift": []}
```

`missing` is an array of objects, not of path strings: the path lives in `.file`, and `.expected` is the update class the classifier would assign. Extract paths with:

```bash
jq -r '.missing[].file'
```

`missing` is not "everything that ships." The paths in `ADOPTER_OWNED_SENTINELS` (`.gaia/cli/src/release/manifest.ts`) are permanent adopter-owned fixtures that ship with baseline content but are never classified, so they never enter `missing` and this command never asks about them. The same holds for `SCAFFOLD_ONLY_PATHS` (`.gaia/cli/src/wiki/dead-paths.ts`), files that ship for a new project's first run only. That is correct, not a gap.

## Step 2. Decide which path applies

- **Nothing outstanding.** `missing` is empty and the other four conditions (`extra`, `drift`, `regionDrift`, `versionDrift`) are all empty: report that the boundary is current, write nothing, regenerate nothing, and stop. Regenerating here would rewrite the manifest's timestamp for no reason. `git status --porcelain` for `.gaia/manifest.json` and `.gaia/release-exclude` must stay empty.
- **Bookkeeping only.** `missing` is empty but at least one of the other four conditions is not: this is accounting drift, not a boundary question, nobody needs to decide whether a file ships. Name the condition(s) that fired and list their entries, then ask the maintainer via `AskUserQuestion` whether to regenerate now to absorb them. Do not regenerate unprompted.
- **Files await an answer.** `missing` is non-empty: continue to Step 3.

## Step 3. Classify against the categories, then ask only what needs asking

`.gaia/release-exclude` carries numbered categories, each with a rationale paragraph, and is the single authoritative list of what stays maintainer-only. Most of `missing` is already answered there: category 3 settles a shipped script's verification rig in one line, category 4 settles everything under `.gaia/cli/src/`, category 1 settles the `/gaia-*` command split and names the adopter-useful exceptions.

So classify first and ask second: match each file against the written taxonomy and say which entry it matched and why, so a wrong decision surfaces as a wrong **citation** a reader can check against the category's own text.

### 3a. Classify every path

Read the categories out of `.gaia/release-exclude`: the number, the title, and the rationale paragraph under each header. The rationale is what a path is matched against; the title alone is not enough to match on.

Then record three things for each path in `missing`:

- the **decision**, ship or withhold;
- the **category** it matched, by number, or `none`;
- a **one-line reason** naming what in that category's rationale the path satisfies.

Match on the rationale a category states, never on the shape of a path's neighbours. "Its siblings are excluded" is a guess that looks like a match.

The categories are **exclusion** categories, so a match is a withhold and a ship has to come from somewhere else. Three arms, and every path takes exactly one:

- A category's rationale **covers** the path: **withhold**, citing that category.
- A category's rationale **exempts** the path: **ship**, citing that category and the clause that exempts it. Several categories carry such a clause, and it is written inside the rationale rather than beside the paths: a `DOES ship` note, or an "adopters receive only" sentence that names what the exclusion spares. Category 1's "Other `/gaia-*` commands (plan, cleanse) are adopter-useful and must NOT be added here" is the worked case. Read a category's whole rationale for such a clause before taking the first arm; a category that excludes a directory often ships something inside it.
- **No rationale reaches the path in either direction**: record `none`, and send it to 3b's first class, the genuinely novel one.

**A path in that third arm is recorded as a withhold**, and surfaced in 3b. It is never shipped on a silent default. The asymmetry is the whole reason:

- A wrong **ship** is corrected by an upstream deletion, and the Update Workflow backs up and deletes the file where the adopter never edited it and asks the adopter where they did. One more change on every adopter's next update, forever after it is noticed.
- A wrong **withhold** costs nothing. Ship it next release; it lands as an ordinary addition.

**Supply the classification, never the answer.** The withhold default settles the classification only: a file whose question goes unanswered stays unanswered, and Step 4 cannot proceed for it. Every file gets a citation and a reason from this command; every answer comes from the maintainer, so state no answer the maintainer has not given.

### 3b. Ask about three classes only

Ask the maintainer about these, and about nothing else:

1. **No category matched.** One question per file. This is the genuinely novel case, and the human gate belongs here.
2. **Two categories were close.** One question per file, naming both. Ask only when they point in different directions or rest on different rationales; two categories that withhold the same file for the same reason is not a question.
3. **Every ship.** Ships are the irreversible direction, so each is confirmed. Group them by shared rationale, one question per group, every file in the group named in the body.

A withhold that matched a category cleanly is not asked about. Its category and reason are recorded, and Step 4 lands them in `.gaia/release-exclude` where the diff carries them. This is what turns a forty-question pass into a handful of real ones, which is a thing a human can actually review.

When a maintainer answers "keep internal" for a file that matched **no** category, the CLI still needs a category number and rejects one that names no numbered category, so ask a follow-up `AskUserQuestion` (header `Category`) offering the numbered categories: at most 4 options, any further category named in the question text so the maintainer can type it through Other, and no option marked `(Recommended)`, per 3c. If none of the numbered categories fits, the file stays unanswered: extending the taxonomy is a separate, deliberate edit to `.gaia/release-exclude` and this command does not make it.

### 3c. How every question is written

**Option order is fixed here, once, rather than chosen per question.** `AskUserQuestion`'s own contract assigns meaning to the first position: a recommended option goes first and carries `(Recommended)`. Order alone can recommend: a consistently-first "ship" reads as advice even with no label. So, in every ship-or-keep question (header `Ship or keep`):

- `Keep internal` is always the first option.
- `Ship to adopters` is always the second.

It leads because it is the reversible direction, which is a standing property of the two answers and not a judgment about any one file. Never append `(Recommended)` to either label, and state in the body of every question: *Neither option is recommended; the order is the same in every question this command asks.*

**Write the question in plain language.** The questions that survive 3b are the ones where the maintainer's judgment is actually needed, so they have to be answerable by someone who does not hold the repo's internals in their head. State the consequence for a real adopter, not the file's classification metadata.

Stop writing this:

> `.gaia/scripts/check-hook-scope-manifest.sh`: Check D, hook state-root conformance (INV-5). Siblings under `.gaia/scripts/` are mixed: 53 of 93 appear in `.gaia/manifest.json`. Ship (manifest entry, class `owned`) or withhold (category N)?

Write this:

> **`check-hook-scope-manifest.sh`** checks that every hook in `.claude/hooks/` reaches `.gaia/local` only through a resolved root, never a bare literal.
>
> **Keep it internal:** adopters never see it, and nothing in their project checks this.
> **Ship it:** adopters who add their own hook get a script that catches a hook building a `.gaia/local` path from a bare literal.

The rules:

- Lead with what the file does, in one sentence, carrying no internal identifiers: no check letters, no invariant numbers, no classifier class names, no category numbers.
- Say what an adopter gains or loses each way. That is the thing being decided.
- Name files by basename in the prose; keep the full path available, out of the sentence.
- Option labels are plain: `Keep internal` and `Ship to adopters`, never `withhold` and `ship`.
- Mention a category only when the maintainer needs it to answer, and then say what it means rather than citing its number alone.

### 3d. Record every decision, ship as well as withhold

A withhold's citation is durable already: Step 4's CLI writes its `--category` and `--reason` into `.gaia/release-exclude` as the comment above the path.

A ship has nowhere to go. `--ship <path>` carries no category and no reason, a manifest entry holds neither, and Step 4's CLI contract does not change. So record the ship side in the **body of the manifest-answer commit**, one line per shipped path:

```
ship <path> | considered category <N>, or none | <one-line reason it ships>
```

Step 4 makes that commit, out of the writes the CLI has just produced, so both halves of the decision set land together and one `git show` prints every ship line beside the `.gaia/release-exclude` diff holding every withhold's category and reason.

## Step 4. Apply every answer in one call

Once every path in `missing` has an answer, hand the whole set to the CLI in a single invocation:

```bash
.gaia/cli/gaia-maintainer release manifest \
  --ship <path> \
  --ship <path> \
  --withhold <path> --category <N> --reason "<one-line reason>"
```

`--ship <path>` repeats for each shipped answer. `--withhold <path>` opens a record that must be immediately closed by exactly one `--category <N>` and exactly one `--reason <text>` before the next `--withhold` or the end of the command. In the bookkeeping-only branch of Step 2, once the maintainer agreed to regenerate, call the same command with no `--ship` / `--withhold` flags at all.

A re-audit of the ledger can reverse an earlier ship: a file that already ships, and that the maintainer answered "Keep internal" for, is withdrawn with `--withdraw <path> --category <N> --reason "<one-line reason>"`, closed the same way as a `--withhold`. `--withdraw` accepts only a path the committed manifest lists, and `--withhold` still accepts only a path in `missing`, so neither can stand in for the other. The CLI writes a withdrawal into `.gaia/release-exclude` exactly as it writes a withhold, and on their next `/update-gaia` every adopter who has the file has it backed up and deleted, or is asked first when they edited it. A "Keep internal" with no fitting category is not withdrawn; it stays shipped and becomes its own issue to extend the categories.

The CLI snapshots the unanswered set once, validates the whole answer set against that snapshot, and only then writes: it appends the withheld entries to `.gaia/release-exclude` itself and regenerates the manifest. If it exits non-zero, surface its stderr verbatim and stop, do not retry with a different flag shape, and do not work around it by any other means.

The CLI is the sole writer of `.gaia/release-exclude`: never write, edit or redirect into it from this command. The CLI's answer machinery is the only place the literal-path rule is enforced and under test.

Commit what the CLI wrote, `.gaia/manifest.json` plus any `.gaia/release-exclude` change, as the **manifest-answer commit**, with the subject `chore(manifest): answer distribution for <what ships>` (lowercase, so the `commit-msg` hook's commitlint accepts it) and one ship line per shipped path in its body in the format 3d gives. Land it before running the PR's pre-merge audit (`gaia audit run`), not after.

## What this command never does

- **Never take the CLI's undecided escape hatch.** That flag waives the answer requirement entirely and exists for the release path, where relitigating what a file is for is out of scope on release day. This command exists precisely to not take it.
- **Never regenerate through the command that cuts a release.** That command carries the escape hatch above by design; routing through it here is the same violation as using it directly.
- **Never mutate the git index or the ignore file to change what the CLI sees.** The unanswered set comes from what git already tracks; changing that set to make the accounting trivially satisfiable defeats the point of asking.
- **Never use a manifest-write bypass marker.** This command needs none; the CLI's own gate is what stands between an unanswered file and a produced manifest, and nothing here should route around it.
