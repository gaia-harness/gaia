# Statusline left side

`setup-gaia.md` Phase 4.6 names the sections to run.

## The routing warning

```bash
EFFECTIVE_STATUSLINE=""; EFFECTIVE_SOURCE=""
for f in .claude/settings.local.json .claude/settings.json "$HOME/.claude/settings.json"; do
  c="$(jq -r '.statusLine.command // empty' "$f" 2>/dev/null)"
  if [ -n "$c" ]; then EFFECTIVE_STATUSLINE="$c"; EFFECTIVE_SOURCE="$f"; break; fi
done
printf '%s\n%s\n' "$EFFECTIVE_SOURCE" "$EFFECTIVE_STATUSLINE"
```

The command is right when it names `gaia-statusline.sh`, or runs a script whose own text does; read that script. Otherwise print this and continue with the choice:

> Warning: this project's effective statusLine (from `<EFFECTIVE_SOURCE>`) does not run `.gaia/statusline/gaia-statusline.sh`. Without it you get no GAIA nudges, and no context readings are written, so the context checkpoint has no reading to act on. To fix it, remove the `statusLine` key from `<EFFECTIVE_SOURCE>` (when that is `.claude/settings.local.json`), or point it at a wrapper that runs `gaia-statusline.sh`.

## The question

`AskUserQuestion`, header `Statusline`: "You have your own global statusline. Which one should draw the left side of the statusline in this project?", options in this order:

- **Use GAIA's statusline bar (Recommended)**: project, branch, model and effort, a context bar whose colors match the context checkpoint bands, and 5-hour and 7-day usage when Claude Code reports them.
- **Keep my own statusline**: your global `statusLine.command` keeps drawing the left side.

Dismissed: write and record nothing. Otherwise write `gaia` or `user`; the block keeps the file's other keys:

```bash
LEFT="<gaia|user>"
mkdir -p .gaia/local
tmp="$(mktemp .gaia/local/settings.json.XXXXXX)"
if jq -e 'type == "object" and .version == 1' .gaia/local/settings.json >/dev/null 2>&1; then
  jq --arg left "$LEFT" '.statusline = ((.statusline | if type == "object" then . else {} end) + {left: $left})' .gaia/local/settings.json >"$tmp"
else
  jq -n --arg left "$LEFT" '{version: 1, statusline: {left: $left}}' >"$tmp"
fi && mv -f "$tmp" .gaia/local/settings.json || rm -f "$tmp"
```

Then record it: `gaia` is `.gaia/cli/gaia setup record statusline-left applied`, `user` is `.gaia/cli/gaia setup record statusline-left declined`. It shows on the next render, with no restart. Never write `.gaia/local/protected/checkpoint-override.json`: only the user does.

## Record a settled choice

```bash
if [ -z "$GLOBAL_STATUSLINE" ]; then
  .gaia/cli/gaia setup record statusline-left not-applicable
elif [ "$LEFT_CHOICE" = gaia ]; then
  .gaia/cli/gaia setup record statusline-left applied
elif [ "$LEFT_CHOICE" = user ]; then
  .gaia/cli/gaia setup record statusline-left declined
fi
```
