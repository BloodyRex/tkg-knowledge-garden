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

// Unique layout identity — the single place that derives a layoutKey so the
// adapter and any consumer agree without duplicating the string.
export function layoutKeyFor(st: EngineState, view: GraphSpec['view']): string {
  if (view === 'universe') return 'universe:all'
  if (view === 'tree') return `tree:${st.domain}`
  return `local:${st.domain}:${st.selectedId ?? ''}:${st.networkDepth ?? 1}`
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

interface Layout {
  positions: Map<string, { x: number; y: number }>
  hubs: HubDTO[]
}

function computeLayout(
  visible: KnowledgeNode[],
  domains: Domain[],
  st: EngineState,
): Layout {
  const positions = new Map<string, { x: number; y: number }>()
  const hubs: HubDTO[] = []

  // 1. Local network: focus centred, neighbours in rings.
  if (st.mode === 'local' && st.selectedId) {
    positions.set(st.selectedId, { x: W / 2, y: H / 2 })
    const others = visible.filter((n) => n.id !== st.selectedId)
    const depth = new Map<string, number>([[st.selectedId, 0]])
    const queue = [st.selectedId]
    while (queue.length) {
      const id = queue.shift()!
      const d = depth.get(id) ?? 0
      const cur = visible.find((n) => n.id === id)
      if (!cur) continue
      const next = new Set<string>([
        ...(cur.relations || []),
        ...(cur.parentId ? [cur.parentId] : []),
      ])
      visible.forEach((n) => {
        if (n.parentId === id || (n.relations || []).includes(id)) next.add(n.id)
      })
      next.forEach((x) => {
        if (!depth.has(x)) {
          depth.set(x, d + 1)
          queue.push(x)
        }
      })
    }
    const groups = new Map<number, KnowledgeNode[]>()
    others.forEach((n) => {
      const d = Math.min(2, depth.get(n.id) ?? 1)
      if (!groups.has(d)) groups.set(d, [])
      groups.get(d)!.push(n)
    })
    groups.forEach((arr, d) => {
      arr.forEach((node, idx) => {
        const angle = (idx / Math.max(arr.length, 1)) * Math.PI * 2 - Math.PI / 2 + (d === 2 ? 0.16 : 0)
        const radius = d === 1 ? 158 : 258
        positions.set(node.id, {
          x: W / 2 + Math.cos(angle) * radius,
          y: H / 2 + Math.sin(angle) * radius,
        })
      })
    })
    return { positions, hubs }
  }

  // 2. Universe / Tree: per-domain lanes.
  const activeDomains =
    st.domain === 'all' ? domains.filter((d) => d.id !== 'all') : domains.filter((d) => d.id === st.domain)
  const padX = st.domain === 'all' ? 24 : 56
  const usableWidth = W - padX * 2

  if (st.domain === 'all') {
    // Universe: radial clusters, with lane width and cluster radius sized by
    // each domain's node count (larger domains get more room, no overlap).
    const counts = activeDomains.map((d) => visible.filter((n) => n.domainId === d.id).length)
    const weights = counts.map((c) => Math.sqrt(Math.max(1, c)))
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1
    const centerY = 310
    let laneLeft = padX
    activeDomains.forEach((dom, i) => {
      const laneW = (usableWidth * weights[i]) / totalWeight
      const laneCenterX = laneLeft + laneW / 2
      const domNodes = visible.filter((n) => n.domainId === dom.id)
      hubs.push({
        id: `hub:${dom.id}`,
        domainId: dom.id,
        label: dom.label,
        color: dom.color,
        x: laneCenterX,
        y: centerY,
        count: domNodes.length,
      })
      const ordered = [...domNodes].sort((a, b) => a.id.localeCompare(b.id))
      const rings = [ordered.slice(0, 8), ordered.slice(8, 20), ordered.slice(20)]
      const maxR = Math.max(46, laneW / 2 - 14)
      const radii = [0.42, 0.72, 0.98].map((f) => f * maxR)
      rings.forEach((ring, ri) => {
        if (!ring.length) return
        const rx = radii[ri]
        const ry = radii[ri] * 0.82
        ring.forEach((node, idx) => {
          const angle = (idx / Math.max(ring.length, 1)) * Math.PI * 2 - Math.PI / 2 + ri * 0.19
          positions.set(node.id, {
            x: laneCenterX + Math.cos(angle) * rx,
            y: centerY + Math.sin(angle) * ry,
          })
        })
      })
      laneLeft += laneW
    })
    return { positions, hubs }
  }

  // Tree: single domain.
  const laneWidth = usableWidth
  activeDomains.forEach((dom) => {
    const laneCenterX = padX + laneWidth / 2
    const domNodes = visible.filter((n) => n.domainId === dom.id)
    if (domNodes.length === 0) return
    hubs.push({
      id: `hub:${dom.id}`,
      domainId: dom.id,
      label: dom.label,
      color: dom.color,
      x: laneCenterX,
      y: 44,
      count: domNodes.length,
    })
    const nodeSet = new Set(domNodes.map((n) => n.id))
    const childrenMap = new Map<string, KnowledgeNode[]>()
    const roots: KnowledgeNode[] = []
    domNodes.forEach((n) => childrenMap.set(n.id, []))
    domNodes.forEach((n) => {
      if (n.parentId && nodeSet.has(n.parentId) && n.parentId !== n.id) {
        childrenMap.get(n.parentId)!.push(n)
      } else {
        roots.push(n)
      }
    })

    const weightCache = new Map<string, number>()
    const visiting = new Set<string>()
    const getWeight = (nodeId: string): number => {
      if (weightCache.has(nodeId)) return weightCache.get(nodeId)!
      if (visiting.has(nodeId)) return 1
      visiting.add(nodeId)
      const kids = childrenMap.get(nodeId) ?? []
      const w = kids.length === 0 ? 1 : kids.reduce((s, k) => s + getWeight(k.id), 0)
      visiting.delete(nodeId)
      weightCache.set(nodeId, w)
      return w
    }

    const totalWeight = roots.reduce((s, r) => s + getWeight(r.id), 0) || 1
    const innerPad = 28
    const treeSpan = Math.max(80, laneWidth - innerPad * 2)
    const startY = 92
    const levelGapY = 138

    const placeSubtree = (node: KnowledgeNode, depth: number, xStart: number, xEnd: number) => {
      const x = (xStart + xEnd) / 2
      positions.set(node.id, { x, y: startY + depth * levelGapY })
      const kids = childrenMap.get(node.id) ?? []
      if (kids.length === 0) return
      const pw = getWeight(node.id)
      let cursor = xStart
      kids.forEach((kid) => {
        const kw = getWeight(kid.id)
        const share = (kw / pw) * (xEnd - xStart)
        placeSubtree(kid, depth + 1, cursor, cursor + share)
        cursor += share
      })
    }

    let rootCursor = padX + innerPad
    roots.forEach((root) => {
      const rw = getWeight(root.id)
      const share = (rw / totalWeight) * treeSpan
      placeSubtree(root, 0, rootCursor, rootCursor + share)
      rootCursor += share
    })
  })

  return { positions, hubs }
}

export function buildGraphSpec(
  nodes: KnowledgeNode[],
  domains: Domain[],
  st: EngineState,
  language: Language = 'zh',
): GraphSpec {
  const view: GraphSpec['view'] =
    st.domain === 'all' && st.mode === 'tree' ? 'universe' : st.mode === 'local' ? 'local' : 'tree'
  const layoutKey = layoutKeyFor(st, view)

  const visible = getVisibleNodes(nodes, st)
  const { positions, hubs } = computeLayout(visible, domains, st)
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

  const nodeDTOs: GraphNodeDTO[] = visible.map((n) => {
    const pos = positions.get(n.id) ?? { x: W / 2, y: H / 2 }
    const selected = n.id === st.selectedId
    const isRoot = !n.parentId
    const hop = view === 'local' ? (localDepth.get(n.id) ?? 0) : undefined

    // Hierarchy depth (distance from root) for level-based sizing.
    let depth = 0
    let p = n.parentId
    while (p) {
      depth++
      p = nodeMap.get(p)?.parentId ?? null
      if (depth > 20) break
    }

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
      hop,
      selected,
      focused: focusIds.has(n.id),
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

  // Spoke edges: hub → members (universe: every member; tree: root nodes only).
  for (const hub of hubs) {
    for (const n of visible) {
      if (n.domainId !== hub.domainId) continue
      if (view === 'tree' && n.parentId) continue
      edges.push({
        id: `spoke-${hub.id}-${n.id}`,
        source: hub.id,
        target: n.id,
        kind: 'spoke',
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
