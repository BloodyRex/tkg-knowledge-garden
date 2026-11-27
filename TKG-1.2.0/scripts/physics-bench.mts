// =============================================================================
// physics-bench —— 图谱力学的离线基准（Node / 无浏览器）
// =============================================================================
//
// 用真实数据（data/nodes.json + data/domains.json）构造 ForceModel，跑需求文档
// §八 的 7 个测试场景，输出可比较的数字：重叠对数、层级交错、收敛时长、
// 移动幅度、Hub 位移、未受影响节点位移。
//
// 用法：
//   frontend/node_modules/.bin/esbuild scripts/physics-bench.mts --bundle \
//       --format=esm --platform=node --outfile=build/physics-bench.mjs
//   node build/physics-bench.mjs [--json]
//
// 退出码非 0 表示有验收项未通过（见 PASS 判定）。

import fs from 'node:fs'
import path from 'node:path'
import { buildGraphSpec } from '../frontend/src/graph/graphEngine'
import type { Domain, GraphSpec, KnowledgeNode } from '../frontend/src/types'
import { ForceModel, type SyncEdge, type SyncNode, type EdgeKind } from '../frontend/src/graph/forceModel'
import { HUB_PHYSICS, DRAG_PHYSICS, FORCE_PROFILES, REST_LENGTHS, structuralRest } from '../frontend/src/graph/physicsConfig'

const ROOT = process.cwd()
const DATA = path.join(ROOT, 'data')

const nodesFile = JSON.parse(fs.readFileSync(path.join(DATA, 'nodes.json'), 'utf8')) as {
  items: KnowledgeNode[]
}
const domains = JSON.parse(fs.readFileSync(path.join(DATA, 'domains.json'), 'utf8')) as Domain[]
const ALL_NODES = nodesFile.items

const HUB_R = HUB_PHYSICS.radius
const SPOKE_REST = REST_LENGTHS.spoke
/** 弹簧静止长度全部是**圆心距**（与引擎排布同源，不再叠加两端半径）。 */
const HIER_REST = REST_LENGTHS.hierarchy
const REL_REST = REST_LENGTHS.relation

type View = 'universe' | 'tree' | 'local'

interface Built {
  model: ForceModel
  engine: Map<string, { x: number; y: number }>
  hubOf: Map<string, string>
  radius: Map<string, number>
}

function specToModel(spec: GraphSpec, opts: { relationEdges?: boolean } = {}): Built {
  const model = new ForceModel(spec.view as View)
  const hubById = new Map(spec.hubs.map((h) => [h.id, h]))
  const engine = new Map<string, { x: number; y: number }>()
  const hubOf = new Map<string, string>()
  const radius = new Map<string, number>()

  const hubs = spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y }))
  const nodes: SyncNode[] = spec.nodes.map((n) => {
    const hub = hubById.get(`hub:${n.domainId}`)
    const hubId = hub ? hub.id : null
    engine.set(n.id, { x: n.x, y: n.y })
    radius.set(n.id, n.size / 2)
    if (hubId) hubOf.set(n.id, hubId)
    return {
      id: n.id,
      x: n.x,
      y: n.y,
      radius: Math.max(n.size / 2, 6),
      level: n.depth,
      domain: n.domainId,
      hubId,
      homeR: hub ? Math.hypot(n.x - hub.x, n.y - hub.y) : 0,
      homeX: n.x,
      homeY: n.y,
      pinned: false,
    }
  })
  for (const h of spec.hubs) radius.set(h.id, HUB_R)

  const engineAt = (id: string) => {
    const p = engine.get(id)
    if (p) return p
    const h = hubById.get(id)
    return h ? { x: h.x, y: h.y } : undefined
  }
  const edges: SyncEdge[] = []
  for (const e of spec.edges) {
    const kind = e.kind as EdgeKind
    if (kind === 'relation' && opts.relationEdges === false) continue
    const pa = engineAt(e.source)
    const pb = engineAt(e.target)
    const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
    edges.push({ a: e.source, b: e.target, kind, rest: structuralRest(kind, d), crossDomain: e.crossDomain })
  }

  model.sync(hubs, nodes, edges)
  return { model, engine, hubOf, radius }
}

