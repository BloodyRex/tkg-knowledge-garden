# Knowledge Garden V2.6 — Test Report

## Automated checks performed
- JavaScript syntax compilation: **PASS** for all inline scripts using Node.js `new Function`.
- Chromium headless DOM/runtime smoke test: **PASS** using an isolated in-memory localStorage shim and blocked external requests (the app's CDN Tailwind bootstrap was stubbed for this test).
- Initial Universe render: **PASS** — 39 knowledge nodes and 5 domain hubs rendered.
- Universe → Tree transition: **PASS** — selected domain resolved to Technology & AI and 8 nodes rendered before collapse.
- Tree collapse: **PASS** — node count changed from 8 to 4 after collapsing a populated branch.
- Network depth: **PASS** — 1-hop rendered 5 nodes; 2-hop rendered 9 nodes in the smoke-test dataset.
- Cross-domain / focus controls: **PASS** — both controls toggled their `aria-pressed` state.
- Return to Universe: **PASS** — all 5 domain hubs rendered again.
- HTML structure: **PASS** — parsed successfully; 79 unique IDs and no duplicate IDs.
- Legacy layout migration: **IMPLEMENTED** — V2.6 reads V2.5 layout offsets when the V2.6 key is not yet present.
- Browser page errors during final smoke test: **0**.

## Environment notes
- The smoke test used Chromium with an in-memory localStorage shim because the isolated test document has an opaque origin. External Tailwind and Google Fonts requests were blocked in the test harness; therefore the test validates DOM behavior and JavaScript interactions, not final CDN typography or pixel-perfect styling.
- The actual standalone HTML still references Tailwind CDN and Google Fonts, as the V2.5 baseline did. A normal browser session with network access will load those assets.

## Known scope limits
- No automated stress benchmark at 100/300 nodes was performed.
- Dragging persists node positions, but Tree drag does not change `parentId` or move nodes between categories.
- Relationship data remains untyped; only hierarchy and generic association are rendered.
- Manual visual review at desktop and mobile breakpoints is still recommended before treating this as a production release.
