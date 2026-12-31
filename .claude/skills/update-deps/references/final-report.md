## Phase 7: Final report

Contents: Phase 7: Final report.

Audit the final tree first, in every run. It decides what is resolved, still open and introduced; the opening payload only adds EPSS, scope, relationship and alert numbers. It reverts nothing and fails nothing. Run each as its own call:

```bash
pnpm audit --json > .gaia/local/cache/shared/update-deps-final-audit.json 2> .gaia/local/cache/shared/update-deps-final-audit-err.txt || true
```

```bash
jq -r '.advisories // {} | .[] | [(.github_advisory_id // ("pnpm:" + (.id | tostring))), .id, .module_name, .severity, (.findings | map(.version) | unique | join(", ")), .patched_versions, (.findings | map(.paths[]) | unique | first), (.findings | map(.paths | length) | add)] | @tsv' .gaia/local/cache/shared/update-deps-final-audit.json
```

Each row is key, pnpm id, package, severity, installed, patched, chain and path count. No row is a clean audit only when this prints `true`:

```bash
jq '.advisories | type == "object"' .gaia/local/cache/shared/update-deps-final-audit.json
```

Otherwise `pnpm audit` did not answer: the source line is `Source: Not run (<reason>)`, from `.error.message` or the first line of the error file, and each resolution this run applied is listed as `unverified`. Delete both files after the report.

Build the report from the agents' reports, the user's decisions, the results of Phases 5b and 5c, and this audit. A section with nothing in it says `None`, unless its row below says to leave it out.

| Section | What goes in it |
|---|---|
| **Updated packages** | What the waves updated. Then one line per difference `references/worktree.md` `## Compare the plan with the worktree` kept, with both versions |
| **Breaking changes applied** | The code edits the Wave A fix agent and the Wave B agents report |
| **Sub-dependency updates** | One row per package moved, or `Nothing moved`, `Declined in preview`, `Not run (--scope)`, `Not run (--security)`, `Not run (snapshot failed: <reason>)`, or `Reverted (<reason>)` with the rows that would have moved |
| **Overrides audited** | The verdicts of Phases 0 and 6. `Not run (refresh-only, tree unchanged)` when a refresh-only run skipped Phase 6, or `Not run (snapshot failed: <reason>)` for a phase whose snapshot failed. A `Not run` note an audit's reply gave goes here as written |
| **Security** | Below. On every exit path |
| **Skipped packages** | Only packages tried and reverted in this run. Not the ones the release-age window or the ESLint cap left out. When unsure, list it |
| **Snoozed (deferred this run)** | The groups the user skipped, with the version and when it comes back. Leave it out when there are none |
| **Quality gate** | The results as the agents gave them |
| **Global tools** | Rows whose status is not `current`, with the action taken. On every exit path. Leave it out when there are none |

<!-- gaia:maintainer-only:start -->
**Vendored skills**, only when the result is not `current`: `playwright-cli`, the marker's version, the latest, and `re-vendored`, `verify failed (<path>)` or `unknown`.
<!-- gaia:maintainer-only:end -->

**Security** always has its source line and all three tables. The source is `Source: pnpm audit, enriched by Dependabot alerts`, or `Source: pnpm audit. Dependabot alerts: Not run (<reasonText>)` when alerts could not be read.

- **Resolved**: an opening advisory that is gone from the final audit. The method is `in-range refresh`, `chain-head bump (<pkg> <from> → <to>)`, `chain-head major (<group>)` or `override (<key>: <value>)`. Add `(on this branch, pending merge)` when its alert is still open.
- **Accepted**: dismissed in this run (its reason) or before it (its GHSA is in `dismissedGhsas`), `baseline entry proposed`, or `baseline entry` for a pnpm id in `.gaia/local/dep-audit-baseline.json` when alerts could not be read.
- **Still open**: every other row of the final audit, of any severity, with the reason from the security plan or Phase 5c. Add `introduced by this run` when its key is not one of the opening advisory keys.

```
## Migration Report

### Updated packages
| Group | Package | From | To | Type |
| --- | --- | --- | --- | --- |

### Breaking changes applied
- [group] description

### Sub-dependency updates
| Package | From | To |
| --- | --- | --- |

### Overrides audited
- Removed: <key>, <reason>
- Retained: <key>, <reason>

### Security
Source: pnpm audit, enriched by Dependabot alerts

Resolved
| Package | Advisory | Method | Installed now |
| --- | --- | --- | --- |

Accepted
| Package | Advisory | Reason |
| --- | --- | --- |

Still open
| Package | Advisory | Severity | Installed | First patched | Held back by | Reason |
| --- | --- | --- | --- | --- | --- | --- |

### Skipped packages
| Package | Reason |
| --- | --- |

### Snoozed (deferred this run)
| Group | Snoozed at version | Resurfaces |
| --- | --- | --- |

### Quality gate
| Step | Result |
| --- | --- |

### Global tools
| Tool | Status | Installed | Latest | Action |
| --- | --- | --- | --- | --- |
```

**After the report, update the statusline's security count**, in a run that read alerts, on what the command counts and never from the tables:

```bash
.gaia/cli/gaia update-deps advisories --emit .gaia/local/cache/shared/update-deps-advisories-count.json --count-only
```

```bash
jq -r '[.source, (.count | tostring), (.reasons | join(","))] | @tsv' .gaia/local/cache/shared/update-deps-advisories-count.json
```

When its source is `dependabot` or `pnpm-audit`:

```bash
.gaia/cli/gaia update-deps write-security-cache --count <count> --source <source>
```

Add `--reason <reasons>` when there are any. On `unavailable`, write nothing. Never edit the cache's security fields by hand. Then delete `.gaia/local/cache/shared/update-deps-advisories-count.json`.
