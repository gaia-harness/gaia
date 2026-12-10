# shellcheck shell=bash
# What the review child is allowed to do: its generated settings. Sourced
# by the audit driver (`gaia audit run`), never executed; does no work at source time. Every input
# is an argument, so nothing here reads the caller's globals. Bash 3.2 compatible.
# Never `cd`s.
#
# WHY SUBTRACTION. --allowedTools only adds grants, and the project's allow list
# adds to it: with --allowedTools Read,Grep,Glob under dontAsk, a child edited a
# file through the project's own Edit row. So the design is what the effective set
# cannot contain, and no part of it depends on the model's cooperation: --tools
# leaves mutating tools nothing to be granted to, --restricted drops the user, project
# and local settings files' allow rows and hooks, --strict-mcp-config loads no servers, and under
# dontAsk the generated settings' literal git rows are all Bash can do. Never fall
# back to an allow list.
#
# HONEST LIMITS. --restricted leaves managed settings in force, so an organization's
# managed allow row could still add a grant; the driver's tree check after each
# read-only model call is the backstop there. That check sees branch, HEAD, tree and
# porcelain status, so it does not see a git-ignored path, or a further edit to a file
# already dirty before the spawn. It catches a move after the fact and restores
# nothing, which is why it parks the audit for a human. The child's restricted launch also ignores user settings, so a
# provider or auth set in user `env` or `apiKeyHelper` does not reach it.
# shellcheck disable=SC2016

# Rows are literal prefixes with the root typed in, so `git -C <root> diff` cannot
# also match `git -C <root> commit -m diff`. Deny beats allow: these read-only verbs
# can write or run through the denied forms, and can read a file outside the tree
# (`git diff /dev/null .env` turns on --no-index unspelled, `git blame --contents`),
# which the deny rows catch only in their literal spellings. The guard hook's token
# deny-list denies the further forms named in the comment over its Bash check. git grep
# is left out entirely because
# -O runs a pager, and the child has the Grep tool. A bare Read admits the template's
# own file names, including a `$` route. No Read() deny row: the sensitive-read
# hook's header records why one is unaffordable; the guard hook carries that job.
print_child_settings() {
  local root="$1" attempt_directory="$2" guard_script="$3"
  jq -n --arg root "$root" --arg guard "$guard_script" --arg log "$attempt_directory/guard-denials.jsonl" '
    ["diff", "log", "show", "status", "rev-parse", "merge-base", "blame", "ls-files", "cat-file"] as $verbs
    | {permissions: {
         allow: (["Read", "Grep", "Glob"]
           + ([$verbs[] | "Bash(git \(.):*)", "Bash(git -C \($root) \(.):*)"])
           + ["Bash(git branch --show-current)", "Bash(git -C \($root) branch --show-current)"]),
         deny: ["Bash(git * --output*)", "Bash(git * --no-index*)", "Bash(git * --ext-diff*)", "Bash(git * --contents*)", "Bash(git * /dev/null*)", "Bash(git -c *)"]},
       hooks: {PreToolUse: [{matcher: "Read|Grep|Bash", hooks: [{type: "command",
         command: "bash \($guard | @sh) \($log | @sh) \($root | @sh)"}]}]}}'
}
