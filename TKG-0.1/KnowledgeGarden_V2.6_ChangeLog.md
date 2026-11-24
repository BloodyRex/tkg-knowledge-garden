# Knowledge Garden V2.6 — Change Log

## Added
- Explicit **Universe / Tree / Network** view controls.
- Universe radial domain clusters with five integrated, clickable category hubs and in-node counts.
- Optional cross-domain relationship display in Universe.
- Tree branch collapse/expand controls.
- Network 1-hop / 2-hop depth selector, including cross-domain traversal.
- Focus-current-node mode to visually de-emphasize unrelated nodes.
- Clickable generic relationship lines with explanatory feedback.
- Keyboard activation for graph nodes, category hubs, and collapse controls.
- More consistent domain palette and improved contrast for the yellow History & Culture hub.

## Improved
- Balanced label reveal: selected and directly related nodes can remain labeled at lower zoom.
- Second-hop network nodes are smaller and subdued.
- Animation loop now has an idle stop condition, a hard time cap, and page-visibility suspension.
- Layout persistence moves to `kg_v26_graph_layout`, with automatic fallback migration from `kg_v25_graph_layout`; relative offsets remain the storage model.

## Preserved
- Existing node records, `parentId`, `relations`, favorites, inbox/review, list view, editing, deletion, bilingual toggle, theme toggle, and localStorage data keys.
- V2.5 is not overwritten.

## Deferred intentionally
- Typed relationship-object migration.
- Tree drag-and-drop reparenting and undo/redo.
- AI relation discovery / review queue integration for edges.
- Automatic knowledge path and Timeline view.