function snapshot(model: ForceModel): Map<string, { x: number; y: number }> {
  return model.positions()
}

function displacement(
  before: Map<string, { x: number; y: number }>,
  after: Map<string, { x: number; y: number }>,
  ids: string[],
): { mean: number; max: number; maxId: string } {
  let sum = 0
  let max = 0
  let maxId = ''
  let count = 0
  for (const id of ids) {
    const a = before.get(id)
    const b = after.get(id)
    if (!a || !b) continue
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    sum += d
    count++
    if (d > max) {
      max = d
      maxId = id
    }
  }
  return { mean: count ? sum / count : 0, max, maxId }
}

interface LevelStat {
  min: number
  max: number
  n: number
}
function levelAudit(model: ForceModel): Record<string, Record<string, LevelStat>> {
  const out: Record<string, Record<string, LevelStat>> = {}
  for (const n of model.ids()) {
    const node = model.getNode(n)!
    if (!node.hubId) continue
    const hub = model.hubPosition(node.hubId)
    if (!hub) continue
    const r = Math.hypot(node.x - hub.x, node.y - hub.y)
    const d = String(node.level)
    out[node.domain] = out[node.domain] || {}
    const e = (out[node.domain][d] = out[node.domain][d] || { min: Infinity, max: -Infinity, n: 0 })
    e.min = Math.min(e.min, r)
    e.max = Math.max(e.max, r)
    e.n++
  }
  return out
}

/** 层级交错：每层的最外半径应小于下一层的最内半径。返回交错处数量与最小层间隔。 */
function interleave(audit: Record<string, Record<string, LevelStat>>): { bad: number; minGap: number } {
  let bad = 0
  let minGap = Infinity
  for (const dom of Object.keys(audit)) {
    const levels = Object.keys(audit[dom]).map(Number).sort((a, b) => a - b)
    for (let i = 1; i < levels.length; i++) {
      const prev = audit[dom][String(levels[i - 1])]
      const cur = audit[dom][String(levels[i])]
      const gap = cur.min - prev.max
      if (gap <= 0) bad++
      if (gap < minGap) minGap = gap
    }
  }
  return { bad, minGap: Number.isFinite(minGap) ? minGap : 0 }
}

function labelOverlapEstimate(model: ForceModel): number {
  // 标签占位的粗估：每对节点的中心距离小于「半径和 + 24（两行标签的半宽）」
  let pairs = 0
  const ids = model.ids()
  for (let i = 0; i < ids.length; i++) {
    const a = model.getNode(ids[i])!
    for (let j = i + 1; j < ids.length; j++) {
      const b = model.getNode(ids[j])!
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      if (d < a.radius + b.radius + 24) pairs++
    }
  }
  return pairs
}

/**
 * 视觉收敛时间：累计位移达到「最终总位移」的 90% 所需 tick 数。
 * 判稳（asleep）要求连续多帧完全静止，尾巴上会有几帧亚像素蠕动；
 * 用户真正感知的是「多久之后不再有可见移动」，这个数字比 asleep 更贴近体感。
 */
function settleMeasured(
  model: ForceModel,
  maxTicks = 700,
): { ticks: number; stats: ReturnType<ForceModel['step']>; t90: number } {
  model.startSettle()
  const prev = new Map<string, { x: number; y: number }>()
  for (const id of model.allIds()) {
    const n = model.getNode(id)!
    prev.set(id, { x: n.x, y: n.y })
  }
  const perTick: number[] = []
  let stats = model.step()
  let ticks = 1
  const record = () => {
    let sum = 0
    for (const id of model.allIds()) {
      const n = model.getNode(id)!
      const q = prev.get(id)!
      sum += Math.hypot(n.x - q.x, n.y - q.y)
      q.x = n.x
      q.y = n.y
    }
    perTick.push(sum)
  }
  record()
  while (!stats.asleep && ticks < maxTicks) {
    stats = model.step()
    ticks++
    record()
  }
  const total = perTick.reduce((a, b) => a + b, 0)
  if (total < 1e-6) return { ticks, stats, t90: 0 }
  let acc = 0
  let t90 = perTick.length
  for (let i = 0; i < perTick.length; i++) {
    acc += perTick[i]
    if (total > 0 && acc >= total * 0.9) {
      t90 = i + 1
      break
    }
  }
  return { ticks, stats, t90 }
}

