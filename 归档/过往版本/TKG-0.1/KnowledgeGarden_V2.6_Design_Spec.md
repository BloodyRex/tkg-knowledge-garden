# Knowledge Garden V2.6 — Design & Interaction Specification

## Product direction
- Visual language: Bauhaus geometry + scientific information visualization + restrained organic motion.
- Information density: balanced; reveal labels progressively by zoom and focus.
- Preserve the V2.5 single-file architecture, current data model, SVG rendering, existing node editor, favorites, inbox/review workflow, and localStorage persistence.

## View architecture
1. **Universe** (`domain=all`, `mode=tree`): five domain hubs integrated into radial clusters. Domain hubs are top-level interactive nodes; click to enter a domain. Internal links remain visible; cross-domain links are opt-in.
2. **Tree** (`domain=<domain>`, `mode=tree`): preserve actual `parentId` hierarchy. A small +/- affordance collapses or expands descendants. This changes visibility only; it does not rewrite parent relationships.
3. **Network** (`mode=local`): selected note is central. First-hop neighbors form the inner ring; second-hop neighbors form a larger, visually subdued ring. Depth selector supports 1-hop and 2-hop. Local traversal may cross domain boundaries.

## Visual tokens
- Domain colors: Natural Science `#087F5B`; Technology & AI `#2457C5`; History & Culture `#E0A000`; Economics & Finance `#7441A6`; Humanities & Society `#D9485F`.
- Neutral colors: ink `#202321`; muted `#747A75`; line `#C9CBC2`; paper `#F2F0E8`.
- Domain color communicates category, not importance. Selection uses a consistent outline/halo. Yellow category hub uses dark text for contrast.
- Node hierarchy: domain hubs 94px diameter; topic/root nodes larger than ordinary nodes; second-hop network nodes smaller and lower opacity.
- Labels are progressively revealed with zoom; selected and directly related nodes can remain labeled at lower zoom.
- Hierarchy edges are solid; generic `relations` remain neutral dashed/curved lines. Do not infer causality/similarity from untyped relations.

## Interaction rules
- Hover: modest emphasis; no disruptive motion.
- Select/click node: open shared detail drawer.
- Drag node: move spatial position only; release triggers damped neighbor response and persists layout.
- Click domain hub: enter category Tree view.
- Tree +/- control: collapse/expand descendants without deleting or changing data.
- Network depth: 1-hop default; 2-hop opt-in.
- Cross-domain toggle: visible in Universe; reveals cross-domain links only when enabled.
- Focus toggle: dims nodes outside selected node's immediate neighborhood.
- Relationship line: click to select the source node and expose a generic relation notice.
- Keyboard: graph nodes and domain hubs support Enter/Space; collapse controls are keyboard-operable.

## Motion and persistence
- Layout offsets are saved under `kg_v26_graph_layout`; on first V2.6 launch, existing `kg_v25_graph_layout` offsets are used as a migration fallback so previous manual positioning is not discarded.
- Physics animation is now event-driven and has an idle/timeout stop condition; hidden tabs suspend it.
- `prefers-reduced-motion` disables node breathing animation.
- Layout offsets remain relative to structural positions; original node records and relations are not migrated.

## Compatibility and scope boundaries
- Existing `parentId` and `relations` data remain authoritative.
- V2.6 does not migrate relations to typed edge objects. Generic links must not be labeled as causal, similar, or contrastive without explicit source data.
- Tree drag-and-drop reparenting, undo history, AI relation suggestions, path-finding, and Timeline are deferred to later versions.
- V2.6 does not add external libraries or replace the existing data architecture.
