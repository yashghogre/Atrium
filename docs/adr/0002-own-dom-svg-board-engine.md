# Own DOM/SVG board engine, not Excalidraw or tldraw

We build the board on a CSS-transform camera with HTML cards and SVG diagrams instead of embedding the Excalidraw or tldraw SDK. The product is card-first (rich notes, media, portals, live Mermaid) and needs interactions neither library ships (partial freehand erasing, GIF decorations, in-place Mermaid editing, agent presence and revision-based merges). Excalidraw also lacks partial erasing, and tldraw needs a commercial license for production use. Excalidraw JSON remains an import/export format.
