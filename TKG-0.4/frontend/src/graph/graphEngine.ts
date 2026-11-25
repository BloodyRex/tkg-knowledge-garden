// Pure graph business logic (no Cytoscape dependency).
// Ports the 0.1 prototype's visibility, layout and edge-building algorithms,
// and emits Graph DTOs consumed by the Cytoscape adapter.
import type {
  Domain,
  KnowledgeNode,
  GraphSpec,
  GraphNodeDTO,
  GraphEdgeDTO,
  HubDTO,
  CollapseControlDTO,
  Language,
} from '../types'
import { t } from '../i18n'

export interface EngineState {
  domain: string
  mode: 'tree' | 'local'
  networkDepth: 1 | 2
  collapsed: Set<string>
  selectedId: string | null
  tag: string
  query: string
  showCrossDomain: boolean
}

const W = 1120
const H = 620

function domainMeta(domains: Domain[], id: string): Domain {
  return domains.find((d) => d.id === id) ?? domains[1] ?? { id, label: id, color: '#555b60' }
}

function matchesQuery(n: KnowledgeNode, q: string): boolean {
  const ql = q.trim().toLowerCase()
  if (!ql) return true
  return (
    n.title.toLowerCase().includes(ql) ||
    (n.englishName || '').toLowerCase().includes(ql) ||
    (n.tags || []).some((t) => t.toLowerCase().includes(ql))
  )
}

function matchesTag(n: KnowledgeNode, tag: string): boolean {
  return !tag || (n.tags || []).includes(tag)
}

export function getVisibleNodes(nodes: KnowledgeNode[], st: EngineState): KnowledgeNode[] {
  const focus = nodes.find((n) => n.id === st.selectedId)

  if (st.mode === 'local' && focus) {
    const depthMap = new Map<string, number>([[focus.id, 0]])
    const queue = [focus.id]
    while (queue.length) {
      const id = queue.shift()!
      const depth = depthMap.get(id) ?? 0
      if (depth >= Math.max(1, st.networkDepth || 1)) continue
      const current = nodes.find((n) => n.id === id)
      if (!current) continue
      const neighbors = new Set<string>([
        ...(current.relations || []),
        ...(current.parentId ? [current.parentId] : []),
      ])
      nodes.forEach((n) => {
        if (n.parentId === id || (n.relations || []).includes(id)) neighbors.add(n.id)
      })
      neighbors.forEach((nextId) => {
        if (!depthMap.has(nextId)) {
          depthMap.set(nextId, depth + 1)
          queue.push(nextId)
        }
      })
    }
    return nodes.filter(
      (n) => depthMap.get(n.id) !== undefined && matchesTag(n, st.tag) && matchesQuery(n, st.query),
    )
  }

  // Tree/universe: a collapsed ancestor hides every descendant (including the
  // selected node — selection fallback is handled by the store, not here).
  return nodes.filter((n) => {
    let ancestor = n.parentId
    let guard = 0
    while (ancestor && guard++ < 100) {
      if (st.collapsed.has(ancestor)) return false
      ancestor = nodes.find((x) => x.id === ancestor)?.parentId ?? null
    }
    const okDomain = st.domain === 'all' || n.domainId === st.domain
    return okDomain && matchesTag(n, st.tag) && matchesQuery(n, st.query)
  })
}

// ---------------------------------------------------------------------------
// ONE graph, one set of coordinates.
//
// The universe and the category tree are two views of the *same* spatial map:
// nodes are laid out once for the whole knowledge graph (per-domain lanes with
// radial rings) and every view simply projects/filters that map. A view may own
// its viewport (zoom/pan) and its filters, but never node coordinates.
// ---------------------------------------------------------------------------
export const SHARED_LAYOUT_KEY = 'shared:knowledge-graph'

interface Layout {
  positions: Map<string, { x: number; y: number }>
  hubs: HubDTO[]
  center: { x: number; y: number } // content centre (fallback anchor for unknown ids)
  width: number
  height: number
}

