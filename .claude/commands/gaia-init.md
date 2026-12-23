---
name: gaia-init
description: Initializes a new project from the GAIA harness. Renames, strips GAIA branding, configures i18n, installs the React Doctor skill, then continues into /setup-gaia in the same session.
disable-model-invocation: true
---

Turn this fresh GAIA template into the user's project, then continue into `/setup-gaia` in this session.

Contents: Questions; Step 0: pnpm; Step 1: Install; Step 2: User input; Step 3: Init CLI; Step 4: Locale scaffolding; Step 5: CODEOWNERS; Step 6: Verify the build; Step 7: Project settings; Step 9: Finalize; Step 10: Continue into /setup-gaia; On failure: resume.

Talk to the user in the language they have been typing in, questions and options included. Files stay in English.

## Questions

**Ask this first**, before Step 0, with `AskUserQuestion` (header `Setup mode`):

> How do you want to handle the setup questions?
>
> - **Interactive** (Recommended). GAIA asks its setup questions and waits for your answer on the consequential ones.
> - **Automatic.** GAIA selects the recommended default for every one of its own setup questions, without stopping to ask. It shows you the full list of chosen defaults first, and you can change anything afterward. The GitHub connect question that follows is still asked.

**No answer.** A note that the user may be away, and to use your best judgment, does not apply here. Ask the question again and wait, whatever happened to the question before it, and never say the user is away. The one exception is TanStack Query: ask again once, then take `No` and say so.

**The GitHub handle is never guessed.** It is one the user typed, or the login this prints:

```bash
command -v gh >/dev/null 2>&1 && gh api user --jq .login 2>/dev/null
```

Never take it from `git config` or a URL. The placeholder `REPLACE-WITH-YOUR-GITHUB-HANDLE` stands in only when the user picks `Set it later`, or when Automatic mode finds no login.

### Automatic mode

Read the folder name (Step 2) and the handle, show this table with the bracketed values filled in, then go on with these values and ask nothing. A pnpm update (Step 0) counts as agreed.