interface CaseResult {
  name: string
  nodes: number
  active: number
  ticks: number
  ms: number
  t90ms?: number
  overlapPairs: number
  minGap: number
  interleave: number
  minLevelGap: number
  labelCrowding: number
  maxSpeed: number
  notes: string
  pass: boolean
}

function state(): Parameters<typeof buildGraphSpec>[2] {
  return {
    domain: 'all',
    mode: 'tree',
    networkDepth: 2,
    collapsed: new Set<string>(),
    selectedId: null,
    tag: '',
    query: '',
    showCrossDomain: true,
  }
}

function universeSpec(): GraphSpec {
  return buildGraphSpec(ALL_NODES, domains, state(), 'zh')
}

function domainSpec(domainId: string): GraphSpec {
  return buildGraphSpec(ALL_NODES, domains, { ...state(), domain: domainId }, 'zh')
}

const results: CaseResult[] = []
const detail: Record<string, unknown> = {}

function runCase(
  name: string,
  build: () => Built,
  act: (m: ForceModel, b: Built) => string,
  opts: { maxTicks?: number; expectActive?: boolean } = {},
): void {
  const built = build()
  const { model } = built
  // 默认零激活：物理只在「被拖动的那一块」上跑（局部重新布局）。
  model.deactivateAll()
  const note = act(model, built)
  const maxTicks = opts.maxTicks ?? 700
  const { ticks, stats, t90 } = settleMeasured(model, maxTicks)
  const audit = levelAudit(model)
  const il = interleave(audit)
  const ov = model.overlapStats()
  const m = model.metrics()
  const pass =
    ov.pairs === 0 &&
    il.bad === 0 &&
    ticks < maxTicks &&
    (stats.maxSpeed <= model.getConfig().sleepSpeed + 1e-6 || ticks < maxTicks)
  results.push({
    name,
    nodes: m.nodes,
    active: m.active,
    ticks,
    ms: ticks * model.getConfig().tickMs,
    t90ms: t90 * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +stats.maxSpeed.toFixed(3),
    notes: note,
    pass,
  })
  detail[name] = { audit, metrics: m }
}

// ---------------------------------------------------------------------------
// 场景 1：单一中心节点 + 多层级结构（自然科学一域），拖动一个 L3 节点
// ---------------------------------------------------------------------------
runCase(
  '1 单中心多层级·拖 L3',
  () => specToModel(domainSpec('natural-science')),
  (m) => {
    const target = m.ids().find((id) => (m.getNode(id)?.level ?? 0) === 3)
    if (!target) return 'no L3 node'
    const n = m.getNode(target)!
    m.dragTo(target, n.x + 120, n.y + 60)
    m.release(target)
    m.activateDomain(n.domain)
    m.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
    return `drag ${target} by (120,60)`
  },
)

// ---------------------------------------------------------------------------
// 场景 2：多个一级分类 + 复杂子节点，拖动一个 L1 节点（带整棵子树）
// ---------------------------------------------------------------------------
runCase(
  '2 多一级·拖 L1',
  () => specToModel(universeSpec()),
  (m) => {
    const l1 = m.ids().filter((id) => (m.getNode(id)?.level ?? 0) === 1)
    if (!l1.length) return 'no L1'
    const target = l1[0]
    const n = m.getNode(target)!
    m.dragTo(target, n.x + 90, n.y - 110)
    m.release(target)
    m.activateDomain(n.domain)
    m.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
    return `drag ${target} by (90,-110)`
  },
)

