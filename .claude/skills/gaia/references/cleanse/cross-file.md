# /gaia-cleanse cross-file duplication

Find a procedure, list, threshold or convention stated in two or more instruction files, and replace each copy with a pointer to the file that owns it, keeping what is specific to the copy's own case. A script pairs blocks that share unusual literals; judges read only those excerpts.

Contents: Run the candidates; Shard and dispatch; Exceptions; Assemble.

## Run the candidates

The main conversation runs this, with `CROSS_FILE_DIR` a new folder in the session's scratchpad, and one `--focus <path>` for each repository path the scope hint names:

```bash
rm -rf "$CROSS_FILE_DIR" && mkdir -p "$CROSS_FILE_DIR"
node .gaia/scripts/cleanse/cross-file-candidates.mjs --root "$(git rev-parse --show-toplevel)" \
  >"$CROSS_FILE_DIR/candidates.json"
```

- **Exit 0**: go on. With no clusters, dispatch no judge; the assembler still writes a report with 0 actions.
- **Any other exit**: relay its stderr line, dispatch nothing, write no report, and end the run.

## Shard and dispatch

At most 20 clusters per judge:

```bash
CLUSTER_COUNT="$(jq '.clusters | length' "$CROSS_FILE_DIR/candidates.json")"
SHARD_COUNT=$(( (CLUSTER_COUNT + 19) / 20 ))
for (( shard = 1; shard <= SHARD_COUNT; shard++ )); do
  number="$(printf '%03d' "$shard")"
  jq --argjson start $(( (shard - 1) * 20 )) '.clusters[$start:$start + 20]' \
    "$CROSS_FILE_DIR/candidates.json" >"$CROSS_FILE_DIR/shard-$number.json"
  rm -f "$CROSS_FILE_DIR/verdict-$number.json"
done
```

Dispatch one judge per shard, at most 8 at a time. Before the next 8, check each verdict file:

```bash
bash .gaia/scripts/audit-noop-detect.sh --shape agent-report-file \
  --path "$CROSS_FILE_DIR/verdict-$number.json" \
  --expect-count "$(jq length "$CROSS_FILE_DIR/shard-$number.json")"
```

### Judge brief

The shard file is a JSON array of clusters. A cluster has an `id`, the `literals` its members share, and `members`: blocks from different instruction files, each with `path`, `start_line`, `end_line`, `ownership`, `maintainer_only` and its `text`. Shared literals are a reason to look, not a verdict. Open the full files when the excerpt does not settle it.

Give each cluster one verdict:

- **`duplicate`**: two or more members state the same fact and agree on it. One is the owner, the others are copies.
- **`distinct`**: no two members state the same fact. One may define a command that another only runs.
- **`disagree`**: a member restates another's fact with a different value, step or order, or the opposite rule. One such member makes the whole cluster `disagree`.
- **`exempt`**: every restatement is one that `## Exceptions` keeps. Name the exception in `reason`.

For a `duplicate`:

- **The owner** is the member whose file the fact belongs to, the file a reader would open for it. Never choose by length or detail.
- **`copies`** holds only the members that restate the owner's fact. Every other member, and a copy an exception keeps, goes in `distinct_members`.
- **`keep`** is the part of the copy that belongs to its own case and that the owner does not say, word for word. Empty when there is none.
- **`pointer`** is `false` when the copy's reader already has the owner loaded, by the test in `.claude/rules/single-source-of-truth.md` (`## Instruction prose`), else `true`.

Write one entry per cluster, in the shard's order, with the Write tool:

```
[{"cluster": "C001",
  "verdict": "duplicate" | "distinct" | "disagree" | "exempt",
  "reason": "<one line; for disagree, the contradiction>",
  "owner": {"path": "<repo-relative>", "heading": "<the owner's section heading, or null when it has one section>"} | null,
  "owner_block": {"start_line": <n>, "end_line": <n>} | null,
  "distinct_members": [{"path": "<repo-relative>", "start_line": <n>}],
  "copies": [{"path": "<repo-relative>", "start_line": <n>, "end_line": <n>,
              "keep": "<text, or empty>", "pointer": <true | false>}]}]
```

`owner`, `owner_block` and `copies` are null or empty unless the verdict is `duplicate`.

## Exceptions

The single-source rule's own exceptions apply too. These copies stay:

- **It disagrees with its owner**: `disagree`. A person decides which is right.
- **It is under `apps/web/.claude/`** and points at or restates a root `.claude/rules/` file: `exempt`. A session started in `apps/web/` may not load the root rules.
- **Its reader cannot see the owner**: `exempt`. The copy ships, and the owner is in a maintainer-only block or a file that does not ship.
- **A script or hook matches its text**: `exempt`. Check its most unusual lines with `git grep -F -- '<line>' -- .gaia/scripts .claude/hooks .githooks`. When it also restates its owner, end `reason` with `redundant`.
<!-- gaia:maintainer-only:start -->

In the GAIA source repo, `.gaia/release-exclude` lists the files that do not ship. A test under `.gaia/tests/` that matches the text is not an exception: publish changes that test.
<!-- gaia:maintainer-only:end -->

## Assemble

Read `.claude/skills/gaia/references/cleanse/research.md` for its `## Set up`, `## Step 0, Prune old reports`, `### Ownership (every action)`, `## Step 4, Report` and `## End`. Prune first. Then, per verdict:

- **`duplicate`**: one shrink action per entry in `copies`.
  - `before` is the copy's lines `start_line` to `end_line`, read from the file. When they differ from the member's `text` in the candidates file, write no action and add `drifted` to its coverage line.
  - `after` is `keep`, then, when `pointer` is true, a space (none when `keep` is empty) and `` See `<owner path>` (<owner heading>). ``, or `` See `<owner path>`. `` with no heading. When `before` starts with a list marker, `after` starts with the same marker and indentation, unless it is empty.
  - After `owner:`, add `grounds: cross-file-duplicate` and `owner_path: <absolute path of the owner file>`. `reason` names the cluster and the owner's path and lines.
- **`disagree`**: no action. One out-of-scope finding: severity `major`, the first member's `path` and `line`, footprint `wide`, a `failure_mode` with every member's path and the judge's reason, and the fix: check the owner against what it describes, then delete the copy.
- **`exempt`** with a reason that ends in `redundant`: one out-of-scope finding, severity `minor`, whose fix is to make the script match the owner's text, so that the copy can go.
- **`distinct`, any other `exempt`, no verdict**: a coverage line only.

Set each `owner:` as the Ownership section says. The report differs from the format there in this:

- `scope:` is `cross-file`, or `cross-file: <hint>`. `store_counts:` is `instruction_files=<files_scanned> clusters=<clusters>`.
- In the Summary, `Stores scanned` is `<files_scanned> instruction files, <words_scanned> words`. Add `Cross-file clusters: <n> in <n> shards (<n> duplicate, <n> distinct, <n> disagree, <n> exempt)`. The duplicate, auto-load, over-budget, stale and conflict lines say `not audited in a cross-file run`.
- After the Summary comes `## Cross-file coverage`, one line per cluster in the script's order: `` - `C001`: <verdict, or no verdict> ``, for an `exempt` with the exception, for a `duplicate` with `; distinct members: <path>:<start_line>, ...` or `; distinct members: none`.
- `## Step 2 coverage` says `None: a cross-file run compares instruction files with one another only.`
