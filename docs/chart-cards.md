# Chart cards

Rules implemented in `packages/core/src/charts.ts` and `packages/core/src/cards.ts`,
rendered as native SVG in `apps/web/src/ChartCard.tsx` and edited in the inspector
by `apps/web/src/ChartEditor.tsx`.

## Body shape

A Chart Card has `kind: "chart"` and stores its own inline data in `body`:

```json
{
  "chartType": "bar",
  "columns": ["Stage", "Count"],
  "rows": [
    { "label": "Plan", "value": 4 },
    { "label": "Build", "value": 7 }
  ]
}
```

- `chartType` is exactly `bar`, `line` or `pie`.
- `columns` is exactly two column names: the label column then the value column.
- `rows` is an array of `{ label, value }` objects: `label` is a string and `value` is a finite number.
- A Chart Card does not link to a separate table Card and has no `text` field. Table Cards stay separate.
- Creating a Chart Card requires a complete `body`; updating it replaces the whole `body` with a complete
  object. Patches that omit `body` keep the stored chart data (so moving, resizing or changing status works).

## Validation

All writes go through the same strict schema on HTTP and MCP (`create_nodes`, `update_nodes`, `get_node`).
Invalid data fails with the structured error code `invalid` (HTTP 400) and is never persisted; a rejected
update leaves the stored rev and body unchanged.

- `chartType` must be exactly `bar`, `line` or `pie`.
- `columns` must have exactly two string names. Names are trimmed; names that are empty after trimming are
  rejected, as are names longer than 80 characters.
- `rows` must contain at least one row and at most 100 rows. An empty `rows` array is rejected: a Chart Card
  always has data to show. Add a row and give it a label and value instead.
- Each row must be an object with only `label` and `value`. `label` is trimmed, must be non-empty and at most
  80 characters. `value` must be a JSON number that is finite (no strings, booleans, null, NaN or Infinity).
- **Pie:** every value must be zero or greater, and the values must add up to a finite positive total (all
  zeros is rejected). Zero-valued slices are allowed when another slice is positive, but are not drawn.
  Negative pie values are rejected.
- **Bar and line:** zero and negative finite values are allowed.
- Unknown fields on the body or on a row are rejected.

## Rendering and editing

- Bar, line and pie charts render as SVG from the stored data alone, in the dark theme, with every label and
  value shown and an accessible `img` role and text summary.
- The slide-in inspector edits the chart type, the two column names and the row table (add and remove rows).
  Edits use the same validation rules locally; invalid input shows a message, is not sent and does not change
  the stored chart. Valid edits save through the normal Card patch route and persist across reloads.
- New Chart Cards inserted from the toolbar start with a valid default bar chart.