// ---------------------------------------------------------------------------
// 场景 3：高密度交叉关联网络（全图，关系边全开）
// ---------------------------------------------------------------------------
{
  const built = specToModel(universeSpec(), { relationEdges: true })
  const spec = universeSpec()
  // 用原始 relations 直接构造关系边（不看降噪门槛），制造高密度网络
  const extra: SyncEdge[] = []
  const seen = new Set<string>()
  for (const n of ALL_NODES) {
    for (const r of n.relations || []) {
      if (!built.model.has(n.id) || !built.model.has(r)) continue
      const key = [n.id, r].sort().join('::')
      if (seen.has(key)) continue
      seen.add(key)
      const domA = ALL_NODES.find((x) => x.id === n.id)?.domainId
      const domB = ALL_NODES.find((x) => x.id === r)?.domainId
      const pa = built.engine.get(n.id)
      const pb = built.engine.get(r)
      const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REL_REST
      extra.push({ a: n.id, b: r, kind: 'relation', rest: structuralRest('relation', d), crossDomain: domA !== domB })
    }
  }
  const nodes = built.model.ids().map((id) => {
    const n = built.model.getNode(id)!
    return {
      id: n.id,
      x: n.x,
      y: n.y,
      radius: n.radius,
      level: n.level,
      domain: n.domain,
      hubId: n.hubId,
      homeR: n.homeR,
      homeX: n.homeX,
      homeY: n.homeY,
    }
  })
  const hubs = spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y }))
  const keep = spec.edges
    .map((e) => {
      const kind = e.kind as EdgeKind
      const pa = built.engine.get(e.source)
      const pb = built.engine.get(e.target)
      const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
      return { a: e.source, b: e.target, kind, rest: structuralRest(kind, d), crossDomain: e.crossDomain }
    })
  built.model.sync(hubs, nodes, [...keep, ...extra])
  detail['3 edgeCount'] = keep.length + extra.length

  const before = snapshot(built.model)
  // 选一个高连接度节点拖动
  const ids = built.model.ids()
  ids.sort((x, y) => (built.model.getNode(y)!.degree ?? 0) - (built.model.getNode(x)!.degree ?? 0))
  const target = ids[0]
  const n = built.model.getNode(target)!
  built.model.dragTo(target, n.x + 100, n.y + 80)
  built.model.release(target)
  built.model.activateAll()
  built.model.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
  const r = settleMeasured(built.model, 700)
  const after = snapshot(built.model)
  const audit = levelAudit(built.model)
  const il = interleave(audit)
  const ov = built.model.overlapStats()
  const untouched = ids.filter((id) => id !== target)
  const disp = displacement(before, after, untouched)
  results.push({
    name: '3 高密度关联·拖高度数节点',
    nodes: built.model.metrics().nodes,
    active: built.model.metrics().active,
    ticks: r.ticks,
    ms: r.ticks * built.model.getConfig().tickMs,
    t90ms: r.t90 * built.model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(built.model),
    maxSpeed: +r.stats.maxSpeed.toFixed(3),
    notes: `degree=${built.model.getNode(target)!.degree} 其余节点位移 mean=${disp.mean.toFixed(1)} max=${disp.max.toFixed(1)}`,
    pass: ov.pairs === 0 && il.bad === 0,
  })
  detail['3 displacement'] = disp
}

// ---------------------------------------------------------------------------
// 场景 4：多领域跨领域关联 —— 拖动带跨域关系的节点，检查领域是否被撕开
// ---------------------------------------------------------------------------
{
  const built = specToModel(universeSpec())
  const model = built.model
  const before = snapshot(model)
  const hubsBefore = new Map(Array.from(new Set(model.ids().map((i) => model.getNode(i)!.hubId!))).map((h) => [h, { ...model.hubPosition(h)! }]))
  // 找跨领域关系最多的节点
  const nodeById = new Map(ALL_NODES.map((n) => [n.id, n]))
  const candidates = model
    .ids()
    .map((id) => {
      const dom = nodeById.get(id)?.domainId
      const cross = (nodeById.get(id)?.relations || []).filter((r) => nodeById.get(r)?.domainId !== dom).length
      return { id, cross }
    })
    .sort((a, b) => b.cross - a.cross)
  const target = candidates[0].id
  const n = model.getNode(target)!
  model.dragTo(target, n.x + 140, n.y + 40)
  model.release(target)
  model.activateAll()
  model.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
  const r = settleMeasured(model, 700)
  const after = snapshot(model)
  const audit = levelAudit(model)
  const il = interleave(audit)
  const ov = model.overlapStats()
  // Hub 位移（跨领域关系不得拖走任何 Hub）
  let hubDrift = 0
  for (const [hid, p] of hubsBefore) {
    const q = model.hubPosition(hid)!
    hubDrift = Math.max(hubDrift, Math.hypot(q.x - p.x, q.y - p.y))
  }
  const others = model.ids().filter((id) => id !== target)
  const disp = displacement(before, after, others)
  results.push({
    name: '4 跨领域关系·拖节点',
    nodes: model.metrics().nodes,
    active: model.metrics().active,
    ticks: r.ticks,
    ms: r.ticks * model.getConfig().tickMs,
    t90ms: r.t90 * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +r.stats.maxSpeed.toFixed(3),
    notes: `cross=${candidates[0].cross} hubDrift=${hubDrift.toFixed(2)} 其余位移 mean=${disp.mean.toFixed(1)} max=${disp.max.toFixed(1)}`,
    pass: ov.pairs === 0 && il.bad === 0 && hubDrift < 0.01,
  })
  detail['4 hubDrift'] = hubDrift
}

