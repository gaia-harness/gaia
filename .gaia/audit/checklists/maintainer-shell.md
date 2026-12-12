---
globs:
  - ".gaia/**/*.sh"
  - ".gaia/**/*.bats"
  - ".gaia/scripts/lib/*.awk"
  - ".gaia/tests/helpers/*.jq"
  - ".claude/hooks/**/*.sh"
  - ".github/**/*.sh"
  - ".github/**/*.bats"
  - ".githooks/**"
  - ".gaia/*.yml"
  - ".gaia/*.json"
  - ".gaia/vendor/*.json"
  - ".gaia/scripts/token-rates.json"
  - ".gaia/release-exclude"
  - ".gaia/retired-paths-allowlist.tsv"
  - ".gaia/toolchain-floors.tsv"
  - ".gaia/tests/vendor/**"
  - ".gaia/scripts/tests/fixtures/**/SHA256SUMS"
  - ".gaia/tests/hooks/fixtures/*.awk"
  - ".gaia/scripts/tests/fixtures/audit-quick-corpus.json"
  - ".github/audit/tests/fixtures/**/*.golden"
  - ".gaia/tests/fixtures/**/*.allowlist"
  - ".gaia/VERSION"
  - ".gaia/react-doctor-version"
  - ".claude/settings.json"
  - ".github/CODEOWNERS"
  - ".claude/agents/audit-refuter.md"
  - ".claude/agents/fitness-judge.md"
  - ".claude/gaia-fitness.json"
  - ".claude/hooks/lib/audit-member-protocol.md"
  - ".claude/rules/**"
  - ".claude/maintainers/**"
  - ".claude/doctrine/**"
audience: maintainer
---
For GAIA's framework shell, its bats suites, its configuration and its instruction files, also check for these defects, holding a security or fail-open one in GAIA machinery to the test in `wiki/concepts/Machinery Threat Model.md` `## The test`:

1. Framework shell runs on every adopter's machine under macOS bash 3.2 and BSD tools: hold it to the shell defects listed above when they are listed.
2. A new or split-out library, hook library or sourced file that a gate or enforcement list does not cover (`ENFORCEMENT_PATHS`, a guard's spelling list, a lint's glob), so the gate reports clean over code it never checks.
3. A hook or gate whose work grows with input-sized text (expansions, loops, a regex over a whole command) with no bound tied to the hook timeout, so a long input times it out and fails it open. In GAIA machinery (as the page's `## What counts as machinery` defines it) this counts only when the long input is a command Claude writes in ordinary work (a long commit message, a file list a skill builds), any command of a Claude that has read outside content, or outside content of any length (`wiki/concepts/Machinery Threat Model.md` `## Still adversarial`).
4. A write to a shared state file, ledger, marker or pull request body span that does not preserve content another writer or run owns.
5. A changed exit code, verdict line, function contract or sourced library API that an unchanged caller depends on.
6. A bats test that cannot fail for the case it names, including a deny case that exits at a prefilter before the branch it claims to pin.
7. A timing-sensitive test (a wall-clock bound, a ratio) that fails under the parallel load the verification runner or CI runs it in.
8. A declarative change that quietly loosens a gate: a `release-exclude` entry removed, a hook or deny dropped, a `CODEOWNERS` rule deleted, a config key renamed that its reader silently ignores.
9. An instruction-file edit (rule, agent, doctrine) that drops a check the machinery relies on, or states a gate behavior the code no longer has.
