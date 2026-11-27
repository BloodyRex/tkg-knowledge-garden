// 诊断：静态分析一张「引擎布局」在力学下的漂移与残余力来源
import fs from 'node:fs'
import path from 'node:path'
import { buildGraphSpec } from '../frontend/src/graph/graphEngine'
import type { Domain, KnowledgeNode } from '../frontend/src/types'
import { ForceModel, type SyncEdge, type SyncNode, type EdgeKind } from '../frontend/src/graph/forceModel'
import { HUB_PHYSICS, REST_LENGTHS, structuralRest } from '../frontend/src/graph/physicsConfig'

const DATA = path.join(process.cwd(), 'data')
const ALL = (JSON.parse(fs.readFileSync(path.join(DATA, 'nodes.json'), 'utf8')) as { items: KnowledgeNode[] }).items
const domains = JSON.parse(fs.readFileSync(path.join(DATA, 'domains.json'), 'utf8')) as Domain[]

const spec = buildGraphSpec(ALL, domains, {
  domain: 'all',
  mode: 'tree',
  networkDepth: 2,
  collapsed: new Set<string>(),
  selectedId: null,
  tag: '',
  query: '',
  showCrossDomain: true,
}, 'zh')

const model = new ForceModel('universe')
const hubById = new Map(spec.hubs.map((h) => [h.id, h]))
const radius = new Map<string, number>()
for (const h of spec.hubs) radius.set(h.id, HUB_PHYSICS.radius)
for (const n of spec.nodes) radius.set(n.id, Math.max(n.size / 2, 6))

const nodes: SyncNode[] = spec.nodes.map((n) => {
  const hub = hubById.get(`hub:${n.domainId}`)
  return {
    id: n.id,
    x: n.x,
    y: n.y,
    radius: Math.max(n.size / 2, 6),
    level: n.depth,
    domain: n.domainId,
    hubId: hub ? hub.id : null,
    homeR: hub ? Math.hypot(n.x - hub.x, n.y - hub.y) : 0,
    homeX: n.x,
    homeY: n.y,
  }
})
const engineAt = (id: string) => {
  const n = spec.nodes.find((x) => x.id === id)
  if (n) return { x: n.x, y: n.y }
  const h = spec.hubs.find((x) => x.id === id)
  return h ? { x: h.x, y: h.y } : undefined
}
const edges: SyncEdge[] = spec.edges.map((e) => {
  const kind = e.kind as EdgeKind
  const pa = engineAt(e.source)
  const pb = engineAt(e.target)
  const dd = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
  return { a: e.source, b: e.target, kind, rest: structuralRest(kind, dd), crossDomain: e.crossDomain }
})
model.sync(spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y })), nodes, edges)

const start = model.positions()
const engineDist = new Map<string, number>()
for (const n of spec.nodes) {
  const ids = model.ids()
  void ids
}
// 记录引擎下父子实际距离，用来看静止长度是否与引擎一致
const byId = new Map(ALL.map((n) => [n.id, n]))
const childDist: number[] = []
for (const e of edges) {
  if (e.kind !== 'hierarchy') continue
  const a = start.get(e.a)!
  const b = start.get(e.b)!
  childDist.push(Math.hypot(a.x - b.x, a.y - b.y))
}
childDist.sort((a, b) => a - b)
const pct = (p: number) => childDist[Math.floor((childDist.length - 1) * p)]
console.log('引擎父子圆心距分布:', {
  n: childDist.length,
  p10: pct(0.1).toFixed(1),
  p50: pct(0.5).toFixed(1),
  p90: pct(0.9).toFixed(1),
  max: childDist[childDist.length - 1].toFixed(1),
  rest: REST_LENGTHS.hierarchy,
})

const spokeDist: number[] = []
for (const e of edges) {
  if (e.kind !== 'spoke') continue
  const a = start.get(e.a)!
  const b = start.get(e.b)!
  spokeDist.push(Math.hypot(a.x - b.x, a.y - b.y))
}
spokeDist.sort((a, b) => a - b)
console.log('引擎辐条长度分布:', {
  n: spokeDist.length,
  min: spokeDist[0]?.toFixed(1),
  p50: spokeDist[Math.floor(spokeDist.length / 2)]?.toFixed(1),
  max: spokeDist[spokeDist.length - 1]?.toFixed(1),
  rest: REST_LENGTHS.spoke,
})

