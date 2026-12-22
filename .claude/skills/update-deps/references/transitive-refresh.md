### Transitive refresh instructions

It moves every transitive dependency to the newest version its parents' ranges allow. Run every `pnpm` command from the repository root, never with `-r`. Frozen names: `{FROZEN_NAMES}`. Baseline: `{BASELINE}`, the `<baseline>` below.

The orchestrating session runs steps 1 and 6, which change git state. The dispatched agent runs steps 2 to 5 only.

1. **Snapshot.** Run each as its own call:

   ```bash
   git stash create
   ```

   It prints a commit id that holds the uncommitted wave edits, and changes nothing. When it prints nothing, use the id from `git rev-parse HEAD`. That id is `<baseline>`.

   ```bash
   git cat-file -e <baseline>:pnpm-lock.yaml
   ```

   ```bash
   mkdir -p .gaia/local/cache/shared/update-deps-refresh
   ```

   ```bash
   pnpm -C apps/web ls --depth 0 --json | jq -e '.[0] | (.dependencies // {}) + (.devDependencies // {}) | map_values(.version)' > .gaia/local/cache/shared/update-deps-refresh/direct.json
   ```

   **If any of them exits non-zero or is refused, stop here:** dispatch no agent, change nothing, and report `Not run (snapshot failed: <reason>)`, the reason being the command and its first error line. Without a baseline, a revert would also throw away the wave edits. Never copy `pnpm-lock.yaml`: the project's settings refuse it.

2. **Refresh:**

   ```bash
   pnpm cache delete '*'
   pnpm -C apps/web update --no-save
   ```

   Run both, as written: without the first, a fresh release can be missed with no error. No `--latest`, no `--depth`, no `pnpm dedupe`, and no change to any setting to get a version through. If it fails, report `Revert needed (install error: <first error line>)` and stop.

3. **Check what it touched.**

   ```bash
   git diff --stat <baseline> -- package.json apps/web/package.json pnpm-workspace.yaml
   ```

   Any output: report `Revert needed (rewrote <file>)` and stop. Then run step 1's `pnpm -C apps/web ls` line again into `direct-after.json` in the same folder, and compare each frozen name. One that moved: report `Revert needed (moved frozen <name> (<from> -> <to>); pin it to an exact version in package.json to let the refresh run)` and stop.

4. **List what moved.** First, as its own call:

   ```bash
   git show <baseline>:pnpm-lock.yaml > .gaia/local/cache/shared/update-deps-refresh/lock-before.yaml
   ```

   Then:

   ```bash
   lock_keys() {
     awk '/^packages:/{p=1;next} /^[^ ]/{p=0} p && /^  [^ ]/{k=$0; sub(/^  /,"",k); sub(/:$/,"",k); gsub(/\047/,"",k); print k}' "$1" | sort -u
   }
   lock_keys .gaia/local/cache/shared/update-deps-refresh/lock-before.yaml > .gaia/local/cache/shared/update-deps-refresh/keys-before
   lock_keys pnpm-lock.yaml > .gaia/local/cache/shared/update-deps-refresh/keys-after
   { comm -23 .gaia/local/cache/shared/update-deps-refresh/keys-before .gaia/local/cache/shared/update-deps-refresh/keys-after | sed 's/^/- /'; comm -13 .gaia/local/cache/shared/update-deps-refresh/keys-before .gaia/local/cache/shared/update-deps-refresh/keys-after | sed 's/^/+ /'; } |
     awk '{ i=match($2, /.@[^@]*$/); n=substr($2,1,i); v=substr($2,i+2); if ($1=="-") from[n]=(n in from ? from[n] ", " : "") v; else to[n]=(n in to ? to[n] ", " : "") v; seen[n]=1 }
          END { for (n in seen) printf "%s\t%s\t%s\n", n, (n in from ? from[n] : "(new)"), (n in to ? to[n] : "(removed)") }' | sort
   ```

   Each row is package, from and to, with several versions separated by commas. No rows: report `Nothing moved` and stop.

5. **Quality gate** in `override-audit.md`. If it fails, report `Revert needed (quality gate failed: <step>)` and stop. Fix nothing.

6. **Revert** the whole refresh when the agent reports `Revert needed (<reason>)`, or ends with no outcome (reason `no agent outcome`). See `.claude/skills/update-deps/references/security.md` (3. Snapshots), **Revert**, with this `<baseline>`. The outcome is then `Reverted (<reason>)`.

The agent returns its outcome (`landed`, `Nothing moved` or `Revert needed (<reason>)`), the step 4 rows, and the quality gate's result. The orchestrating session then deletes `.gaia/local/cache/shared/update-deps-refresh`.