// ---------------------------------------------------------------------------
// 场景 5：大量新增节点后的稳定性 —— 只做局部重新布局
// ---------------------------------------------------------------------------
{
  const spec = domainSpec('natural-science')
  const built = specToModel(spec)
  const model = built.model
  const before = snapshot(model)
  const idsBefore = model.ids()
  const hub = spec.hubs[0]
  const anchorNode = model.ids().find((id) => (model.getNode(id)?.level ?? 0) === 1)!
  const a = model.getNode(anchorNode)!
  // 在现有节点附近新增 40 个节点（模拟一次 AI 扩写批量入库）
  const added: SyncNode[] = []
  // 新节点 = anchor 的下一层子节点：半径取 anchor.homeR + 层间距，角度以 anchor 为中心撒开
  const anchorAngle = Math.atan2(a.y - hub.y, a.x - hub.x)
  const childR = a.homeR + HIER_REST
  const BATCH = 12
  for (let i = 0; i < BATCH; i++) {
    // 新节点用的是「引擎重排后会给的位置」：分布在整个环上（真实流程里新节点的
    // 坐标由 graphEngine 给出，老节点保留用户拖过的坐标），因此这里不是极端挤压。
    const ang = anchorAngle + (i / BATCH) * Math.PI * 2
    const x = hub.x + Math.cos(ang) * childR
    const y = hub.y + Math.sin(ang) * childR
    added.push({
      id: `bench-new-${i}`,
      x,
      y,
      radius: 6.5,
      level: a.level + 1,
      domain: 'natural-science',
      hubId: hub.id,
      homeR: childR,
      homeX: x,
      homeY: y,
    })
  }
  const nodes = model.ids().map((id) => {
    const n = model.getNode(id)!
    return { ...n }
  })
  const hubs = spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y }))
  const edges = spec.edges.map((e) => {
    const kind = e.kind as EdgeKind
    const pa = built.engine.get(e.source)
    const pb = built.engine.get(e.target)
    const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
    return { a: e.source, b: e.target, kind, rest: structuralRest(kind, d), crossDomain: e.crossDomain }
  })
  // 新节点各自挂到 anchor 之下（父子关系），保证它们有结构归属
  for (const n of added) edges.push({ a: anchorNode, b: n.id, kind: 'hierarchy', rest: HIER_REST })
  model.sync(hubs, [...nodes, ...added], edges)
  // 局部重新布局：新节点 + 被挤满外扩的整层 + 其邻域
  model.deactivateAll()
  model.activate(added.map((n) => n.id))
  model.activate(model.dirtyBandIds())
  model.activateAround(added.map((n) => n.id), 120, 1)
  const r = settleMeasured(model, 700)
  const after = snapshot(model)
  const disp = displacement(before, after, idsBefore)
  const audit = levelAudit(model)
  const il = interleave(audit)
  const ov = model.overlapStats()
  results.push({
    name: '5 新增 12 节点·局部布局',
    nodes: model.metrics().nodes,
    active: model.metrics().active,
    ticks: r.ticks,
    ms: r.ticks * model.getConfig().tickMs,
    t90ms: r.t90 * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +r.stats.maxSpeed.toFixed(3),
    notes: `原有节点位移 mean=${disp.mean.toFixed(2)} max=${disp.max.toFixed(2)}`,
    pass: ov.pairs === 0 && disp.max < 40,
  })
  detail['5 displacement'] = disp
}

