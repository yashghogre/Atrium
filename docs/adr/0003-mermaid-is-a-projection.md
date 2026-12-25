# Mermaid is a projection of the diagram graph

Every diagram is stored as a typed graph with stable node and edge IDs. Mermaid is generated from that graph for agents and exports; edited Mermaid text is parsed, compared by ID and applied as a diff that keeps the positions of untouched shapes. We chose this over storing Mermaid (or D2) directly because Mermaid has no positions, drops icons and decorations in many viewers, and does not round-trip reliably. v1 edits flowchart, architecture and freeform natively; sequence, ER, BPMN and class diagrams import from Mermaid and render read-only.

## Consequences

- GIF decorations and layout stay canvas-only; Mermaid export carries only an optional `%% gif` comment.
- Mermaid icon shapes need the icon-pack plugin in other viewers; the canvas is the visual source of truth.
