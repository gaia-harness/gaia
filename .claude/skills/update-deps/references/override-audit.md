### Phase 0: Override audit

An `overrides:` key in `pnpm-workspace.yaml` settles a peer-dependency conflict or holds a security floor. A key is obsolete only when removing it brings back neither. Test each key you were given; with no list, test every key.

1. **Capture the baseline** with every override in place. Run `pnpm dedupe` first, so a later capture does not count what a first dedupe moves as new. If it fails, remove no key and report the audit as **Not run (install error)**. Carry both printed paths, and delete both files at the end:

   ```bash
   mktemp .gaia/local/cache/shared/.override-audit-baseline.XXXXXX
   ```

   ```bash
   mktemp .gaia/local/cache/shared/.override-audit-now.XXXXXX
   ```

   ```bash
   bash .gaia/scripts/override-audit-advisory-ids.sh <baseline file>
   ```

   A non-zero exit means the capture failed, which is not an empty result: remove no key, change nothing, and report the audit as **Not run (pnpm audit unavailable: <reason>)**.

   Then run the first check of `### Peer conflicts` below. When it fails, remove no key and report the audit as **Not run (peer check failed: <reason>)**.

2. **Test one key at a time:**
   1. Remove that key only.
   2. Run `pnpm dedupe`. If it fails, restore the key as **retained (install error)** and go to the next one.
   3. Look for a new conflict, as `### Peer conflicts` says. When the check fails, restore the key as **retained (peer check failed)**, run `pnpm dedupe` and go to the next one.
   4. Capture the advisory findings again, list the new ones (advisory id, installed version, path), and list the findings whose paths pnpm truncated:

      ```bash
      bash .gaia/scripts/override-audit-advisory-ids.sh <now file>
      ```

      ```bash
      LC_ALL=C comm -13 <baseline file> <now file>
      ```

      ```bash
      grep '^truncated' <now file>
      ```

      Skip a `truncated` line in the `comm` output: the `grep` reads those. A `grep` that prints nothing and exits 1 means no finding is truncated.

      When the capture fails, compare nothing: restore the key, run `pnpm dedupe` and end the loop. This key and every key not yet tested are **retained (pnpm audit unavailable: <reason>)**. Keys already decided keep their verdict.
   5. A new peer conflict, or a new finding of any severity: restore the key as **retained**, naming the test that failed and, for each new finding, that line's own advisory id, package (the last name in its path), installed version and path. An id you were given with the key only says why the floor was added: name it as that, never with a new line's path. Any `truncated` line, whichever package it names: restore the key as **retained (paths truncated: they could not be compared in full)**, even with nothing new. When a new peer conflict or a new finding applies too, report it as above and add that paths were truncated. None of these: leave it out, as **removed**.

3. **Check the lockfile.** Its top-level `overrides:` block must list exactly the keys in `pnpm-workspace.yaml`. If not, run `pnpm dedupe` and then the quality gate. A lockfile diff wider than the key you tested is normal.

### Peer conflicts

`pnpm peers check` lists them and exits 1 when there are any. An error with no list means that the check failed, not that there are none: in a wave, go on with the next step, and say with the quality gate's result that peer conflicts were not checked.

A project can carry a conflict from before the run. So run the check right before the first install or removal as well as after each one, and act only on a new conflict: one whose workspace member, peer and wanting package are not together in that first list. A different version number alone does not make it new.

### Quality gate

Run all five, from the root:

```bash
pnpm typecheck
pnpm lint
pnpm test:ci
pnpm pw
pnpm build
```