const LANE_PAD_X = 24
const CENTER_Y = 310
// Hub circle is 58px across (GraphAdapter `node[kind="hub"]`) — every ring must
// clear it, because the hub is a node with a radius of its own.
const HUB_R = 29
// Room a single node occupies on a ring: its own diameter plus the label space
// hanging underneath it. Spacing is therefore radius-aware: a fat node needs a
// longer arc than a thin one, and a label needs room that a bare dot does not.
const LABEL_ROOM = 52
// Two neighbouring rings must not sit closer than this (radially) or the outer
// ring's dots land on the inner ring's labels. Rings are ellipses flattened by
// RY_RATIO, so the gap is enforced on the *minor* axis and divided back out.
const RADIAL_GAP = 36
const RY_RATIO = 0.88
// Ring 0 also keeps clear of the hub: hub radius + node radius + air.
const RING0_CLEARANCE = HUB_R + 39

// Node radius by hierarchy depth. Mirrors the DTO sizing in buildGraphSpec —
// the layout must know how big a dot will be drawn before placing it.
function nodeRadiusByDepth(depth: number): number {
  return Math.max(6.5, 10 - depth * 1.5)
}

// Distance from the root of the hierarchy (depth 0 = no parent). Used for both
// node sizing and ring assignment.
function hierarchyDepths(nodes: KnowledgeNode[]): Map<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out = new Map<string, number>()
  nodes.forEach((n) => {
    let d = 0
    let p = n.parentId
    let guard = 0
    while (p && guard++ < 20) {
      d++
      p = byId.get(p)?.parentId ?? null
    }
    out.set(n.id, d)
  })
  return out
}

interface RingSpec {
  nodes: KnowledgeNode[]
  rx: number
  ry: number
}

interface Cluster {
  domain: Domain
  nodes: KnowledgeNode[]
  rings: RingSpec[]
  radius: number // outermost ring radius = half the footprint of the cluster
}

// Lay one domain out as concentric elliptical rings. Radii are derived from the
// space each ring's members actually need (arc length per node = diameter +
// label room), not from a fixed constant, and each ring clears the previous one
// by RADIAL_GAP.
function buildCluster(
  domain: Domain,
  domNodes: KnowledgeNode[],
  depths: Map<string, number>,
): Cluster {
  // Shallow nodes sit in the inner rings: the hierarchy reads outwards.
  const ordered = [...domNodes].sort((a, b) => {
    const da = depths.get(a.id) ?? 0
    const db = depths.get(b.id) ?? 0
    return da - db || a.id.localeCompare(b.id)
  })
  const groups = [ordered.slice(0, 6), ordered.slice(6, 16), ordered.slice(16)]
  const rings: RingSpec[] = []
  let previous = 0
  groups.forEach((ring, ri) => {
    if (!ring.length) return
    const arcNeed = ring.reduce(
      (sum, n) => sum + 2 * nodeRadiusByDepth(depths.get(n.id) ?? 0) + LABEL_ROOM,
      0,
    )
    const fromArc = arcNeed / (Math.PI * 2)
    const floor = ri === 0 ? RING0_CLEARANCE : 0
    const radialStep = RADIAL_GAP / RY_RATIO
    const rx = Math.max(fromArc, floor, previous ? previous + radialStep : 0)
    rings.push({ nodes: ring, rx, ry: rx * RY_RATIO })
    previous = rx
  })
  const radius = rings.reduce((m, r) => Math.max(m, r.rx), HUB_R)
  return { domain, nodes: domNodes, rings, radius }
}

