# Turn the Copilot review on or off

For a person who asks for it. The setting is `copilot_review` in the committed `.gaia/project.json`: it holds on the branch that carries it at once, and for the whole team once that branch is merged. What it does: `.claude/skills/gaia/references/copilot-review.md`.

When `jq .copilot_review .gaia/project.json` shows that it already is as asked (`null` is off), say so and stop.

## Turn it on

1. Check the host. When `host` is not `github.com`, say `Copilot reviews need a repository on github.com.` and stop.

   ```bash
   .gaia/cli/gaia setup detect-remote --json
   ```

2. Read the repository's review level. Only some people may read it: when it fails, leave `The repository's level is <level>.` out of step 3 and keep the rest.

   ```bash
   gh api -H 'X-GitHub-Api-Version: 2026-03-10' 'repos/{owner}/{repo}/copilot/code-review/settings' --jq .review_effort.effective
   ```

3. Tell the person, in their language, before you change anything:

   > Claude will ask Copilot for one review of each pull request before its first audit: from this change on, and for your whole team once it is merged. It needs a paid Copilot plan. GitHub charges each review to the person whose Claude asks for it, or to the organization that owns the repository.
   >
   > The repository's level is <level>. You change it on GitHub, in the repository's Settings, Copilot, Code review. A level in your own Copilot settings comes before it. [Unless <level> is `lite`:] Lite is a good start and costs the least: about $0.25 a review, against about $1.50 at Balanced, GitHub's default.
   >
   > Leave "Review new pushes" off, in your own Copilot settings and in the repository's rulesets, or Copilot reviews and charges again after every push. Leave Copilot approvals off too, or its approval can count as a teammate's.

4. Follow `.claude/skills/gaia/references/work-lifecycle.md`. In the checkout its step 4 leaves you in, write the setting. When that fails, show its error, release the checkout by `.claude/skills/gaia/references/isolation.md` `## Releasing an isolation that holds nothing`, and stop: never write the key by hand.

   ```bash
   .gaia/cli/gaia setup write-copilot-review true
   ```

## Turn it off

Do step 4 with `false`. Then say `Claude no longer asks Copilot for reviews, for your whole team once this change is merged.`
