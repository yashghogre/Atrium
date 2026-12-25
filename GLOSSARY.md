# Atrium

Atrium is a local-first visual workspace where one person and their coding agents plan, understand, and track project work together on shared boards.

## Language

**Atrium**:
The product: a local-first workspace of gardens where a person and coding agents plan, understand, and track project work.
_Avoid_: Garden Board, the app

**Garden**:
The top-level workspace for one project. A garden owns its spaces and boards and belongs to one project folder.
_Avoid_: workspace, project, sheet

**Space**:
A fixed sidebar grouping of boards in a garden: Map, Brain, Work, Inbox, Archive.
_Avoid_: section, folder, category

**Board**:
One canvas inside a space, with a type: map, brain, plan, research, or decision. Boards never nest.
_Avoid_: canvas, page, sheet, sub-board

**Card**:
Any item placed on a board, such as a note, question, decision, source, diagram, image, or portal.
_Avoid_: node, object, element

**Map board**:
The single board in a garden's Map space. It is created with the garden and cannot be archived.
_Avoid_: home board, overview board

**Inbox board**:
The single board in a garden's Inbox space. Quick captures and unfiled agent findings land there.
_Avoid_: inbox, dump board

**Archive**:
The space that holds archived boards. A finished board moves there whole and stays searchable.
_Avoid_: trash, bin

**Frame**:
A named visual group of cards on a single board. A frame is not navigable and never appears in the sidebar as a board; board frames do not nest, and a card belongs to at most one frame.
_Avoid_: container, section, sub-board

**Portal**:
A card that links to another board.
_Avoid_: sub-board link, shortcut

**Template**:
Starter content copied when a new board is created. Templates are snapshots, not live links; built-in templates and user-saved templates both appear in the New board menu.
_Avoid_: preset, layout

**Status**:
A card's optional work state: todo, in progress, blocked, or done.
_Avoid_: stage, column

**Source link**:
An optional pointer from a card to a code path or document, with the commit it was last verified at.
_Avoid_: reference, attachment

**Asset**:
A media item stored once by its content and referenced by any number of cards or decorations. Identical bytes are stored once and linked.
_Avoid_: file, attachment, blob

**Temporary board**:
A board flagged to move to Archive after 7 days without activity unless someone keeps it. Keeping it clears the flag and leaves it as a normal board.
_Avoid_: scratch board, draft board

**Board order**:
A board's position in its space's sidebar list. Users can move boards up or down in that list.
_Avoid_: rank, priority
