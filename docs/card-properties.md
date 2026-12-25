# Card properties and the tracker Template

Rules implemented in `packages/core/src/cardProperties.ts` and `packages/core/src/cards.ts`.

Every Card may carry a status, tags and a source link. The fields are optional and are written through Card create/update on HTTP and MCP (`create_nodes`, `update_nodes`, `get_node`).

## Status

- Allowed values: `todo`, `in progress`, `blocked`, `done`, or `null` for no status. Values are exact; unknown, padded or uppercase strings fail with `invalid`.
- Omitting `status` on create leaves it `null`. Sending `status: null` on update clears it.

## Tags

- `tags` is an array of free strings. Each tag is trimmed; empty or whitespace-only tags are rejected with `invalid`. Exact duplicates are dropped while order is kept.
- Up to 100 tags per Card, each 80 characters or fewer.

## Source link

- `source_paths` is an array of path or document references (trimmed, non-empty, up to 50 entries, exact duplicates dropped). `verified_commit` is the commit the link was verified at, trimmed to a non-empty string, or `null`.
- **A verified commit needs at least one source path.** Creating a Card with `verified_commit` and no `source_paths` fails with `invalid`, and setting a commit when the Card has no paths fails the same way. To clear the commit, send `verified_commit: null`.
- **Changing `source_paths` clears the old `verified_commit`** unless the same patch supplies a new commit, because the old verification no longer applies to the new path.
- **Clearing `source_paths` (`[]`) clears `verified_commit` too.** Sending `source_paths: []` together with a non-null commit is rejected as `invalid`.
- Omitting `source_paths` or `verified_commit` leaves the stored value unchanged.

## Revision and reads

Every accepted Card update bumps `rev` by 1 and refreshes `updated_at` and `updated_by`, including property-only updates. The HTTP Card DTO and MCP `get_node` return `status`, `tags`, `source_paths`, `verified_commit`, `parent_id`, `rev`, `updated_by` and `updated_at`.

## Tracker Template and derived counts

- `tracker` is a read-only built-in Template that creates a `plan` Board in Work. Its snapshot has four Frame Cards titled `Todo`, `In progress`, `Blocked`, `Done`, and starter Cards placed in those columns with `status` matching the column title and `parent_id` pointing at the column Frame.
- There is no tracker Card kind. The status summary on a Board counts Cards by `status` (and each status-titled Frame header shows the matching count), so it updates whenever a Card's status changes. The template copy is a snapshot: editing one Board never changes the template or other copies.
- Cards can be assigned to a Frame through `parent_id`; the parent must be a Frame Card (`kind: "frame"`) on the same Board, and Frames cannot belong to another Frame.
