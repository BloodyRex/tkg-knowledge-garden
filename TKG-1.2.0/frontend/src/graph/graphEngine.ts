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
    // 局部网络严格限定在焦点词条所属领域：跨领域关系留在「跨领域关联」
    // 或详情页的关联列表里，避免“全部领域 + 局部网络”变成一团红线。
    const localDomain = focus.domainId
    return nodes.filter(
      (n) =>
        depthMap.get(n.id) !== undefined &&
        n.domainId === localDomain &&
        matchesTag(n, st.tag) &&
        matchesQuery(n, st.query),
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
  ringOf: Map<string, number> // nodeId → ring index (0 = innermost ring), the eye's distance from the hub
  center: { x: number; y: number } // content centre (fallback anchor for unknown ids)
  width: number
  height: number
}

// ---------------------------------------------------------------------------
// 0.5: nine domains live in a 3×3 field.
//
// One horizontal lane per domain stopped working at nine domains — the model
// space stretched to ~2300px wide, zooming out to ~0.5× and leaving most of a
// 16:10 canvas empty. Cells use the canvas the way a grid does: every domain
// keeps its own cluster, and the clusters sit in reading order.
// ---------------------------------------------------------------------------
const MODEL_PAD = 32
// Air between two neighbouring cells, so two clusters never touch.
const GRID_GAP = 26
// Hub circle is 58px across (GraphAdapter `node[kind="hub"]`) — every ring must
// clear it, because the hub is a node with a radius of its own.
const HUB_R = 29
// Room a single node occupies on a ring: its own diameter plus the label space
// hanging underneath it. Spacing is therefore radius-aware: a fat node needs a
// longer arc than a thin one, and a label needs room that a bare dot does not.
const LABEL_ROOM = 58
// Minimum distance between two neighbouring levels. Levels are ellipses
// flattened by RY_RATIO, so the step is enforced on the *minor* axis and divided
// back out. Children must read as "outside their parent", never as a neighbour.
const RADIAL_STEP = 40
// 1.0 = 正圆。上一版用 0.88 把簇压成椭圆，结果「屏幕上的实际距离」不再等于层级
// 半径：一个 90° 方向的三级节点（0.88r）可能比水平方向的二级节点更靠近中心，
// 层级在视觉上就混了。既然要求以「到中心的实际距离」判定层级，就不能再压扁。
const RY_RATIO = 1
// Ring 0 also keeps clear of the hub: hub radius + node radius + air.
const RING0_CLEARANCE = HUB_R + 39
// A cell never gets smaller than this, even when its domain is nearly empty.
const CELL_MIN = 2 * (HUB_R + 46)

