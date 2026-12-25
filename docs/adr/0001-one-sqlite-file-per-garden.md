# One SQLite file per garden

Each project's garden is stored in one SQLite file at `.atrium/atrium.sqlite`, holding boards, cards, diagram graphs, the change log, search index and media assets (content-addressed by SHA-256). We chose this over JSON Canvas/Markdown files or a server database because agents need to query subsets by ID without reading everything, one file is portable and local-first, row revisions let human and agent edits meet safely, and exports (`.canvas`, `.mmd`, `.md`) stay projections rather than the master.

## Consequences

- Large media lives inside the database; video reads slower than sidecar files. Revisit only if it hurts.
- `.atrium/` is ignored by git by default; sharing uses explicit snapshot exports.