// ---------------------------------------------------------------------------
// 场景 6：用户连续拖动不同层级节点
// ---------------------------------------------------------------------------
{
  const built = specToModel(universeSpec())
  const model = built.model
  const before = snapshot(model)
  const hubSnapshot = new Map(
    Array.from(new Set(model.ids().map((i) => model.getNode(i)!.hubId!).filter(Boolean))).map((h) => [h, { ...model.hubPosition(h)! }]),
  )
  const levels = [0, 1, 2, 3]
  let ticksTotal = 0
  let t90Total = 0
  let worstSpeed = 0
  const log: string[] = []
  for (const lvl of levels) {
    const target = model.ids().find((id) => model.getNode(id)!.level === lvl)
    if (!target) continue
    const n = model.getNode(target)!
    model.dragTo(target, n.x + 80, n.y + 70)
    model.release(target)
    model.activateAround([target], DRAG_PHYSICS.activeRadius, 2)
    model.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
    const r = settleMeasured(model, 700)
    ticksTotal += r.ticks
    t90Total += r.t90
    worstSpeed = Math.max(worstSpeed, r.stats.maxSpeed)
    log.push(`L${lvl}:${r.ticks}t`)
  }
  const after = snapshot(model)
  const ov = model.overlapStats()
  const audit = levelAudit(model)
  const il = interleave(audit)
  const all = model.ids()
  const disp = displacement(before, after, all)
  let hubDrift = 0
  for (const [hid, p] of hubSnapshot) {
    const q = model.hubPosition(hid)!
    hubDrift = Math.max(hubDrift, Math.hypot(q.x - p.x, q.y - p.y))
  }
  results.push({
    name: '6 连续拖动 4 个层级',
    nodes: model.metrics().nodes,
    active: model.metrics().active,
    ticks: ticksTotal,
    ms: ticksTotal * model.getConfig().tickMs,
    t90ms: t90Total * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +worstSpeed.toFixed(3),
    notes: `${log.join(' ')} hubDrift=${hubDrift.toFixed(2)} 总位移 mean=${disp.mean.toFixed(1)} max=${disp.max.toFixed(1)}`,
    pass: ov.pairs === 0 && il.bad === 0 && hubDrift < 0.01,
  })
  detail['6 log'] = log
}

// ---------------------------------------------------------------------------
// 场景 7：拖动中心节点（= 整个领域刚性平移）
// ---------------------------------------------------------------------------
{
  const spec = domainSpec('technology-engineering')
  const built = specToModel(spec)
  const model = built.model
  const hubId = spec.hubs[0].id
  const before = snapshot(model)
  const domIds = model.ids().filter((id) => model.getNode(id)!.hubId === hubId)
  model.translateDomain(hubId, 60, 40)
  model.releaseDomain(hubId)
  const after = snapshot(model)
  // 每个节点都应正好移动 (60,40)，相对结构零形变
  let worst = 0
  for (const id of domIds) {
    const a = before.get(id)!
    const b = after.get(id)!
    worst = Math.max(worst, Math.abs(b.x - a.x - 60), Math.abs(b.y - a.y - 40))
  }
  const hubMove = model.hubPosition(hubId)!
  const hud = Math.hypot(hubMove.x - (before.get(hubId)?.x ?? 0), hubMove.y - (before.get(hubId)?.y ?? 0))
  const ov = model.overlapStats()
  const audit = levelAudit(model)
  const il = interleave(audit)
  results.push({
    name: '7 拖动中心节点·整域平移',
    nodes: model.metrics().nodes,
    active: 0,
    ticks: 0,
    ms: 0,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: 0,
    notes: `域内 ${domIds.length} 节点形变 max=${worst.toFixed(4)}px hubMove=${hud.toFixed(1)}px`,
    pass: worst < 0.001 && ov.pairs === 0 && il.bad === 0,
  })
}