// Node radius by hierarchy depth. Mirrors the DTO sizing in buildGraphSpec —
// the layout must know how big a dot will be drawn before placing it.
// 一级（挂在 Hub 上的分支/顶层概念）是视觉重心，给足体积；一级以下逐级收小，
// 让「层级」不只体现在半径上，也体现在节点尺寸上。
function nodeRadiusByDepth(depth: number): number {
  if (depth <= 0) return 13
  if (depth === 1) return 8
  if (depth === 2) return 6.5
  return 5.5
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

// Radial dendrogram per domain ------------------------------------------------
//
// Level → radius, subtree → angular wedge. A domain's roots share the full
// circle in proportion to how many nodes hang under each; every node sits in the
// middle of its own wedge, so children are always angularly inside their parent
// and exactly one ring further out. That is the property the old "slice the
// sorted list into rings" layout could not give: a child could land on the
// opposite side of the hub from its parent, and the hierarchy edges crossed the
// whole cluster. Crossings — not node count — are what made 126 nodes look messy.

// ===========================================================================
// 自适应分层径向布局（0.5.x 二次优化）
//
// 结构：领域 Hub → 一级 → 二级 → …，子树占一个扇区，节点偏离中心的距离 = 层级。
// 与上一版的差别（全部数据驱动，无随机数，坐标可复现）：
//
//   1. 半径不再只由层级决定。每个分支按自己的规模（后代数）向外偏置，大分支
//      自然外扩、小分支保持紧凑；偏置沿子孙累加，所以分支内部的层间距不变。
//   2. 每层的基础半径由该层**真实的最小角度间隙**反解（arcUnit / minGap），
//      拥挤的层自动外推，稀疏的层贴着父层 —— 不再“按节点数估一个圆”。
//   3. 半径与角度互相迭代：角度定了算半径，半径定了再松弛角度，三轮收敛。
//   4. 父子关系是局部集群的主因：叶子节点被强力拉向父节点，大子树保留自己的
//      扇区中心；同时父节点被拉向子节点角度的均值（扇面以父节点为轴对称）。
//   5. 每个节点被约束在自己的扇区内（允许少量外扩），因此不会产生交叉。
// ===========================================================================

interface TreeNode {
  node: KnowledgeNode
  depth: number
  children: TreeNode[]
  leaves: number // 1 = 叶子；否则子节点 leaves 之和
}

// 相邻两层的基础间距。必须大于「节点直径 + 标签高度」，否则父子的标签会互压
// （上一版 40px，实测 2 对父子标签重叠）。
const RADIAL_BASE = 40
// 分支外扩：offset = min(OFFSET_CAP, OFFSET_PER_LOG * log2(leaves))
//
// 关键约束：外扩量必须小于层间距，否则「大分支的一级节点」会被推到「小分支的
// 二级节点」外侧 —— 上一版 RADIAL_BASE=40 而累计外扩上限 39，两个层级实际只差
// 1px，实测已经出现径向交错。现在外扩封顶 18，层间距 40，最小间隔 22px。
const OFFSET_PER_LOG = 6
const OFFSET_CAP = 18
// 单轮迭代里，一层半径最多比基础值多长这么多（防止一对过近的兄弟把整层撑爆）
const LEVEL_GROWTH_CAP = 22
// 角度松弛：迭代次数、父子牵引、扇形对中、扇区允许外扩比例
const RELAX_PASSES = 28
const PARENT_PULL = 0.16
const FAN_CENTER_PULL = 0.12
const WEDGE_BLEED = 0.2
const TWO_PI = Math.PI * 2

function buildDomainTree(domNodes: KnowledgeNode[]): TreeNode[] {
  const inDomain = new Set(domNodes.map((n) => n.id))
  const sorted = [...domNodes].sort((a, b) => a.id.localeCompare(b.id))
  const childrenOf = new Map<string, KnowledgeNode[]>()
  const roots: KnowledgeNode[] = []
  for (const n of sorted) {
    if (n.parentId && n.parentId !== n.id && inDomain.has(n.parentId)) {
      const arr = childrenOf.get(n.parentId) ?? []
      arr.push(n)
      childrenOf.set(n.parentId, arr)
    } else {
      roots.push(n)
    }
  }
  const placed = new Set<string>()
  const make = (n: KnowledgeNode, depth: number): TreeNode => {
    placed.add(n.id)
    const kids = (childrenOf.get(n.id) ?? [])
      .filter((c) => !placed.has(c.id))
      .map((c) => make(c, depth + 1))
    const leaves = kids.length ? kids.reduce((s, k) => s + k.leaves, 0) : 1
    return { node: n, depth, children: kids, leaves }
  }
  const tree = roots.map((r) => make(r, 0))
  for (const n of sorted) if (!placed.has(n.id)) tree.push(make(n, 0))
  return tree
}

function walkTree(tree: TreeNode[], fn: (t: TreeNode, parent: TreeNode | null) => void): void {
  const step = (t: TreeNode, parent: TreeNode | null) => {
    fn(t, parent)
    t.children.forEach((c) => step(c, t))
  }
  tree.forEach((t) => step(t, null))
}

// 分支外扩量：随子树规模对数增长。1 个叶子 = 0，2 个 ≈ 7，4 个 ≈ 14，8 个 ≈ 21，
// 16 个以上封顶 26。沿祖先累加，分支整体外移而不改变其内部层间距。
function branchOffsets(tree: TreeNode[]): Map<string, number> {
  const out = new Map<string, number>()
  const step = (t: TreeNode, inherited: number) => {
    const push = t.leaves > 1 ? Math.min(OFFSET_CAP, OFFSET_PER_LOG * Math.log2(t.leaves)) : 0
    const total = Math.min(inherited + push, OFFSET_CAP)
    out.set(t.node.id, total)
    t.children.forEach((c) => step(c, total))
  }
  tree.forEach((t) => step(t, 0))
  return out
}

// 扇区分区：子树按叶子数分角度，节点落在扇区中线。同时记下扇区边界，
// 供后面的松弛做约束 —— 不越界就不会出现跨分支的连线交叉。
function assignWedges(
  t: TreeNode,
  a0: number,
  a1: number,
  angleOf: Map<string, number>,
  depthOf: Map<string, number>,
  wedgeOf: Map<string, [number, number]>,
): void {
  angleOf.set(t.node.id, (a0 + a1) / 2)
  depthOf.set(t.node.id, t.depth)
  wedgeOf.set(t.node.id, [a0, a1])
  if (!t.children.length) return
  const span = a1 - a0
  const pad = Math.min(span * 0.05, 0.04)
  const inner0 = a0 + pad
  const inner1 = a1 - pad
  const total = t.children.reduce((s, c) => s + c.leaves, 0) || 1
  let cursor = inner0
  for (const child of t.children) {
    const w = ((inner1 - inner0) * child.leaves) / total
    assignWedges(child, cursor, cursor + w, angleOf, depthOf, wedgeOf)
    cursor += w
  }
}

// 每层半径 = max(上一层 + 基础间距, 由该层最小角度间隙反解出的半径)。
// 后者让「拥挤的层自动外推」，前者保证层级始终向外递进。
function levelRadii(
  angleOf: Map<string, number>,
  depthOf: Map<string, number>,
  maxDepth: number,
): number[] {
  const rings: number[][] = []
  angleOf.forEach((angle, id) => {
    const d = depthOf.get(id) ?? 0
    ;(rings[d] = rings[d] ?? []).push(angle)
  })
  const radii: number[] = []
  for (let d = 0; d <= maxDepth; d++) {
    const ring = (rings[d] ?? []).slice().sort((a, b) => a - b)
    const arcUnit = 2 * nodeRadiusByDepth(d) + LABEL_ROOM
    let minGap = TWO_PI
    if (ring.length > 1) {
      for (let i = 1; i < ring.length; i++) minGap = Math.min(minGap, ring[i] - ring[i - 1])
      minGap = Math.min(minGap, ring[0] + TWO_PI - ring[ring.length - 1])
    }
    const fromGap = ring.length > 1 && minGap > 1e-4 ? arcUnit / minGap : 0
    const previous = d === 0 ? 0 : radii[d - 1] + RADIAL_BASE
    const floor = d === 0 ? RING0_CLEARANCE : previous
    // floor 永远生效：拥挤只能把这一层往外推，绝不能让它退回上一层的内侧。
    radii.push(Math.max(floor, Math.min(fromGap, floor + LEVEL_GROWTH_CAP)))
  }
  return radii
}

function circularMean(angles: number[]): number {
  let sx = 0
  let sy = 0
  for (const a of angles) {
    sx += Math.cos(a)
    sy += Math.sin(a)
  }
  return Math.atan2(sy, sx)
}

// 角度松弛（确定性，无随机）：
//   A. 同层分离 —— 同层相邻两点弧长不足时对推，弧长按各自真实半径计算；
//   B. 父子牵引 —— 叶子节点强力贴向父节点，大子树只轻微调整（权重与规模成反比）；
//   C. 扇形对中 —— 父节点被拉向子节点角度的均值，扇面以父节点为轴对称；
//   D. 扇区约束 —— 任何调整都夹在自己的扇区内（允许少量外扩），保证不交叉。
function relaxAngles(
  angleOf: Map<string, number>,
  depthOf: Map<string, number>,
  leavesOf: Map<string, number>,
  parentOf: Map<string, string>,
  childrenOf: Map<string, string[]>,
  wedgeOf: Map<string, [number, number]>,
  radiusOf: Map<string, number>,
): void {
  const rings: string[][] = []
  angleOf.forEach((_a, id) => {
    const d = depthOf.get(id) ?? 0
    ;(rings[d] = rings[d] ?? []).push(id)
  })

  // 有子节点的节点不外扩：它是自己这一簇的锚点，动了就会带着子节点漂、并和其它
  // 分支的连线交叉。叶子允许少量外扩，用来消化同层拥挤。
  const clampToWedge = (id: string, angle: number): number => {
    const w = wedgeOf.get(id)
    if (!w) return angle
    const bleed = (childrenOf.get(id)?.length ? 0 : WEDGE_BLEED) * (w[1] - w[0])
    const lo = w[0] - bleed
    const hi = w[1] + bleed
    let a = angle
    while (a < lo - Math.PI) a += TWO_PI
    while (a > hi + Math.PI) a -= TWO_PI
    return Math.min(hi, Math.max(lo, a))
  }

  for (let pass = 0; pass < RELAX_PASSES; pass++) {
    // A. 同层分离
    for (const ring of rings) {
      if (!ring || ring.length < 2) continue
      ring.sort((a, b) => (angleOf.get(a) ?? 0) - (angleOf.get(b) ?? 0))
      for (let i = 1; i < ring.length; i++) {
        const idA = ring[i - 1]
        const idB = ring[i]
        const a = angleOf.get(idA) ?? 0
        const b = angleOf.get(idB) ?? 0
        const need = Math.max(
          (2 * nodeRadiusByDepth(depthOf.get(idA) ?? 0) + LABEL_ROOM) / (radiusOf.get(idA) || 1),
          (2 * nodeRadiusByDepth(depthOf.get(idB) ?? 0) + LABEL_ROOM) / (radiusOf.get(idB) || 1),
        )
        if (b - a < need) {
          const push = (need - (b - a)) / 2
          angleOf.set(idA, clampToWedge(idA, a - push))
          angleOf.set(idB, clampToWedge(idB, b + push))
        }
      }
    }
    // B. 父子牵引（权重随子树规模下降）
    for (const [id, pid] of parentOf) {
      const cur = angleOf.get(id)
      const target = angleOf.get(pid)
      if (cur === undefined || target === undefined) continue
      const leaves = leavesOf.get(id) ?? 1
      const k = PARENT_PULL / (1 + 0.35 * (leaves - 1))
      let diff = target - cur
      while (diff > Math.PI) diff -= TWO_PI
      while (diff < -Math.PI) diff += TWO_PI
      angleOf.set(id, clampToWedge(id, cur + diff * k))
    }
    // C. 扇形对中：把子节点作为一组整体转向父节点，父节点自己不动。
    //    整体平移保持了子节点之间的先后顺序，因此不会产生跨分支交叉。
    for (const [pid, kids] of childrenOf) {
      if (kids.length < 2) continue
      const parentAngle = angleOf.get(pid)
      if (parentAngle === undefined) continue
      const mean = circularMean(kids.map((k) => angleOf.get(k) ?? parentAngle))
      let diff = parentAngle - mean
      while (diff > Math.PI) diff -= TWO_PI
      while (diff < -Math.PI) diff += TWO_PI
      let delta = diff * FAN_CENTER_PULL
      // 组内每个子节点都要留在自己的扇区里：求这组允许的最大旋转量后再整体施加
      let lo = -Infinity
      let hi = Infinity
      for (const k of kids) {
        const a = angleOf.get(k)
        const w = wedgeOf.get(k)
        if (a === undefined || !w) continue
        lo = Math.max(lo, w[0] - WEDGE_BLEED * (w[1] - w[0]) - a)
        hi = Math.min(hi, w[1] + WEDGE_BLEED * (w[1] - w[0]) - a)
      }
      if (lo <= hi) delta = Math.min(hi, Math.max(lo, delta))
      for (const k of kids) {
        const a = angleOf.get(k)
        if (a === undefined) continue
        angleOf.set(k, a + delta)
      }
    }
  }
}

interface ClusterLayout {
  domain: Domain
  nodes: KnowledgeNode[]
  angle: Map<string, number>
  depth: Map<string, number>
  radius: Map<string, number> // 每个节点最终到 Hub 的距离
  footprint: number // 簇的外接半径（含节点与标签）
}

function layoutCluster(domain: Domain, domNodes: KnowledgeNode[]): ClusterLayout {
  const angle = new Map<string, number>()
  const depth = new Map<string, number>()
  const radius = new Map<string, number>()
  if (!domNodes.length) return { domain, nodes: domNodes, angle, depth, radius, footprint: HUB_R }

  const tree = buildDomainTree(domNodes)
  const offsets = branchOffsets(tree)
  const wedgeOf = new Map<string, [number, number]>()
  const parentOf = new Map<string, string>()
  const childrenOf = new Map<string, string[]>()
  const leavesOf = new Map<string, number>()
  let maxDepth = 0
  walkTree(tree, (t, parent) => {
    if (parent) {
      parentOf.set(t.node.id, parent.node.id)
      const arr = childrenOf.get(parent.node.id) ?? []
      arr.push(t.node.id)
      childrenOf.set(parent.node.id, arr)
    }
    leavesOf.set(t.node.id, t.leaves)
    maxDepth = Math.max(maxDepth, t.depth)
  })

  // 初始扇区：根节点按叶子数分整圈
  const totalLeaves = tree.reduce((sum, t) => sum + t.leaves, 0) || 1
  let cursor = -Math.PI / 2
  for (const t of tree) {
    const span = (TWO_PI * t.leaves) / totalLeaves
    assignWedges(t, cursor, cursor + span, angle, depth, wedgeOf)
    cursor += span
  }

  // 半径 ↔ 角度 交替迭代：半径由真实间隙反解，角度在半径上松弛
  let radii = levelRadii(angle, depth, maxDepth)
  const radiusNow = () => {
    const out = new Map<string, number>()
    angle.forEach((_a, id) => {
      const d = depth.get(id) ?? 0
      out.set(id, (radii[d] ?? RING0_CLEARANCE) + (offsets.get(id) ?? 0))
    })
    return out
  }
  for (let pass = 0; pass < 3; pass++) {
    relaxAngles(angle, depth, leavesOf, parentOf, childrenOf, wedgeOf, radiusNow())
    radii = levelRadii(angle, depth, maxDepth)
  }

  let footprint = HUB_R
  angle.forEach((_a, id) => {
    const d = depth.get(id) ?? 0
    const r = (radii[d] ?? RING0_CLEARANCE) + (offsets.get(id) ?? 0)
    radius.set(id, r)
    footprint = Math.max(footprint, r + nodeRadiusByDepth(d) + LABEL_ROOM * 0.5)
  })
  return { domain, nodes: domNodes, angle, depth, radius, footprint }
}

function computeLayout(
  nodes: KnowledgeNode[],
  domains: Domain[],
  language: Language = 'zh',
): Layout {
  const positions = new Map<string, { x: number; y: number }>()
  const hubs: HubDTO[] = []
  const ringOf = new Map<string, number>()

  const activeDomains = domains.filter((d) => d.id !== 'all')
  // 布局只按「全部节点」算一次；视图只做投影/过滤，永不触发重新排版。
  const layouts = activeDomains.map((d) =>
    layoutCluster(
      d,
      nodes.filter((n) => n.domainId === d.id),
    ),
  )

  // 九宫格：列宽/行高由该列该行的最大簇决定，簇按 domains.json 顺序排成阅读顺序。
  const cols = Math.max(1, Math.ceil(Math.sqrt(layouts.length)))
  const rows = Math.max(1, Math.ceil(layouts.length / cols))
  const colW = new Array<number>(cols).fill(CELL_MIN)
  const rowH = new Array<number>(rows).fill(CELL_MIN)
  layouts.forEach((c, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    colW[col] = Math.max(colW[col], 2 * c.footprint + GRID_GAP)
    rowH[row] = Math.max(rowH[row], 2 * c.footprint + GRID_GAP)
  })

  // 方形网格在 16:10 画布上会留白，把富余宽度按列分摊（每列上限 +30%）
  const totalNeedW = colW.reduce((a, b) => a + b, 0)
  const totalNeedH = rowH.reduce((a, b) => a + b, 0)
  const spareW = Math.max(0, totalNeedH * 1.3 - totalNeedW)
  if (spareW > 0) {
    const perCol = spareW / cols
    for (let c = 0; c < cols; c++) colW[c] += Math.min(colW[c] * 0.3, perCol)
  }

  const colX: number[] = []
  let cursorX = MODEL_PAD
  colW.forEach((w) => {
    colX.push(cursorX + w / 2)
    cursorX += w
  })
  const rowY: number[] = []
  let cursorY = MODEL_PAD
  rowH.forEach((h) => {
    rowY.push(cursorY + h / 2)
    cursorY += h
  })

  layouts.forEach((cluster, i) => {
    const cellX = colX[i % cols]
    const cellY = rowY[Math.floor(i / cols)]
    const { domain: dom } = cluster
    hubs.push({
      id: `hub:${dom.id}`,
      domainId: dom.id,
      label: t(dom.label, language),
      color: dom.color,
      x: cellX,
      y: cellY,
      count: cluster.nodes.length,
    })
    cluster.angle.forEach((angle, id) => {
      const r = cluster.radius.get(id) ?? RING0_CLEARANCE
      positions.set(id, {
        x: cellX + Math.cos(angle) * r,
        y: cellY + Math.sin(angle) * r * RY_RATIO,
      })
      ringOf.set(id, cluster.depth.get(id) ?? 0)
    })
  })

  return {
    positions,
    hubs,
    ringOf,
    center: { x: cursorX / 2, y: cursorY / 2 },
    width: cursorX,
    height: cursorY,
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

  // Vertical label anchor: labels point outwards, away from the centre of the
  // cluster they belong to. With nine clusters that centre is the domain's own
  // hub, not a global line. The local view has no hub, so it uses the centroid
  // of the nodes actually on screen.
  const hubByDomain = new Map(shared.hubs.map((h) => [h.domainId, h]))
  let visibleCentreY = shared.center.y
  if (visible.length) {
    visibleCentreY = visible.reduce((sum, n) => sum + (positions.get(n.id)?.y ?? shared.center.y), 0) / visible.length
  }
  const labelAnchorY = (n: KnowledgeNode, y: number) =>
    view === 'local' ? visibleCentreY : (hubByDomain.get(n.domainId)?.y ?? y)
  let visibleCentreX = shared.center.x
  if (visible.length) {
    visibleCentreX = visible.reduce((sum, n) => sum + (positions.get(n.id)?.x ?? shared.center.x), 0) / visible.length
  }

  // Labels are pushed OUT of the cluster, not just up or down. On a radial tree
  // the horizontal neighbours of a dot are its worst collision risk, so a node
  // sitting left/right of its hub gets its label left/right (halign) instead of
  // above/below. Four directions instead of two is what stops names from piling
  // up on the same ring.
  // 标签方向：与「向外射线」垂直（切向），而不是沿着它。
  // 沿射线放的话，父节点的标签正好压在自己的子节点上——实测 36 对节点标签重叠
  // 里有 30 对是父子。改成切向后，同环相邻节点的标签也自然排成一圈文字。
  const labelSideFor = (n: KnowledgeNode, x: number, y: number): 'top' | 'bottom' | 'left' | 'right' => {
    const anchorX = view === 'local' ? visibleCentreX : (hubByDomain.get(n.domainId)?.x ?? x)
    const anchorY = view === 'local' ? visibleCentreY : (hubByDomain.get(n.domainId)?.y ?? y)
    const dx = x - anchorX
    const dy = y - anchorY
    // 取四向中「与射线最接近垂直」的那一个：射线垂直（节点在上下）就走水平，
    // 射线水平（节点在左右）就走垂直。方向朝切向正方向，整环标签呈同一旋向，
    // 相邻节点的标签不会互相压（实测重叠 21 对 → 见 docs 记录）。
    if (Math.abs(dy) > Math.abs(dx)) return dy > 0 ? 'left' : 'right'
    return dx > 0 ? 'bottom' : 'top'
  }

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
      radius = nodeRadiusByDepth(depth)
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
      labelSide: labelSideFor(n, pos.x, pos.y),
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
        x: n.x + n.size / 2 + 5,
        y: n.y - n.size / 2 - 4,
      })
    })
  }

  // Edge DTOs.
  //
  // Every edge carries a `level` = how far from the centre of its cluster it
  // sits (0 = the hub's own ring). The adapter turns that into line weight, so
  // the closer to the centre a connection is, the more present it looks, while
  // deep structure recedes. Relation edges keep their dashed style; only their
  // weight follows the level.
  const edges: GraphEdgeDTO[] = []

  // Spoke edges: hub → the domain's TOP level only (depth 0 = its roots). The
  // rest of the hierarchy is carried by parent links, so the skeleton reads
  // hub → top level → sub level → ... with no line skipping a level.
  for (const hub of hubs) {
    for (const n of visible) {
      const nDepth = depths.get(n.id) ?? 0
      if (nDepth !== 0) continue
      if (n.domainId !== hub.domainId) continue
      edges.push({
        id: `spoke-${hub.id}-${n.id}`,
        source: hub.id,
        target: n.id,
        kind: 'spoke',
        color: hub.color,
        crossDomain: false,
        level: 0,
      })
    }
  }

  const linkStyleOf = (a: KnowledgeNode, b: KnowledgeNode): 'solid' | 'dashed' | undefined => {
    const s = a.linkStyles?.[b.id] ?? b.linkStyles?.[a.id]
    return s === 'solid' || s === 'dashed' ? s : undefined
  }

  for (const n of visible) {
    if (n.parentId && visibleSet.has(n.parentId)) {
      const parent = nodeMap.get(n.parentId)
      const hierarchyStyle = parent ? linkStyleOf(parent, n) : undefined
      edges.push({
        id: `h-${n.parentId}-${n.id}`,
        source: n.parentId,
        target: n.id,
        kind: 'hierarchy',
        // 层级线改成虚线时也回到统一的灰色虚线，不再保留领域实线的粗细/颜色。
        color: hierarchyStyle === 'dashed' ? '#b4b7ad' : domainMeta(domains, n.domainId).color,
        crossDomain: false,
        lineStyle: hierarchyStyle,
        incidentToSelected: n.id === st.selectedId || n.parentId === st.selectedId,
        // Level = the parent's ring, i.e. the link's own distance from the hub
        // as drawn. Innermost links are the boldest, the outer rings fade.
        level: shared.ringOf.get(n.parentId) ?? 0,
      })
    }
  }

  // --- 关系（虚线）门槛 -----------------------------------------------------
  // 269 对关系全画出来就是一团毛线。分层视图里只保留「能说明结构」的少数几条：
  //   1) 兄弟节点（同父）不画 —— 层级边已经把彼此放在同一个扇形里；
  //   2) 两端都在二级以下的「深-深」关系不画 —— 分层视图看不清，留给局部网络；
  //   3) 其余按 跨领域 > 双向声明 > 跨分支 > 层级浅 排序，每个节点最多 2 条；
  //   4) 选中节点的关系全画（正在探索的那一个不该被限流）。
  // 局部网络不受任何限量约束：点开一个节点时必须能看到它的全部关系。
  const RELATION_LIMIT = view === 'local' ? Number.POSITIVE_INFINITY : 2
  const RELATION_DEEP_GATE = view === 'local' ? 99 : 2

  const rootOfCache = new Map<string, string>()
  const resolveRoot = (id: string): string => {
    const cached = rootOfCache.get(id)
    if (cached) return cached
    let cur = id
    let guard = 0
    while (guard++ < 30) {
      const parent = nodeMap.get(cur)?.parentId
      if (!parent) break
      cur = parent
    }
    rootOfCache.set(id, cur)
    return cur
  }

  type RelCandidate = {
    a: string
    b: string
    key: string
    color: string
    crossDomain: boolean
    level: number
    score: number
    lineStyle?: 'solid' | 'dashed'
  }
  const candidates: RelCandidate[] = []
  const seenPairs = new Set<string>()
  for (const n of visible) {
    for (const r of n.relations || []) {
      if (!visibleSet.has(r) || r === n.id) continue
      const other = nodeMap.get(r)
      if (!other) continue
      // 父子之间的关系由层级边表达，不重复画
      if (n.parentId === r || other.parentId === n.id) continue
      const levelA = shared.ringOf.get(n.id) ?? 0
      const levelB = shared.ringOf.get(r) ?? 0
      const styleOverride = linkStyleOf(n, other)
      const manualSolid = styleOverride === 'solid'

      // 手动连线（Ctrl 点击 / 右键改线型）必须画出来；兄弟、深层这些
      // 自动降噪规则只作用于系统推断出的虚线。
      // 1) 兄弟节点
      if (!styleOverride && n.parentId && n.parentId === other.parentId) continue
      // 2) 层级太深的关系（两端都 ≥ 2）
      if (!styleOverride && Math.min(levelA, levelB) >= RELATION_DEEP_GATE) continue
      const key = [n.id, r].sort().join('::')
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
      const crossDomain = other.domainId !== n.domainId
      if (view === 'universe' && crossDomain && !st.showCrossDomain && !styleOverride) continue
      const mutual = (other.relations || []).includes(n.id)
      const pinnedPair = n.id === st.selectedId || r === st.selectedId
      // 跨领域虚线的门槛：分层视图里只保留「双向声明 + 至少一端在浅层」的连接。
      // 否则 985 个跨领域关系会把每层都缠满红线。手动连线（Ctrl 点击/右键改线型）
      // 和当前选中节点的关系不受门槛限制。
      if (view !== 'local' && crossDomain && !pinnedPair && !styleOverride) {
        if (!mutual) continue
        if (Math.min(levelA, levelB) > 1) continue
      }
      const crossBranch = resolveRoot(n.id) !== resolveRoot(r)
      // 同领域优先；跨领域只在没有同类关系可放时才占预算，避免虚线喧宾夺主。
      const score =
        (crossDomain ? 300 : 0) +
        (mutual ? 0 : 100) +
        (crossBranch ? 0 : 10) +
        levelA +
        levelB -
        (styleOverride ? 500 : 0)
      candidates.push({
        a: n.id,
        b: r,
        key,
        color: manualSolid
          ? domainMeta(domains, n.domainId).color
          : crossDomain
            ? '#D9485F'
            : '#b4b7ad',
        crossDomain,
        level: Math.min(levelA, levelB),
        score,
        lineStyle: styleOverride,
      })
    }
  }
  candidates.sort((x, y) => x.score - y.score || x.key.localeCompare(y.key))
  const budget = new Map<string, number>()
  for (const cand of candidates) {
    const pinned = cand.a === st.selectedId || cand.b === st.selectedId
    if (!pinned) {
      const usedA = budget.get(cand.a) ?? 0
      const usedB = budget.get(cand.b) ?? 0
      if (usedA >= RELATION_LIMIT || usedB >= RELATION_LIMIT) continue
      budget.set(cand.a, usedA + 1)
      budget.set(cand.b, usedB + 1)
    }
    edges.push({
      id: `r-${cand.key}`,
      source: cand.a,
      target: cand.b,
      kind: 'relation',
      color: cand.color,
      crossDomain: cand.crossDomain,
      incidentToSelected: pinned,
      level: cand.level,
      lineStyle: cand.lineStyle,
      manual: cand.lineStyle === 'solid',
    })
  }

  return { view, layoutKey, hubs, nodes: nodeDTOs, controls, edges }
}
