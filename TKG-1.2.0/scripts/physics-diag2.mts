// 诊断 2：复现基准里「不收敛」的场景，逐 100 tick 打出最快节点与它的力分解
import fs from 'node:fs'
import path from 'node:path'
import { buildGraphSpec } from '../frontend/src/graph/graphEngine'
import type { Domain, KnowledgeNode } from '../frontend/src/types'
import { ForceModel, type SyncEdge, type SyncNode, type EdgeKind } from '../frontend/src/graph/forceModel'
import { HUB_PHYSICS, REST_LENGTHS, structuralRest, DRAG_PHYSICS } from '../frontend/src/graph/physicsConfig'

const DATA = path.join(process.cwd(), 'data')
const ALL = (JSON.parse(fs.readFileSync(path.join(DATA, 'nodes.json'), 'utf8')) as { items: KnowledgeNode[] }).items
const domains = JSON.parse(fs.readFileSync(path.join(DATA, 'domains.json'), 'utf8')) as Domain[]

const ST = {
  domain: 'all',
  mode: 'tree' as const,
  networkDepth: 2 as const,
  collapsed: new Set<string>(),
  selectedId: null,
  tag: '',
  query: '',
  showCrossDomain: true,
}

const spec = buildGraphSpec(ALL, domains, ST, 'zh')
const hubById = new Map(spec.hubs.map((h) => [h.id, h]))
const radius = new Map<string, number>()
for (const h of spec.hubs) radius.set(h.id, HUB_PHYSICS.radius)
for (const n of spec.nodes) radius.set(n.id, Math.max(n.size / 2, 6))
const engineAt = (id: string) => {
  const n = spec.nodes.find((x) => x.id === id)
  if (n) return { x: n.x, y: n.y }
  const h = hubById.get(id)
  return h ? { x: h.x, y: h.y } : undefined
}

const mk = () => {
  const model = new ForceModel('universe')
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
  const edges: SyncEdge[] = spec.edges.map((e) => {
    const kind = e.kind as EdgeKind
    const pa = engineAt(e.source)
    const pb = engineAt(e.target)
    const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : REST_LENGTHS[kind]
    return { a: e.source, b: e.target, kind, rest: structuralRest(kind, d), crossDomain: e.crossDomain }
  })
  model.sync(spec.hubs.map((h) => ({ id: h.id, x: h.x, y: h.y })), nodes, edges)
  return model
}

const model = mk()
model.deactivateAll()
const l1 = model.ids().filter((id) => (model.getNode(id)?.level ?? 0) === 1)
const target = l1[0]
const n0 = model.getNode(target)!
model.dragTo(target, n0.x + 90, n0.y - 110)
model.release(target)
model.activateDomain(n0.domain)
model.impulseAround(target, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
console.log(`拖动 ${target} (L1, ${n0.domain}) 148px，激活 ${model.activeIds().length} 个节点`)
console.log('hub 位置:', model.hubPosition(n0.hubId!), 'bandR=', model.bandRadiusOf(target), 'homeR=', n0.homeR.toFixed(1))

// 逐 tick 打印这一对的坐标与速度
{
  const other = 'n-epistemology'
  for (let i = 1; i <= 24; i++) {
    const s = model.step()
    const a = model.getNode(target)!
    const b = model.getNode(other)!
    const hub = model.hubPosition(a.hubId!)!
    const ang = (p: { x: number; y: number }) => (Math.atan2(p.y - hub.y, p.x - hub.x) * 180) / Math.PI
    console.log(
      `  t${i}: A=(${a.x.toFixed(1)},${a.y.toFixed(1)}) v=(${a.vx.toFixed(2)},${a.vy.toFixed(2)}) θ=${ang(a).toFixed(1)}° r=${Math.hypot(a.x - hub.x, a.y - hub.y).toFixed(1)} | ` +
        `B r=${Math.hypot(b.x - hub.x, b.y - hub.y).toFixed(1)} θ=${ang(b).toFixed(1)}° | 间距=${Math.hypot(a.x - b.x, a.y - b.y).toFixed(1)} coll=${s.overlapPairs}`,
    )
  }
}

model.startSettle()
for (let i = 1; i <= 401; i++) {
  const s = model.step()
  if (i % 100 !== 0) continue
  const list = model.activeIds().map((id) => ({ id, d: model.debugNode(id)! })).sort((a, b) => b.d.speed - a.d.speed)
  const top = list[0]
  console.log(
    `t${i}: v=${s.maxSpeed.toFixed(3)} step=${s.maxStep.toFixed(3)} active=${s.activeCount} coll=${s.overlapPairs} ` +
      `| 最快 ${top.id} L${top.d.level} v=${top.d.speed.toFixed(3)} 径向=${top.d.radial.toFixed(1)}/${top.d.bandR.toFixed(1)} ` +
      `[rep=${top.d.parts.rep.toFixed(2)} band=${top.d.parts.band.toFixed(2)} spring=${top.d.parts.spring.toFixed(2)} anchor=${top.d.parts.anchor.toFixed(2)}] deg=${top.d.degree}`,
  )
  const cs = model.debugCollisions(4)
  if (cs.length) console.log('      碰撞对:', JSON.stringify(cs))
  const moving = list.filter((x) => x.d.speed > 0.1)
  if (moving.length) console.log('      仍在动的:', moving.slice(0, 5).map((m) => `${m.id}(L${m.d.level},v=${m.d.speed.toFixed(2)})`).join(' '))
}

// 谁被谁挡住：打印最快节点与最近 5 个节点的距离/主被动
const fastest = model.activeIds().map((id) => ({ id, d: model.debugNode(id)! })).sort((a, b) => b.d.speed - a.d.speed)[0]
const fp = model.getNode(fastest.id)!
console.log(`\n最快节点 ${fastest.id}: ${JSON.stringify(fastest.d)}`)
const near = model
  .allIds()
  .filter((id) => id !== fastest.id)
  .map((id) => {
    const q = model.getNode(id)!
    return { id, d: Math.hypot(q.x - fp.x, q.y - fp.y), active: q.active, pinned: q.pinned, r: q.radius, level: q.level }
  })
  .sort((a, b) => a.d - b.d)
  .slice(0, 6)
console.log('最近的邻居:', near.map((x) => `${x.id}(L${x.level}, ${x.d.toFixed(1)}px, r=${x.r}${x.active ? '' : ', 静止'}${x.pinned ? ', hub' : ''})`).join('\n  '))