// ---------------------------------------------------------------------------
// 场景 0（基线）：从引擎坐标出发，什么都不拖，只跑力学
// 目的：确认新力学不会把已经排版好的图「揉散」
// ---------------------------------------------------------------------------
{
  const built = specToModel(universeSpec())
  const model = built.model
  const before = snapshot(model)
  const ids = model.ids()
  model.activateAll()
  const r = model.settleToRest(600)
  const after = snapshot(model)
  const disp = displacement(before, after, ids)
  const ov = model.overlapStats()
  const audit = levelAudit(model)
  const il = interleave(audit)
  const hubs = new Set(ids.map((i) => model.getNode(i)!.hubId!).filter(Boolean))
  let hubDrift = 0
  for (const h of hubs) {
    const p = before.get(h)!
    const q = model.hubPosition(h)!
    hubDrift = Math.max(hubDrift, Math.hypot(q.x - p.x, q.y - p.y))
  }
  results.unshift({
    name: '0 基线·引擎布局静置',
    nodes: model.metrics().nodes,
    active: model.metrics().active,
    ticks: r.ticks,
    ms: r.ticks * model.getConfig().tickMs,
    t90ms: r.t90 * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +r.stats.maxSpeed.toFixed(3),
    notes: `静置漂移 mean=${disp.mean.toFixed(2)} max=${disp.max.toFixed(2)} hubDrift=${hubDrift.toFixed(2)}`,
    pass: ov.pairs === 0 && il.bad === 0 && disp.max < 110,
  })
  detail['0 displacement'] = disp
}

// ---------------------------------------------------------------------------
// 场景 8（压力）：一次性新增 40 个同层节点 —— 只验收结构不变量
// 说明：40 个节点挂在同一个父节点下，几何上必须绕环铺开（弧长约 2000px），
// 物理在 8s 内铺不完，因此这里不要求「完全静止」，只要求：
//   不重叠、不层级交错、Hub 不动、原有节点不被整体拖走。
// ---------------------------------------------------------------------------
{
  const spec = domainSpec('natural-science')
  const built = specToModel(spec)
  const model = built.model
  const before = snapshot(model)
  const idsBefore = model.ids()
  const hub = spec.hubs[0]
  const anchorNode = model.ids().find((id) => (model.getNode(id)?.level ?? 0) === 1)!
  const a = model.getNode(anchorNode)!
  const anchorAngle = Math.atan2(a.y - hub.y, a.x - hub.x)
  const childR = a.homeR + HIER_REST
  const added: SyncNode[] = []
  for (let i = 0; i < 40; i++) {
    const ang = anchorAngle + ((i - 19.5) / 40) * 0.9
    const x = hub.x + Math.cos(ang) * childR
    const y = hub.y + Math.sin(ang) * childR
    added.push({
      id: `bench-stress-${i}`,
      x,
      y,
      radius: 6.5,
      level: a.level + 1,
      domain: 'natural-science',
      hubId: hub.id,
      homeR: childR,
      homeX: x,
      homeY: y,
    })
  }
  const nodes = model.ids().map((id) => ({ ...model.getNode(id)! }))
  const hubs = spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y }))
  const edges = spec.edges.map((e) => {
    const kind = e.kind as EdgeKind
    const pa = built.engine.get(e.source)
    const pb = built.engine.get(e.target)
    const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
    return { a: e.source, b: e.target, kind, rest: structuralRest(kind, d), crossDomain: e.crossDomain }
  })
  for (const n of added) edges.push({ a: anchorNode, b: n.id, kind: 'hierarchy', rest: HIER_REST })
  model.sync(hubs, [...nodes, ...added], edges)
  model.placeOnBand(added.map((n) => n.id))
  model.deactivateAll()
  model.activate(added.map((n) => n.id))
  model.activate(model.dirtyBandIds())
  model.activateAround(added.map((n) => n.id), 120, 1)
  const r = settleMeasured(model, 700)
  const after = snapshot(model)
  const disp = displacement(before, after, idsBefore)
  const audit = levelAudit(model)
  const il = interleave(audit)
  const ov = model.overlapStats()
  const hubMoved = Math.hypot(
    model.hubPosition(hub.id)!.x - before.get(hub.id)!.x,
    model.hubPosition(hub.id)!.y - before.get(hub.id)!.y,
  )
  results.push({
    name: '8 压力：一次加 40 节点',
    nodes: model.metrics().nodes,
    active: model.metrics().active,
    ticks: r.ticks,
    ms: r.ticks * model.getConfig().tickMs,
    t90ms: r.t90 * model.getConfig().tickMs,
    overlapPairs: ov.pairs,
    minGap: +ov.minGap.toFixed(1),
    interleave: il.bad,
    minLevelGap: +il.minGap.toFixed(1),
    labelCrowding: labelOverlapEstimate(model),
    maxSpeed: +r.stats.maxSpeed.toFixed(3),
    notes: `原有节点位移 mean=${disp.mean.toFixed(2)} max=${disp.max.toFixed(2)} hub=${hubMoved.toFixed(2)} ` +
      `重叠=${ov.pairs}(最小间隙 ${ov.minGap.toFixed(2)}) 未在8s内静止（预期）`,
    // 绕回中的节点「绝对光滑」不参与硬性不重叠，允许亚像素级重叠（用户明确接受：
    // 「极端情况下节点被卡在单一像素点上也行」）。这里只禁止 >1px 的实重叠。
    pass: ov.minGap > -1 && il.bad === 0 && hubMoved < 0.01 && disp.max < 120,
  })
  detail['8 displacement'] = disp
}