function computeLayout(
  nodes: KnowledgeNode[],
  domains: Domain[],
  language: Language = 'zh',
): Layout {
  const positions = new Map<string, { x: number; y: number }>()
  const hubs: HubDTO[] = []
  const depths = hierarchyDepths(nodes)

  const activeDomains = domains.filter((d) => d.id !== 'all')
  // Cluster footprint is derived from the FULL node set of each domain, never
  // from the filtered/visible subset — filtering must not move a single node.
  const clusters = activeDomains.map((d) =>
    buildCluster(
      d,
      nodes.filter((n) => n.domainId === d.id),
      depths,
    ),
  )

  // Lanes are sized by what their cluster needs (radius-aware), then any spare
  // width is shared out by √(node count). When the clusters together need more
  // room than the base model space, the model space grows instead of letting
  // domains overlap — fit() normalises the viewport either way.
  const laneNeeds = clusters.map((c) => Math.max(2 * c.radius + 2 * LANE_PAD_X, 2 * (HUB_R + 40)))
  const totalNeed = laneNeeds.reduce((a, b) => a + b, 0) || 1
  const usableWidth = Math.max(W - LANE_PAD_X * 2, totalNeed)
  const weights = clusters.map((c) => Math.sqrt(Math.max(1, c.nodes.length)))
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1
  const spare = usableWidth - totalNeed

  let laneLeft = LANE_PAD_X
  clusters.forEach((cluster, i) => {
    const laneW = laneNeeds[i] + (spare > 0 ? (spare * weights[i]) / totalWeight : 0)
    const laneCenterX = laneLeft + laneW / 2
    const { domain: dom } = cluster
    hubs.push({
      id: `hub:${dom.id}`,
      domainId: dom.id,
      label: t(dom.label, language),
      color: dom.color,
      x: laneCenterX,
      y: CENTER_Y,
      count: cluster.nodes.length,
    })
    cluster.rings.forEach((ring, ri) => {
      ring.nodes.forEach((node, idx) => {
        const angle = (idx / Math.max(ring.nodes.length, 1)) * Math.PI * 2 - Math.PI / 2 + ri * 0.19
        positions.set(node.id, {
          x: laneCenterX + Math.cos(angle) * ring.rx,
          y: CENTER_Y + Math.sin(angle) * ring.ry,
        })
      })
    })
    laneLeft += laneW
  })

  return {
    positions,
    hubs,
    center: { x: laneLeft / 2, y: CENTER_Y },
    width: laneLeft,
    height: H,
  }
}

