# Review recipe

Use this recipe to review code, ADRs or documents against a Board and record findings as Cards. Deterministic checks belong to `validate_board`; the agent does the reading and judgement. There is no models or standards engine, and a review never auto-fixes anything.

## 1. Run deterministic checks first

Call `validate_board(board_id)` (optionally with `garden_id`) before reading bodies. It is read-only and never changes data, revisions, files or `AGENTS.md`, and it works in a read-only Garden. Results are stable across reruns on an unchanged Garden: findings are sorted deterministically and carry `{ code, severity, message, board_id, card_id?, path?, edge_id?, diagram_id?, element_id?, commit?, details? }`; `summary` has `total`, `errors`, `warnings` and `by_code`, and `ok` is `true` only when there are no findings.

| Code | Severity | What it flags |
|---|---|---|
| `broken_edge` | error | A Card edge whose `from_id` or `to_id` Card is missing or belongs to another Board. |
| `broken_diagram_edge` | error | A diagram edge with a missing or non-connectable endpoint (only shape and icon nodes connect), a self-loop, or malformed `from`/`to` references. |
| `missing_icon` | error | An icon node with no icon name, or an Iconify/custom icon that is not in the local icon catalog or this Garden's custom icons. |
| `missing_shape` | error | A shape node with a missing shape name or an unknown shape name. Known shapes: `box`, `diamond`, `pill`, `cylinder`, `document`, `cloud`. |
| `dangling_source_path` | error | A Card source path that does not exist relative to the Garden folder (absolute paths are checked as given; symlinks are followed; relative paths inside the Garden are reported). |
| `stale_verified_commit` | error | A Card with a `verified_commit` when the Garden is not inside a git repository, the commit cannot be resolved, or an existing source path differs from its content at that commit. Unrelated newer commits are not flagged; dangling paths are reported only as `dangling_source_path`. |
| `layout_overlap` | warning | Two sibling diagram nodes (neither is an ancestor of the other, so containers are ignored against their own children) whose bounding boxes overlap with positive width and height. |

Treat deterministic findings as facts. Re-run `validate_board` after fixes to confirm they are gone; do not work around or edit the validator.

## 2. Read the source material

1. `list_boards` and `get_board_outline(board_id)` to see the Board's Cards, Frames, edges and diagrams.
2. `get_node(id)` for each Card you are reviewing, and `get_diagram(diagram_id)` (or the diagram in `get_node`) for diagram Cards.
3. Follow every `source_paths` entry into the repository and read the actual file or directory. Read the relevant ADRs in `docs/adr/` and other documents the Card names.
4. Check claims against the code or document at the Card's `verified_commit` and against the current working tree. If a Card has no source link, find the file or ADR it is really about before judging it.
5. Compare diagram labels, nodes, edges and notes with the code and ADRs they describe. Use `render_png` when the visual layout matters.

Never invent a path or commit. Record only what you actually read.

## 3. Write findings as Cards

Write each finding as a Card on the Board you are reviewing (or the Inbox Board for unfiled findings) with the normal Card tools (`create_nodes` or `patch_board`):

- Use a `note`, `question`, `decision` or `source` Card as fits the finding, and put one finding per Card.
- Set `status`: `todo` for a new finding, `blocked` if it needs a person, `in progress` while you investigate.
- Add short tags such as `review` plus the area (for example `diagram`, `adr`, `stale`).
- Add a source link with `source_paths` pointing at the code or ADR you read and `verified_commit` set to the commit you actually checked. Omit the commit only when there is no commit to verify; never guess one.
- Explain what is wrong, where the evidence is (path or ADR), why it matters, and the smallest suggested fix.

Do not rewrite or delete other people's Cards to hide drift, and do not edit code, ADRs or `AGENTS.md` as part of a review. Findings stay as Cards for the person to act on.

## 4. Finish

Call `changes_since(last_seen_rev)` to see the Cards you added, tell the person what you found and which `validate_board` findings remain, and leave the review Cards for triage. If you re-verify a Card after a fix, update its `verified_commit` instead of silently changing its history.