model.activateAll()
const r = model.settleToRest(900)
const end = model.positions()
const moves = model
  .ids()
  .map((id) => {
    const a = start.get(id)!
    const b = end.get(id)!
    const n = model.getNode(id)!
    return {
      id,
      dist: Math.hypot(a.x - b.x, a.y - b.y),
      level: n.level,
      radial: Math.hypot(b.x - model.hubPosition(n.hubId!)!.x, b.y - model.hubPosition(n.hubId!)!.y),
      homeR: n.homeR,
      dbg: model.debugNode(id)!,
    }
  })
  .sort((x, y) => y.dist - x.dist)

console.log(`\n收敛: ${r.ticks} ticks (${(r.ticks * 20) / 1000}s) maxSpeed=${r.stats.maxSpeed.toFixed(3)} maxStep=${r.stats.maxStep.toFixed(4)} moving=${r.stats.movingCount} collisionPairs=${r.stats.overlapPairs} asleep=${r.stats.asleep} overlap=${model.overlapStats().pairs}`)

// 逐 tick 追踪前 12 个 tick 的判稳分量
{
  const m2 = new ForceModel('universe')
  m2.sync(spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y })), nodes, edges)
  m2.activateAll()
  m2.startSettle()
  const trace: string[] = []
  for (let i = 0; i < 120; i++) {
    const s = m2.step()
    if (i < 12 || i % 5 === 0 || s.asleep)
      trace.push(`t${i + 1}: v=${s.maxSpeed.toFixed(4)} step=${s.maxStep.toFixed(4)} moving=${s.movingCount} coll=${s.overlapPairs} asleep=${s.asleep}`)
  }
  console.log('\n判稳追踪:')
  for (const t of trace.slice(0, 12)) console.log('  ' + t)
  console.log('  ... 尾部')
  for (const t of trace.slice(-8)) console.log('  ' + t)

  // 追查残速来源：每 50 tick 找出最快节点，给出力分解与位置变化
  {
    const m3 = new ForceModel('universe')
    m3.sync(spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y })), nodes, edges)
    m3.activateAll()
    m3.startSettle()
    for (let i = 1; i <= 300; i++) {
      m3.step()
      if (i % 50 !== 0) continue
      const all = m3.ids().map((id) => ({ id, d: m3.debugNode(id)! }))
      all.sort((a, b) => b.d.speed - a.d.speed)
      const top = all[0]
      const p0 = m3.getNode(top.id)!
      const x0 = p0.x, y0 = p0.y
      const vx0 = p0.vx, vy0 = p0.vy
      m3.step()
      console.log(
        `  t${i}: 最快 ${top.id} L${top.d.level} v=(${vx0.toFixed(4)},${vy0.toFixed(4)}) ` +
          `Δ=(${(p0.x - x0).toFixed(4)},${(p0.y - y0).toFixed(4)}) 径向=${top.d.radial.toFixed(2)}/${top.d.homeR.toFixed(2)} ` +
          `[rep=${top.d.parts.rep.toFixed(3)} band=${top.d.parts.band.toFixed(3)} spring=${top.d.parts.spring.toFixed(3)} anchor=${top.d.parts.anchor.toFixed(3)}] ` +
          `moving=${all.filter((n) => n.d.speed > 0.02).length}`,
      )
      i += 1
    }
  }
  // 找出最慢的那个节点
  const slow = m2.ids().map((id) => ({ id, ...m2.debugNode(id)! })).sort((a, b) => b.speed - a.speed).slice(0, 3)
  console.log('  末态最慢节点:', JSON.stringify(slow, null, 0))
}
console.log('\n漂移最大的 10 个节点:')
for (const m of moves.slice(0, 10)) {
  console.log(
    `  ${m.id.padEnd(34)} L${m.level} 漂移=${m.dist.toFixed(1)}px 径向=${m.radial.toFixed(1)}/${m.homeR.toFixed(1)} ` +
      `speed=${m.dbg.speed.toFixed(3)} F=${m.dbg.force.toFixed(3)} [rep=${m.dbg.parts.rep.toFixed(3)} band=${m.dbg.parts.band.toFixed(3)} ` +
      `spring=${m.dbg.parts.spring.toFixed(3)} anchor=${m.dbg.parts.anchor.toFixed(3)}] deg=${m.dbg.degree}`,
  )
}
const speeds = moves.map((m) => m.dbg.speed).filter((s) => s > 0.02)
console.log(`\n仍在动（speed>0.02）的节点数: ${speeds.length} / ${moves.length}`)
const meanDrift = moves.reduce((s, m) => s + m.dist, 0) / moves.length
console.log(`平均漂移=${meanDrift.toFixed(1)}px 中位=${moves.map((m) => m.dist).sort((a, b) => a - b)[Math.floor(moves.length / 2)].toFixed(1)}px`)