// --- 输出 -------------------------------------------------------------------
const json = process.argv.includes('--json')
if (json) {
  console.log(JSON.stringify({ results, detail }, null, 2))
} else {
  const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length))
  const padL = (s: string, n: number) => (s.length >= n ? s : ' '.repeat(n - s.length) + s)
  console.log('TKG 1.2.0 · 图谱力学基准（真实数据，166 节点 / 9 领域）\n')
  console.log(
    pad('场景', 30) +
      padL('节点', 6) +
      padL('激活', 6) +
      padL('tick', 6) +
      padL('90%ms', 8) +
      padL('收敛ms', 8) +
      padL('重叠', 6) +
      padL('最小间隙', 10) +
      padL('层交错', 8) +
      padL('层间距', 8) +
      padL('标签拥挤', 10) +
      padL('末速', 8) +
      '  结果',
  )
  for (const r of results) {
    console.log(
      pad(r.name, 30) +
        padL(String(r.nodes), 6) +
        padL(String(r.active), 6) +
        padL(String(r.ticks), 6) +
        padL(String(r.t90ms ?? '-'), 8) +
        padL(String(r.ms), 8) +
        padL(String(r.overlapPairs), 6) +
        padL(String(r.minGap), 10) +
        padL(String(r.interleave), 8) +
        padL(String(r.minLevelGap), 8) +
        padL(String(r.labelCrowding), 10) +
        padL(r.maxSpeed.toFixed(2), 8) +
        '  ' +
        (r.pass ? 'PASS' : 'FAIL'),
    )
  }
  console.log('\n说明：')
  console.log('  · 重叠 = 半径和重叠的节点对数（必须 0）')
  console.log('  · 层交错 = 「上一层最外半径 > 下一层最内半径」的领域数（必须 0）')
  console.log('  · 层间距 = 相邻两层的最小径向间隔（px，越大越清晰）')
  console.log('  · 标签拥挤 = 中心距 < rA+rB+24 的节点对数（标签占位粗估）')
  console.log('\n备注：')
  for (const r of results) console.log(`  ${r.name} → ${r.notes}`)
  const failed = results.filter((r) => !r.pass)
  console.log(
    `\n${results.length - failed.length}/${results.length} 场景通过` +
      (failed.length ? `：${failed.map((f) => f.name).join(' / ')}` : ''),
  )
  console.log('\n参数档位：')
  for (const view of ['universe', 'tree', 'local'] as const) {
    const c = FORCE_PROFILES[view]
    console.log(
      `  ${view}: 排斥=${c.repulsionAtContact}/${c.repulsionRange}px 空气=${c.contactGap} ` +
        `层级带=±${c.levelBandTol}px k=${c.levelBandStiffness} 层级弹簧=${c.hierarchyStiffness} ` +
        `关系弹簧=${c.relationStiffness} 阻尼=${c.dampingFast}/${c.dampingSlow} vMax=${c.vMax}`,
    )
  }
}

process.exitCode = results.every((r) => r.pass) ? 0 : 1