> **Automatic mode. Applying these defaults:**
>
> | Setting                   | Value                                                                                   | Reversible?                                                |
> | ------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
> | Primary language          | {detected language, e.g. English (en)}                                                  | Costly, re-run i18n                                        |
> | Additional languages      | None, i18n scaffolding kept                                                             | Yes, fully                                                 |
> | Project title             | {title-cased folder name}                                                               | Yes, re-run rename                                         |
> | Slug                      | {slug from the folder name, or `app`}                                                   | Yes, re-run rename                                         |
> | CODEOWNERS handle         | {gh-detected handle when available, else `REPLACE-WITH-YOUR-GITHUB-HANDLE` placeholder} | Placeholder: `/setup-gaia` sets it before the first push. Detected handle: none |
> | TanStack Query            | No                                                                                      | Yes, rerun `gaia init configure-data-layer --query true`   |
> | Sandbox recommendation    | Not recommended (GAIA's default, never asked)                                           | Yes, `/setup-gaia --reconfigure`                           |
> | Team git isolation policy | Always use worktrees (GAIA's default, never asked)                                      | Yes, `/setup-gaia --reconfigure`                           |

## Step 0: Ensure pnpm is available (and new enough)

Read `.claude/skills/gaia/references/toolchain.md` and follow its `## pnpm`. When its update question gets no answer, ask it again and wait: only a no stops. A stop there ends `/gaia-init`; nothing has changed yet.

## Step 1: Install dependencies

A failure in the first or second command stops `/gaia-init`. Say "Installing dependencies, this may take a minute…":

```bash
pnpm install --config.confirm-modules-purge=false
```

Say "Installing Chromium for the browser tests…" and run `pnpm -C apps/web exec playwright install chromium`. When it fails, or when a browser launch on Linux later reports missing dependencies (Step 6 is the first), follow `toolchain.md`'s `## Chromium`, and stop until it is fixed.

Say "Installing the React Doctor skill…" and run `bash .gaia/scripts/install-react-doctor.sh`, before you read any file under `apps/web/`: this session sees only the skills that are there at that first read. When it fails, show the error as a warning and continue.

## Step 2: Gather user input (in the user's language)

```bash
basename "$(git rev-parse --show-toplevel)"
```

The default title is the folder name with hyphens and underscores as spaces, in title case (`my-cool-app` is `My Cool App`).

The tool adds Other to every question by itself: never add an option for it.

### Q1, Primary app language (asked alone)

`AskUserQuestion`, header `UI language`:

> What should be the primary language for this app's UI?
>
> - {detected user language} (Recommended): what you've been typing in.
> - {second language}

`{second language}` is never the first one again:

- Detected language is not English: English.
- Detected language is English: the system's language when it is not English, else Spanish. Empty, `C`, `POSIX` and `en` count as English:

```bash
locale_code="${LC_ALL:-${LC_MESSAGES:-$LANG}}"
[ -z "$locale_code" ] && command -v defaults >/dev/null 2>&1 && locale_code="$(defaults read -g AppleLocale 2>/dev/null)"
printf '%s\n' "${locale_code%%[_.@-]*}"
```

Take a typed answer in any form (`Polish`, `pl`, `polski`), and ask again only when you cannot tell which language it is. Confirm it (header `Language`): `Primary language: French (fr). Look right?`, `Looks right (Recommended)` / `Change it`. The result is `{primary}`.

### Q2, Additional languages + i18n scaffolding (asked alone)

`AskUserQuestion`, header `Languages`:

> Primary language is {primary}. Any additional languages?
>
> - {primary} only, keep i18n scaffolding (Recommended): no additional languages; scaffolding stays wired so you can localize later with no rework.
> - Add more languages now: add locales on top of {primary} during init. You can also ask Claude to add languages later if you'd rather skip this for now.
> - {primary} only, remove i18n entirely: no additional languages, remove i18n. Smaller bundle, less infra, but a long teardown now, and hard to reverse (you'd rebuild scaffolding and re-wrap every string by hand). Only do this if you're confident the app will remain single-language.

On "Add more languages now", ask in plain text, since the answer is a free list:

> Which languages? List them however you like, names or codes, in English or their own script, separated by commas (e.g. `fr, german, 日本語`).

Drop repeats and `{primary}`, then confirm (header `Locales`): `Adding: German (de), Japanese (ja), Spanish (es). Look right?`, `Looks right (Recommended)` / `Change it`.

- `LOCALES`: the ISO 639-1 code of `{primary}`, then the added ones.
- `STRIP_I18N`: `true` only when the user chose to remove i18n entirely, otherwise `false`.

### Q3–Q5, Project identity (one AskUserQuestion; the slug is derived)

Ask Q3 and Q4 in one call.

**Q3, GitHub username for CODEOWNERS.** Header `CODEOWNERS`. With no detected login, leave it out of the call and ask for the handle in plain text, since a handle is free text.

- `@{handle} (Recommended)`, described as `your authenticated GitHub login`.
- `Set it later`: writes the placeholder.

**Q4, Project title.** Header `Title`.

- `{title-cased folder name} (Recommended)`, described as `slug {the slug it derives}`.
- `{folder name as-is}`, described the same way. When the two are equal, offer the folder name in lower case.

**Q5, kebab-case slug (derived, not asked).** The title in lower case, each run of characters other than `a-z` and `0-9` as one hyphen, none at either end. When nothing is left, ask for a slug in plain text until it is valid kebab-case; Automatic mode takes `app`. A typed `Title / slug` sets both; ask again when that slug is not valid.

### Q6, TanStack Query (asked alone)

`AskUserQuestion`, header `Data layer`. `QUERY` is `false` for No, `true` for Yes:

> Add TanStack Query for client-owned data?
>
> - No (Recommended): route loaders own the data; nothing extra is installed.
> - Yes: pins TanStack Query and wires its provider and Storybook decorator. You can also add it later with `gaia init configure-data-layer --query true`.

## Step 3: Run the init CLI

One after another. When one fails, show its error as printed and follow `## On failure: resume`:

```bash
.gaia/cli/gaia init strip-branding --title "<Project Title>"
.gaia/cli/gaia init configure-i18n --locales "<comma-separated locale list>" --strip <STRIP_I18N>
.gaia/cli/gaia init configure-data-layer --query <QUERY>
.gaia/cli/gaia init rename --title "<Project Title>" --kebab "<kebab-slug>"
.gaia/cli/gaia init wire-statusline
```

`configure-data-layer` prints a `next` list: run each command in it before `rename`.

## Step 4: Locale-specific scaffolding (when not stripping i18n)

If `STRIP_I18N == true`, read `apps/web/.claude/instructions/remove-i18n.md` and execute every step. Stop on any failure.

Otherwise, when `LOCALES` holds any locale other than `en`, read `apps/web/.claude/instructions/add-locale.md`, then:

1. For each locale in `LOCALES` that is not `en`, fill in its variables and execute Steps 1 to 7.
2. After the last locale, re-run Step 3's `configure-i18n` line with the same arguments: it drops the template's `en` when the user did not pick it.
3. Run Step 8 (verify) once, then print Step 9's summary line for each locale.

Stop on any failure.

## Step 5: Create CODEOWNERS

With the handle from Q3, no leading `@`, or the placeholder:

```bash
printf '* @%s\n' "<github-username>" > .github/CODEOWNERS
```

## Step 6: Verify the build

```bash
pnpm typecheck && pnpm lint && pnpm test:ci && pnpm build
```

Fix any issues before moving on.

## Step 7: Project settings

Ask nothing. Run it on a resumed run too. When it fails, show its error as printed and follow `## On failure: resume`:

```bash
.gaia/cli/gaia init write-project-config --sandbox-recommended false &&
  .gaia/cli/gaia setup record sandbox-recommendation declined &&
  .gaia/cli/gaia setup record isolation-policy applied
```

## Step 9: Finalize

Create the app's `.env`, which the Quality Gate needs. Never copy it yourself: the `.env` deny refuses that. When it fails, show the error and stop:

```bash
.gaia/cli/gaia setup bootstrap-env
```

Read `wiki/decisions/Quality Gate.md` and run every step of it, whatever its skip check says: nothing is staged yet. When a step cannot pass, stop here and say what blocks it. Once that is fixed, continue from this gate.

Then, in a call of its own:

```bash
mkdir -p .gaia/local && touch .gaia/local/setup-running
```

This deletes this command file; the rest of it still applies:

```bash
.gaia/cli/gaia init finalize
```

### Commit the init output

A hook refuses a commit on the default branch unless this file exists before the call. First, in a call of its own: `mkdir -p .gaia/local && touch .gaia/local/setup-in-progress`

Then, in a second call, whose last line turns the hook back on:

```bash
git add -A && git commit -m "chore: initialize project with /gaia-init" && echo COMMITTED || echo COMMIT_FAILED
rm -f .gaia/local/setup-in-progress
```

On `COMMIT_FAILED`, show the error. Never use `--no-verify`.

## Step 10: Continue into /setup-gaia

### Send the adoption ping

`$MODE` is `interactive` or `automatic`. `$I18N_COUNT` is the number of locales in `LOCALES`, or `0` when `STRIP_I18N` is `true`. Whatever it returns, continue:

```bash
.gaia/cli/gaia ping --event init --mode "$MODE" --i18n "$I18N_COUNT" || true
```

### Stop on an uncommitted init

After `COMMIT_FAILED`, once the ping is sent, run this, print the warning and end here, without `/setup-gaia`:

```bash
rm -f .gaia/local/setup-running
```

```
⚠ Required: the init changes are not committed. Review them with `git status`, commit them on your default branch, then run `/setup-gaia`.
```

### CODEOWNERS follow-up

When `.github/CODEOWNERS` holds the placeholder, print:

```
⚠ `.github/CODEOWNERS` has a placeholder owner. `/setup-gaia` offers to set your GitHub handle before its first push.
```

### Hand off to /setup-gaia

Print this:

> <Project Title> is configured. Setup is now running: GAIA continues with /setup-gaia in this session. After your first push, `/setup-gaia` registers the `GAIA-Audit` required check. The statusline shows /update-deps when packages are outdated or have security advisories; run it when you are ready.

From here `/setup-gaia`'s own rules hold and this file's no longer do. Automatic mode covered init's questions only, so setup asks its own, the GitHub connect question always. A halt there tells the user to re-run `/setup-gaia`.

Read `.claude/commands/setup-gaia.md` now, the whole file, and run it from its `## Pre-flight: Worktree check` to its end, with `RECONFIGURE` empty.

## On failure: resume

For a `gaia init` step that fails, before the handoff:

1. Name the cause from its error. When you can fix it within the project, do that and go to 3.
2. Otherwise say what the user has to change, and ask (header `Init failed`): `Fixed, resume (Recommended)` / `Stop here`. On `Stop here`, end the run, and say that asking Claude to resume `/gaia-init` later continues from the failed step.
3. Run the failed command again with its flags. When it fails again, go back to 1. When it passes, the run continues with the remaining steps through Step 10.

`.gaia/init-state.json` lists the steps already complete. Never run `gaia init resume`: it lacks a failed step's flags, and it finalizes without the Quality Gate.
