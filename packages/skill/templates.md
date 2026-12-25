# Templates

Templates are snapshots of a Board's Cards, Frames, edges and diagram graphs copied when a new Board is created. Editing the new Board never changes the Template, and editing a saved Template's source Board never changes copies already made.

## Built-in Templates (read-only)

| Id | Name | Space / type | What it starts with |
|---|---|---|---|
| `map` | Map | Map · map | Empty pinned overview; created once per Garden and not creatable again |
| `brain` | Brain | Brain or Work · brain | Heading "How it works", notes on purpose and flow, an open question and a source Card (5 Cards) |
| `plan` | Plan | Work · plan | Heading "Goal", notes for outcome, milestones and findings, and an open question (5 Cards) |
| `research` | Research | Work · research | Heading "Research question", question, source, findings note and recommendation decision (5 Cards) |
| `decision` | Decision | Work · decision | Heading "Decision", question, options note, final decision and source Card (5 Cards) |
| `tracker` | Tracker | Work · plan | Four Frame Cards as status columns (Todo, In progress, Blocked, Done) with five starter Cards: two in Todo and one each in In progress, Blocked and Done; counts derive from Card statuses (9 Cards) |
| `temporary` | Temporary | Brain or Work | Heading "Scratch", throwaway note, question, next step and link placeholder; marked Temporary so it archives after 7 days without activity unless kept (5 Cards) |

`tracker` and `temporary` are built-in Templates in addition to the five Board types. `map` is reserved for the Garden's fixed Map Board and never appears in the New board menu.

## User-saved Templates

- Any Board can be saved as a user Template inside its Garden; the snapshot copies Cards, Frames, edges, Card properties (status, tags, source link), chart data, media references and diagram graphs.
- A saved Template has a name unique in that Garden (case-insensitive), and its name cannot collide with a built-in Template name.
- Saved Templates are Garden-local: they are not shared across Gardens and do not appear in another Garden.
- In the New board menu saved Templates appear next to built-ins. With MCP, pass a Template to `create_board` by built-in id first, or by a saved Template's id or name; built-in ids are resolved first.
- Copies always get new Card, edge and diagram IDs; Frame parents and edge endpoints are remapped.
