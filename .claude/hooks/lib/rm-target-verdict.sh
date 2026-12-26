#!/usr/bin/env bash
# SC2016 is intentional file-wide: single-quoted case patterns match the literal
# text $HOME/$PWD/${PWD}, so shell expansion is deliberately suppressed.
# SC2034: block-rm-rf.sh reads the patterns.
# shellcheck disable=SC2016,SC2034
# rm-target-verdict.sh: the patterns that find a flagged `rm` segment, and the
# verdict on the targets of one, for block-rm-rf.sh, whose header says which
# targets are denied and what this check does not catch. block-rm-rf.sh sources it
# from the lib/ folder beside itself; it is never run on its own and does no work
# at source time beyond the assignments.
#
# Bash 3.2 compatible (macOS default).

# The `rm` command word, matched the way bash RESOLVES it rather than the way it
# is spelled. Bash removes quote and backslash bytes from a word before resolving
# it, so `r""m`, `"r"m`, `r"m"`, and `r\m` are all the command `rm`; and macOS
# ships a case-insensitive volume by default, so `/bin/RM` really is `/bin/rm` and
# `RM -rf ~` really deletes home.
#
# The target half of this guard already normalizes exactly this way (it strips
# quotes and backslashes per token). The command half has to agree, or a
# spelling of the WORD carries every protected target out through the matching
# sites in one move, before a single deny arm is reachable. The flag half was
# already case-tolerant (`[rRfF]`), which is what made the command half's
# case-sensitivity an oversight rather than a decision.
#
# The class is the three bytes bash's quote removal drops: backslash, double
# quote, single quote. The backslash leads it deliberately. A POSIX bracket
# expression takes a backslash literally, so the set is the same either way, but a
# TRAILING one would sit against the closing `]` and read as an escape of it to
# anything that does not implement that rule, leaving the bracket unterminated.
# Leading, the worst case is that a stricter engine reads `\"` as an escaped quote
# and the set quietly loses the backslash: the pattern stays well-formed and only
# `r\m` degrades to today's verdict.
#
# Every `rm`-matching site in block-rm-rf.sh shares this rule: the two greps, which
# take it as an ERE, and the missing-library check and the walk gate, which need
# the glob spelling of it. The check for a missing jq is the exception: it knows
# only the literal `rm`.
# Anything that widens one has to widen the others in step, so the greps take it
# from one definition and the gate's comment states the tie explicitly.
rm_word="[Rr][\\\"']*[Mm][\\\"']*"
rm_anchor="(^|[^[:alnum:]_-])${rm_word}[[:space:]]+"

# The destructive flag, shared by the hook's short-circuit probe and segment
# extraction so the two cannot drift. They have to agree: the probe decides
# whether to look at the command at all, and the extraction decides which segments
# get judged. When only the probe carried this clause, a flag anywhere in the
# command licensed judging every `rm` segment in it, including segments that were
# not removals at all.
#
# A flag is its own shell WORD, and requiring that is what separates `-rf` from a
# hyphenated path component. `-[a-zA-Z]*[rRfF]` alone matches the `-matcher` inside
# `c-text-matcher-guards`, so a flagless `rm /path/to/c-text-matcher-guards/x`
# read as a destructive `rm -r` on the strength of a directory NAME. That is not a
# hypothetical shape: `-matcher`, `-perf`, `-refactor`, and `-user` are all
# ordinary branch and directory names, and an agent that cannot delete its own
# scratch routes around the guard entirely.
#
# The boundary is a separate piece from the flag because it has to sit INSIDE the
# segment's own `[^;&|]*` run rather than in front of it. The anchor above already
# consumes the whitespace after the command word, so a boundary byte demanded
# ahead of the flag would have nothing left to match in `rm -rf /`.
#
# Quote and backslash bytes count as boundaries alongside whitespace. Bash drops
# them during quote removal, so `rm "-rf" /` is a genuine flag and has to stay
# denied; this is the same three-byte class the command word above matches through,
# and it is a boundary here for the same reason.
rm_flag_boundary="([^;&|]*[\\\"'[:space:]])?"
rm_flag="(-[a-zA-Z]*[rRfF]|--recursive|--force|--no-preserve-root)"

deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
}

# _rm_judge_segment <segment>
# Denies, and so exits the hook, on the first forbidden target. Returns 0 when
# the segment names none. Reads the locals `main` resolved once for the whole
# command: command, repository_root, rm_whitelist, user_id, temporary_root,
# temporary_root_alias and scratchpad_hint. Needs lib/safe-read.sh and
# lib/rm-scratch-paths.sh loaded.
# shellcheck disable=SC2154  # those locals belong to the caller
_rm_judge_segment() {
  local comment_opened_after_heredoc=$'(^|[^<])<<[^<].*[][[:space:](){},;=:>`\'"]/[*]'
  local rm_segment="$1" tokens token i word_count first_segment flags_given rm_label repository_root_physical

  # Tokenize and inspect non-flag args.
  read -r -a tokens < <(printf '%s\n' "$rm_segment")

  # Start at index 1. Token 0 is the `rm` command word, and it is never an operand:
  # the anchor above begins every segment AT that word (after its
  # leading boundary byte, if any), so whatever spelling carried it here (`rm`,
  # `RM`, `r""m`, `r\m`) arrives first and nothing else can.
  #
  # Skipping it by POSITION rather than by spelling is what admits a PATH-QUALIFIED
  # command word. `/bin/rm` reaches this loop as the token `/rm`, because the
  # anchor's boundary byte is the `/` in front of the word, and a guard that
  # recognizes the word only by its spelling judges `/rm` as a TARGET: it trips the
  # absolute-path arm and denies a whitelisted `dist`, blaming a path the user never
  # wrote.
  #
  # Widening the spelling test to cover `/rm` is the fix that looks right and is
  # not: any pattern loose enough to match `/rm` (say `*/[Rr][Mm]`) also matches
  # `/usr/bin/rm` when that is the TARGET, so `rm -rf /usr/bin/rm` would stop being
  # an absolute-path deny. Position separates the two for free.
  #
  # It also retires an invisible constraint. Skipping the word by spelling was safe
  # only for as long as the normalized `rm` matched no deny arm and fell through to
  # the catch-all, which silently bound anyone who later added an arm.
  #
  # `${#tokens[@]}` is the count form the array-guard lint accepts, and unlike a bare
  # "${tokens[@]}" it is safe under `set -u` on bash 3.2 for an ASSIGNED array, empty
  # or not. Assigned is the load-bearing word. On 3.2 the count of a declared-but-
  # never-assigned array is a fatal unbound-variable abort rather than 0, and the
  # `local tokens` in the declaration list above is what makes that state representable
  # at all. The `read -r -a tokens` immediately above is what rules it out, because it
  # assigns unconditionally, even on wordless input. Two edits would break that and
  # leave `tokens` unset at a count: adding a count UPSTREAM of the read, or making
  # the read CONDITIONAL. Either aborts the hook mid-body, and an aborted guard emits
  # no deny, which is a silent allow.
  #
  # (tokens is provably non-empty here anyway: rm_segment is guarded non-empty by the caller
  # and always carries the word.)
  #
  # The deny text names the flags this segment actually carries, read after the same
  # quote and backslash removal the target loop applies, so an `rm -f` deny says
  # `rm -f` rather than claiming a recursive removal nobody asked for.
  flags_given=''
  for ((i = 1; i < ${#tokens[@]}; i++)); do
    gaia_safe_strip_quote_bytes_or_refuse "${tokens[i]}"
    token=$GAIA_SAFE_STRIPPED
    # A bare `--` ends option parsing. Only flag-shaped words count (a dash and
    # letters, or a long option), so a dashed number or value in quoted prose stays
    # out of the label. A dash-and-letters word in that prose still counts; the cost
    # is a longer label, never a changed verdict.
    [[ "$token" == -- ]] && break
    if [[ "$token" =~ ^-[[:alpha:]]+$ || "$token" =~ ^--[[:alpha:]-]+$ ]]; then
      flags_given+=" $token"
    fi
  done
  rm_label="rm${flags_given}"

  # A redirection, a closing parenthesis or a backtick can end a word with no
  # space, so the target of `(rm -rf .)` arrives as `.)`. Judge each such word
  # twice: as written, because a target may really end in one (`/x/$(pwd)`), and
  # again, after every word as written, without them.
  word_count=${#tokens[@]}
  for ((i = 1; i < word_count; i++)); do
    gaia_safe_strip_quote_bytes_or_refuse "${tokens[i]}"
    token=${GAIA_SAFE_STRIPPED%%[<>]*}
    while [[ "$token" == *[\)\`] ]]; do token=${token%?}; done
    if [[ -n "$token" && "$token" != "$GAIA_SAFE_STRIPPED" ]]; then
      tokens[${#tokens[@]}]=$token
    fi
  done

  for ((i = 1; i < ${#tokens[@]}; i++)); do
    token=${tokens[i]}

    # Skip flag tokens.
    [[ "$token" == -* ]] && continue

    # Drop every quote character before matching. `read -r -a` word-splits but
    # does not remove quotes, so the token for `rm -rf "$HOME"` is the literal
    # 7-character "$HOME" (quotes included) and matches none of the patterns
    # below. Quoting the expansion is the *careful* way to write the command, so
    # a quote-blind guard misses precisely the well-written form and catches only
    # the sloppy one. Removing all quotes rather than just a surrounding pair also
    # covers `rm -rf "$HOME"/projects`, where the quotes sit mid-token. A path
    # whose real name contains a quote character is not a case worth protecting
    # here: the cost is a false deny, which fails safe.
    # Backslash goes for the same reason, and it is the same defect: bash strips
    # a backslash before an ordinary character, so `\/` reassembles into `/` and
    # hands root to rm while matching no pattern here. Stripping quotes but not
    # escapes would be half a fix.
    gaia_safe_strip_quote_bytes_or_refuse "$token"
    token=$GAIA_SAFE_STRIPPED
    [[ -n "$token" ]] || continue

    # `$PWD` spells the cwd, so `$PWD/.git` IS `.git` and a bare `$PWD` IS `.`.
    # Rewrite the prefix and let the arms below judge whatever is left, rather
    # than growing a parallel set of $PWD arms that would drift from them. This
    # is why `$PWD/dist` stays on the dist whitelist while `$PWD/.git` reaches
    # the .git arm: denying every $PWD path would be the easy over-fix.
    case "$token" in
      # `$PWD/` with nothing after it is still the cwd. It has to be caught here,
      # ahead of the prefix strips below, or the strip yields an empty token that
      # falls through to the catch-all and allows it.
      '$PWD'|'${PWD}'|'$PWD/'|'${PWD}/') token='.' ;;
      '$PWD/'*) token=${token#'$PWD/'} ;;
      '${PWD}/'*) token=${token#'${PWD}/'} ;;
    esac
    [[ -n "$token" ]] || continue

    # Normalize the way bash reads the path, so every arm below sees one spelling
    # of a target rather than an unbounded family of them. Bash collapses `//` to
    # `/`, and a `./` prefix is cosmetic and repeatable, so `.*`, `./.*`,
    # `././.*`, and `.//.*` are all the same cwd dotfile glob, and `.//.git` is
    # `.git`. Stripping a single `./` would close only the spelling people reach
    # for by accident and leave every evasion spelling of it open, which is the
    # half-fix the arms below exist to avoid.
    #
    # `./` alone is left intact (the strip requires something after the slash),
    # so the cwd arm still owns it rather than reducing it to an empty token.
    #
    # An INTERIOR `/./` collapses for the same reason a doubled slash does: it is
    # a cosmetic, repeatable spelling of the same path. Leaving it in place let a
    # single dot stand in as a path segment, which is enough to satisfy any arm
    # below that requires a non-empty parent: `/./dist` and `/../dist` both
    # resolve to `/dist`, the filesystem-root removal the absolute arms refuse.
    # Normalizing here rather than growing dot-segment arms is what keeps the
    # arms reading one spelling of a target, which is this block's whole purpose.
    #
    # Both substitutions run in ONE loop, to a fixed point. They feed each other
    # (`/.//x` needs the slash collapse before the dot collapse can see `/./`, and
    # `/././x` needs a second pass because the replacements do not overlap), so
    # two sequential loops would each terminate on a token the other still
    # reduces. `..` is deliberately NOT collapsed: it depends on the tree, and the
    # traversal arm below denies it rather than guessing where it lands.
    while [[ "$token" == *//* || "$token" == */./* ]]; do
      token=${token//\/\//\/}
      token=${token//\/.\//\/}
    done
    while [[ "$token" == ./?* ]]; do
      token=${token#./}
    done

    # Unscoped expansions in the FIRST path segment. These expand in the cwd, so
    # they sweep up `.git` and `.claude`.
    #
    # `rm -rf .*` is the one hole here that is plausibly an ACCIDENT rather than
    # evasion. It sits precisely between `rm -rf .` and `rm -rf *`, both denied,
    # and anyone reaching for `.*` is trying to clear dotfiles, which is exactly
    # when `.git` is the thing they least want to lose. `rm` refuses `.` and
    # `..`, so everything else goes: the repo history and the whole `.claude`
    # config. The `.[!.]*` and `..?*` idioms people reach for to skip `.` and
    # `..` still match `.git`, so they are the same hole, not a safer spelling.
    #
    # Only the first segment counts. A glob deeper in the path expands inside a
    # named directory, which is what makes the children of a whitelisted folder an
    # ordinary cleanup rather than this. The normalization above already
    # removed any `./` prefix, so the first segment is whatever precedes the
    # first slash.
    first_segment=${token%%/*}
    if [[ "$first_segment" == .* && "$first_segment" == *[*?\[]* ]]; then
      deny "BLOCKED: ${rm_label} of a dotfile glob ('$token') is forbidden. A dotfile glob in the first path segment can match .git and .claude, and this check does not tell a narrow glob from a broad one."
    fi

    # `{.,}*` expands to `.* *`, the dotfile glob and the unscoped glob at once,
    # spelled so that neither arm below sees either one. A comma is what makes a
    # brace group an expansion list: `${HOME}` has none, so the parameter-
    # expansion arms below still own it. The `*` requirement keeps a scoped
    # `dist/{a,b}` allowed, and anchoring on the first segment keeps the brace
    # group that reaches the cwd distinct from one nested under a named dir.
    if [[ "$first_segment" == *'{'*','*'}'* && "$token" == *'*'* ]]; then
      deny "BLOCKED: ${rm_label} of an unscoped brace glob ('$token') is forbidden. A brace group in the first path segment can expand to match .git and .claude, and this check does not read what the group holds."
    fi

    # Traversal escapes resolve somewhere the spelling does not name, so they can
    # never be a safe scratch target and are denied ahead of the whitelist check
    # below: the escape `/repo/.gaia/local/audit/../../../.git` spells a
    # whitelisted scratch directory and lands on `.git`. Ordering this ahead of
    # the whitelist is what keeps the suffix match below from becoming a bypass.
    # (Relative `..` escapes stay out of reach, as the SCOPE note in block-rm-rf.sh says;
    # this arm is not that claim.)
    #
    # The leading spellings are listed separately because the interior patterns
    # cannot reach them: `/../x` has nothing between the root slash and the `..`
    # for a `/*/` prefix to match, so it would otherwise fall through to the
    # whitelist check with `..` serving as its non-empty parent segment.
    case "$token" in
      /../*|/..|/*/../*|/*/..)
        deny "BLOCKED: ${rm_label} of absolute path '$token' is forbidden. Its '..' segment makes it resolve somewhere its spelling does not name."
        ;;
    esac

    # The registry-declared safe-scratch whitelist, ABSOLUTE spelling, matched
    # here between the traversal deny above and the blanket absolute-path deny
    # below -- exactly where the hand-listed `/?*/…` arm used to sit (so it still
    # beats node_modules for an absolute /repo/dist/node_modules, as today). The
    # relative spelling needs no arm: a relative scratch path is caught by no
    # deny arm and reaches the catch-all allow.
    #
    # `.claude/rules/shell-cwd.md` mandates an absolute path on every Bash call,
    # repo-wide, because a `cd` off the repo root persists for the rest of the
    # session and silently disarms the hooks that load their libraries by a
    # cwd-relative path. Whitelisting these directories relatively only put that
    # rule in direct conflict with this guard: the form the rule requires is the
    # form the arm below denies, and an agent could satisfy one or the other but
    # never both. Both spellings are accepted now, and absolute is the
    # authoritative one to write.
    #
    # Matched as a SUFFIX on the scratch segment, deliberately. Recognizing the
    # absolute spelling of a repo-relative target otherwise means resolving the
    # repo root, and both routes there are closed: a live `git rev-parse` is the
    # computed state this guard is designed to do without, and a literal absolute
    # prefix baked into a `.claude/`-distributed file would resolve on one
    # machine only. A suffix needs neither.
    #
    # The widening is honest and small: it permits these scratch directories
    # under ANY parent, not just the current repo. The relative spelling already
    # did that, since it resolves against whatever the cwd happens to be.
    #
    # `/?*/` (inside `_rm_whitelisted_absolute`) requires a non-empty parent segment,
    # so `/dist` and `/.gaia/local/audit/x` stay denied. Those are
    # filesystem-root removals that merely share a name with project scratch,
    # and the whitelist is about scratch inside a project.
    if _rm_whitelisted_absolute "$token" "$rm_whitelist"; then
      continue
    fi
    if _rm_in_session_scratchpad "$token" "$user_id" "$temporary_root" "$temporary_root_alias"; then
      continue
    fi
    if _rm_in_gaia_temporary_folder "$token" "${TMPDIR:-}"; then
      continue
    fi

    # SC2088 (tilde does not expand in quotes) is disabled for this whole case: the
    # `~` / `$HOME` patterns below are literal match targets, not paths to expand.
    # They are tested against the raw command string, where the user's unexpanded
    # token is exactly what must be caught; expanding here would break the guard.
    # The directive has to sit in front of the `case` itself, not the branch (SC1124).
    # shellcheck disable=SC2088
    case "$token" in
      /|/*)
        repository_root_physical="$(cd "${repository_root:-/}" 2>/dev/null && pwd -P)" || repository_root_physical=''
        deny "BLOCKED: ${rm_label} of absolute path '$token' is forbidden. An absolute path can reach anywhere on this machine, outside the repository this session works in.$(_rm_whitelist_hint "$rm_whitelist" "$scratchpad_hint")$(_rm_repository_relative_hint "$token" "${repository_root:-}" "$repository_root_physical")"
        ;;
      # The brace form is matched alongside the bare one. `${HOME}` is if anything
      # the more careful spelling of the expansion, and leaving it out reproduced
      # the exact bug the quote-strip above fixes: the guard catching only the
      # casual spelling of the target and missing the deliberate one. Neighbours
      # like ${HOMEBREW_PREFIX} do not match, the arms are anchored, not prefixes.
      # The backslash-escaped arms (\$HOME, \${HOME}) are unreachable now that the
      # strip above removes backslashes before matching. They stay as belt-and-braces.
      # Do not read them as proof the strip is redundant and delete the strip: the
      # strip is what catches \/ and \.git, which have no arms of their own.
      #
      # The tilde arm is a prefix match, not the three literals `~`, `~/`, `~/…`,
      # because `~user` is a home directory too: `~root` names root's home and
      # matched none of the literal arms. A `~foo` that is not a real user stays
      # literal in bash and removes a directory named `~foo`, so denying it is a
      # false deny, which fails safe.
      '~'*|'$HOME'|'$HOME/'*|'\$HOME'|'\$HOME/'*|'${HOME}'|'${HOME}/'*|'\${HOME}'|'\${HOME}/'*)
        deny "BLOCKED: ${rm_label} of \$HOME / ~ is forbidden. The home directory holds far more than this repository, and git history cannot restore what it holds outside it. Name the target by a repository-relative path instead."
        ;;
      '.'|'./')
        deny "BLOCKED: ${rm_label} of cwd ('.') is forbidden. It asks to wipe the whole working directory, .git and .claude included."
        ;;
      # Normalization keeps a trailing slash, so an arm that is not a prefix match
      # lists that spelling too. In a file written through a heredoc, a `*/` also
      # closes a block comment. Not caught: a `*/` target in a call that holds a
      # `<<` and, after it, a `/*` that does not follow a name. When the call also has
      # a substitution with a separator or a line break in it, such a `/*` before the
      # `<<` counts too.
      '*'|'./*'|'*/')
        [[ "$token" == '*/' && "$command" =~ $comment_opened_after_heredoc ]] && continue
        deny "BLOCKED: ${rm_label} of unscoped glob ('*') is forbidden. It matches every folder in the working directory that is not hidden, and every file too unless a slash follows it."
        ;;
      .git|./.git|.git/*|./.git/*)
        deny "BLOCKED: ${rm_label} of .git is forbidden. It holds the repository's history and refs, and a commit not yet pushed exists nowhere else."
        ;;
      # `.claude` is `.git`'s peer, not a lesser sibling: it is the whole Claude
      # configuration (hooks, skills, agents, rules, settings.json), it sits in
      # the cwd of every session, and losing it is unrecoverable in the same way.
      # The dotfile-glob and brace-glob arms above already deny the globs that
      # sweep it up, and they name it in their own deny text, so the direct
      # spelling of it denies here rather than being the one shape that walks past
      # a guard advertising the target.
      .claude|./.claude|.claude/|./.claude/|'.claude/*'|'./.claude/*')
        deny "BLOCKED: ${rm_label} of .claude is forbidden, it removes the hooks, skills, agents, and settings."
        ;;
      # A path inside `.claude` stays denied: a flagged rm of `.claude/hooks` or
      # `.claude/skills` is the same loss one level down, and a narrower arm would
      # need a list of which subpaths matter. The text differs because the
      # whole-directory one is false for a single file, and it names the spelling
      # that passes, so a documented cleanup step has a next command.
      .claude/*|./.claude/*)
        deny "BLOCKED: rm or git rm with -r or -f under .claude/ is forbidden, it can remove hooks, skills, agents, or settings. Remove one exact file with a flagless 'rm <file>', or 'git rm -q -- <file>' when it is tracked."
        ;;
      node_modules|./node_modules|*/node_modules|*/node_modules/|node_modules/*)
        deny "BLOCKED: ${rm_label} of node_modules is forbidden, it deletes every installed dependency at once. To repair a broken or stale install, run 'pnpm install', which fixes node_modules in place. A full removal is the user's call: ask the user to run it themselves."
        ;;
      *)
        : # unknown-or-whitelisted relative path: allowed, as before (the relative whitelist folds in here).
        ;;
    esac
  done
  return 0
}