export function buildGraphSpec(
  nodes: KnowledgeNode[],
  domains: Domain[],
  st: EngineState,
  language: Language = 'zh',
): GraphSpec {
  const view: GraphSpec['view'] =
    st.domain === 'all' && st.mode === 'tree' ? 'universe' : st.mode === 'local' ? 'local' : 'tree'
  const layoutKey = SHARED_LAYOUT_KEY

  const visible = getVisibleNodes(nodes, st)
  // Layout the whole graph once; a view only filters it.
  const shared = computeLayout(nodes, domains, language)
  const positions = shared.positions
  const visibleDomainIds = new Set(visible.map((n) => n.domainId))
  const hubs = view === 'local' ? [] : shared.hubs.filter((h) => visibleDomainIds.has(h.domainId))
  const visibleSet = new Set(visible.map((n) => n.id))
  const nodeMap = new Map(nodes.map((n) => [n.id, n]))

  // Focus neighbourhood (used for focus-mode dimming in tree/universe only).
  const focusNode = nodes.find((n) => n.id === st.selectedId)
  const focusIds = new Set<string>([st.selectedId ?? '', ...(focusNode?.relations ?? [])])
  if (focusNode) {
    nodes.forEach((n) => {
      if (n.parentId === focusNode.id || focusNode.parentId === n.id) focusIds.add(n.id)
    })
  }

  // Local-network depth (for 1-hop / 2-hop sizing).
  const localDepth = new Map<string, number>()
  if (view === 'local' && st.selectedId) {
    localDepth.set(st.selectedId, 0)
    const q = [st.selectedId]
    while (q.length) {
      const id = q.shift()!
      const d = localDepth.get(id) ?? 0
      if (d >= 2) continue
      const cur = nodeMap.get(id)
      if (!cur) continue
      const next = new Set<string>([
        ...(cur.relations || []),
        ...(cur.parentId ? [cur.parentId] : []),
      ])
      nodes.forEach((n) => {
        if (n.parentId === id || (n.relations || []).includes(id)) next.add(n.id)
      })
      next.forEach((x) => {
        if (!localDepth.has(x)) {
          localDepth.set(x, d + 1)
          q.push(x)
        }
      })
    }
  }

  const displayLabel = (n: KnowledgeNode) =>
    language === 'en' ? n.englishName || n.title : n.title

  // Vertical label anchor: every view is a radial cluster of the shared map, so
  // labels point outward from the cluster centre. The local view re-centres on
  // the focus node, hence H/2.
  const centreY = view === 'local' ? H / 2 : CENTER_Y

  // Pre-compute depth for every node (distance from root via parentId), once,
  // for the whole graph. Used for tier/sizing, ring assignment (in the layout)
  // and for filtering relation edges to the "near principle".
  const depths = hierarchyDepths(nodes)

  const nodeDTOs: GraphNodeDTO[] = visible.map((n) => {
    const pos = positions.get(n.id) ?? shared.center
    const selected = n.id === st.selectedId
    const isRoot = !n.parentId
    const hop = view === 'local' ? (localDepth.get(n.id) ?? 0) : undefined
    const depth = depths.get(n.id) ?? 0

    // Hub is the largest "center" node; knowledge nodes shrink with depth.
    let radius: number
    if (view === 'local') {
      radius = hop === 0 ? 12 : hop === 1 ? 8 : 6
    } else {
      radius = Math.max(6.5, 10 - depth * 1.5)
    }
    if (selected) radius += 1.5

    return {
      id: n.id,
      label: displayLabel(n),
      domainId: n.domainId,
      color: domainMeta(domains, n.domainId).color,
      isRoot,
      hasChildren: nodes.some((x) => x.parentId === n.id),
      stage: n.stage,
      x: pos.x,
      y: pos.y,
      size: radius * 2,
      depth,
      hop,
      selected,
      focused: focusIds.has(n.id),
      labelSide: view !== 'tree' && pos.y < centreY ? 'top' : 'bottom',
    }
  })

  // Collapse controls (tree view only; not universe).
  const controls: CollapseControlDTO[] = []
  if (view === 'tree') {
    nodeDTOs.forEach((n) => {
      if (!n.hasChildren) return
      controls.push({
        id: `ctl:${n.id}`,
        nodeId: n.id,
        collapsed: st.collapsed.has(n.id),
        x: n.x + n.size / 2 + 8,
        y: n.y - n.size / 2 - 6,
      })
    })
  }

  // Edge DTOs.
  const edges: GraphEdgeDTO[] = []
  const drawnPairs = new Set<string>()

  // Spoke edges: REMOVED — previously connected hub→every visible member of that domain,
  // causing all nodes to visually "radiate" to the center. New logic below relies on
  // parent/child (hierarchy) edges and depth‑filtered relation edges only.
  // // Spoke edges: hub → every visible member of that domain.
  // for (const hub of hubs) {
  //   for (const n of visible) {
  //     if (n.domainId !== hub.domainId) continue
  //     edges.push({
  //       id: `spoke-${hub.id}-${n.id}`,
  //       source: hub.id,
  //       target: n.id,
  //       kind: 'spoke',
  //       color: hub.color,
  //       crossDomain: false,
  //     })
  //   }
  // }
  // Spoke edges for depth=1 nodes only (first-level connection to center).
  // Implements the "near principle": only nodes at depth 1 connect to the hub center.
  for (const hub of hubs) {
    for (const n of visible) {
      const nDepth = depths.get(n.id) ?? 0
      if (nDepth !== 1) continue
      if (n.domainId !== hub.domainId) continue
      edges.push({
        id: `spoke-${hub.id}-${n.id}`,
        source: hub.id,
        target: n.id,
        kind: "spoke",
        color: hub.color,
        crossDomain: false,
      })
    }
  }


  for (const n of visible) {
    if (n.parentId && visibleSet.has(n.parentId)) {
      edges.push({
        id: `h-${n.parentId}-${n.id}`,
        source: n.parentId,
        target: n.id,
        kind: 'hierarchy',
        color: domainMeta(domains, n.domainId).color,
        crossDomain: false,
        incidentToSelected: n.id === st.selectedId || n.parentId === st.selectedId,
      })
    }
    for (const r of n.relations || []) {
      if (!visibleSet.has(r) || r === n.parentId || n.parentId === r) continue
      // Near‑principle filter: only connect nodes whose depth differs by at most 1.
      const depthDiff = Math.abs((depths.get(n.id) ?? 0) - (depths.get(r) ?? 0))
      if (depthDiff > 1) continue
      const pairKey = [n.id, r].sort().join('::')
      if (drawnPairs.has(pairKey)) continue
      drawnPairs.add(pairKey)
      const target = nodeMap.get(r)
      const crossDomain = !!target && target.domainId !== n.domainId
      if (view === 'universe' && crossDomain && !st.showCrossDomain) continue
      edges.push({
        id: `r-${pairKey}`,
        source: n.id,
        target: r,
        kind: 'relation',
        color: crossDomain ? '#D9485F' : '#b4b7ad',
        crossDomain,
        incidentToSelected: n.id === st.selectedId || r === st.selectedId,
      })
    }
  }

  return { view, layoutKey, hubs, nodes: nodeDTOs, controls, edges }
}
