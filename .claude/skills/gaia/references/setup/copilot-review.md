# Turn the Copilot review on or off

For a person who asks for it. The setting is `copilot_review` in the committed `.gaia/project.json`, so it holds for the whole team once the change is on the default branch. What it does: `.claude/skills/gaia/references/copilot-review.md`.

## Turn it on

1. Check the host. When `host` is not `github.com`, say `Copilot reviews need a repository on github.com.` and stop.

   ```bash
   .gaia/cli/gaia setup detect-remote --json
   ```

2. Write the setting. When it fails, show its error and stop: never write the key by hand.

   ```bash
   .gaia/cli/gaia setup write-copilot-review true
   ```

3. Read the repository's review level. Only some people may read it: when it fails, leave the sentences about the level out of step 5.

   ```bash
   gh api -H 'X-GitHub-Api-Version: 2026-03-10' 'repos/{owner}/{repo}/copilot/code-review/settings' --jq .review_effort.effective
   ```

4. Land the change as `.claude/skills/gaia/references/work-lifecycle.md` says.
5. Tell the person, in their language:

   > Claude asks Copilot for one review of each pull request before its first audit, once this change is merged. It needs a paid Copilot plan. GitHub charges each review to the person whose Claude asks for it, or to the organization that owns the repository.
   >
   > The repository's level is <level>. You change it on GitHub, in the repository's Settings, Copilot, Code review. A level in your own Copilot settings comes before it. [When <level> is not `lite`:] Lite is a good start and costs the least: about $0.25 a review, against about $1.50 at Balanced, GitHub's default.
   >
   > Leave "Review new pushes" off, in your own Copilot settings and in the repository's rulesets, or Copilot reviews and charges again after every push. Leave Copilot approvals off too, or its approval can count as a teammate's.

## Turn it off

```bash
.gaia/cli/gaia setup write-copilot-review false
```

Land the change the same way, and say `Claude no longer asks Copilot for reviews, once this change is merged.`
