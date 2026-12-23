# Sandbox decision

`setup-gaia.md` Phase 2 names the one part to run, and Phase 6 runs `## Turn it on`. The marker `.gaia/local/sandbox.json` holds this machine's answer; the `sandbox` record only says that one was made.

Contents: The decision; The admin's answer sets the team recommendation; Turn it on; Default off; Record a settled decision.

## The decision

```bash
.gaia/cli/gaia sandbox detect --json
```

- **`unsupported`**: do not enable. Say the sandbox is unavailable on this machine, with `reason`, and that WSL2 has it. Then, with no question:

  ```bash
  .gaia/cli/gaia sandbox record --outcome incapable --capability unsupported
  .gaia/cli/gaia setup record sandbox not-applicable
  ```

- **`needs-deps`**: do not enable. Print `installCommand` and the Fedora form in `reason`, and say the sandbox stays off until they are installed and `/setup-gaia` runs again. Then, with no question:

  ```bash
  .gaia/cli/gaia sandbox record --outcome incapable --capability needs-deps
  .gaia/cli/gaia setup record sandbox not-applicable
  ```

- **`ready`**: ask once, below. Never enable it without a yes.

Ask with `AskUserQuestion`. When `.gaia/project.json` holds `"sandbox_recommended": true`, `Enable the sandbox` comes first and is the recommended option; otherwise `Don't enable` is:

> Enable Claude Code's OS-level Bash sandbox on this machine? It sandboxes Bash commands and their child processes, but it can break local tools: `docker`, `gh`, `terraform`, and other commands that need network or host access may fail or need allowlisting. Your project owner {recommends / does not recommend} it; each machine decides for itself.

When `RECONFIGURE` is `true` and `MAY_RECORD_PROJECT` is `admin`, replace the last sentence with: "Your answer also sets what GAIA suggests to your team: enabling recommends the sandbox, not enabling recommends against it. Each teammate's machine still decides for itself."

**Enable** (`SANDBOX_ANSWER=enable`): only remember the answer. Phase 6 turns the sandbox on, because it applies at once and would block the steps in between. Print:

> Note: enabling the sandbox alone does not protect .env. The sandbox's default read policy is permissive (it still reads ~/.aws, ~/.ssh, .env). What protects `.env` is GAIA's committed `sandbox.filesystem.denyRead` entries, which reach subprocesses spawned by sandboxed Bash and cover `.env`, the `.env.local` / `.env.production` variant family, and the key, certificate, credential, and secrets-directory classes, each at any depth in the project; `.env.example` stays readable. They do NOT cover MCP shell execution, a `docker *`-excluded command that runs outside the sandbox, or `~/.ssh` and `~/.aws`: an ordinary private key there (`id_rsa`, `id_ed25519`) stays readable. The same denied read also blocks the app's own `.env` reads under Claude-run tooling (Vite, tests). And if bubblewrap/socat later goes missing, an enabled machine degrades to unsandboxed by default, at which point only the `block-sensitive-read.sh` tool-tier guard remains.
>
> Enabling only adds the registry host to `allowedDomains` and, when docker is present, a `docker *` exclusion. It still leaves `gh`/git-over-https, `uvx`, `curl`, and claude plugin installs BLOCKED until you allowlist them yourself.

**Don't enable** (`SANDBOX_ANSWER=decline`):

```bash
.gaia/cli/gaia sandbox record --outcome declined --capability ready
.gaia/cli/gaia setup record sandbox declined
```

Neither command turns off a sandbox an earlier run enabled. Read `.claude/settings.local.json`; when it holds `sandbox.enabled: true`, tell the user the sandbox is still on, and that setting it to `false` in that file turns it off.

**Dismissed**: write nothing and leave `SANDBOX_ANSWER` unset.

After an answer, run the next section.

## The admin's answer sets the team recommendation

It does nothing unless an admin ran `--reconfigure`. Remember the `SANDBOX_TEAM_SET` it prints:

```bash
if [ "$RECONFIGURE" = true ] && [ "$MAY_RECORD_PROJECT" = admin ]; then
  case "$SANDBOX_ANSWER" in
    enable) TEAM_VALUE=true TEAM_RECORD=applied ;;
    decline) TEAM_VALUE=false TEAM_RECORD=declined ;;
    *) TEAM_VALUE= ;;
  esac
  if [ -n "$TEAM_VALUE" ] && .gaia/cli/gaia setup write-sandbox-recommendation "$TEAM_VALUE" >/dev/null \
    && .gaia/cli/gaia setup record sandbox-recommendation "$TEAM_RECORD" >/dev/null; then
    echo SANDBOX_TEAM_SET=true
  fi
fi
```

## Turn it on

Phase 6 runs this as the last Bash call of the run. Before it, Read `.claude/settings.local.json` with the Read tool and remember whether it holds `sandbox.enabled: true`:

```bash
REGISTRY="$(npm config get registry 2>/dev/null)"
DOCKER_PRESENT=false; command -v docker >/dev/null 2>&1 && DOCKER_PRESENT=true
.gaia/cli/gaia sandbox apply --registry "$REGISTRY" --docker-present "$DOCKER_PRESENT" --capability ready && .gaia/cli/gaia setup record sandbox applied
```

When it fails, show the error and say what state the sandbox is in:

- The output holds `sandbox_applied`: only the record failed. Say the sandbox is on. Then Read `.gaia/local/setup-state.json` with the Read tool, not another Bash call: when its `decisions` holds no `sandbox`, also say that the next `/setup-gaia` records it.
- Otherwise, Read `.claude/settings.local.json` again with the Read tool, not another Bash call. When it holds `sandbox.enabled: true` and held it before the block, say the sandbox is still on from an earlier run. When it holds it only now, this run turned it on: say the sandbox is on now, and that its marker and record were not updated. Else say it is off. Name `/setup-gaia --reconfigure` as the way to try again.

## Default off

Ask nothing and say nothing:

```bash
if .gaia/cli/gaia setup drift --json | jq -e --arg id sandbox 'any(.undecided[]?; .id == $id)' >/dev/null; then
  CAPABILITY="$(.gaia/cli/gaia sandbox detect --json 2>/dev/null | jq -r '.capability // empty' 2>/dev/null)"
  case "$CAPABILITY" in
    ready) .gaia/cli/gaia setup record sandbox declined >/dev/null ;;
    needs-deps | unsupported) .gaia/cli/gaia setup record sandbox not-applicable >/dev/null ;;
    *) echo "The sandbox capability probe returned nothing; nothing recorded." ;;
  esac
fi
```

## Record a settled decision

```bash
OUTCOME="$(.gaia/cli/gaia sandbox status --json 2>/dev/null | jq -r '.outcome // empty' 2>/dev/null)"
case "$OUTCOME" in
  enabled) .gaia/cli/gaia setup record sandbox applied ;;
  declined) .gaia/cli/gaia setup record sandbox declined ;;
  incapable) .gaia/cli/gaia setup record sandbox not-applicable ;;
  *) echo "The sandbox marker holds no outcome; nothing recorded." ;;
esac
```
