// =============================================================================
// ForceModel —— 纯力学的图谱布局引擎（1.2.0）
// =============================================================================
//
// 与 1.1.0 的差别（1.1.0 的力学写在 GraphAdapter 里，且只是「拖动时让邻居让位」）：
//
//   · 持续排斥：不再「只在即将重叠时才排斥」。半径范围内的每一对节点都互相推，
//     强度按 (pairMin/d)² 放大 —— 节点会主动去找合理空间。
//   · 层级距离是**柔性约束**：径向死区内零受力，越界才回拉，没有硬投影。
//     层级顺序由 homeR（引擎算出的层半径）保证，切向完全自由。
//   · Hub 是 pinned 锚点：不接受任何力；拖动 = 整域刚性平移。
//   · 关系引力按 √度 归一 + 单节点力上限：高连接度节点不会吸干一圈邻居。
//   · 激活集（active）：平时只让「被拖动的局部 + 邻域」参与积分，其余节点作为
//     静止障碍物提供力场。新增节点只做局部重新布局，不重启全图。
//   · 收敛判据：连续 N 个 tick 速度与位移同时低于阈值即停，时间只当保险丝。
//
// 本文件不 import cytoscape / DOM —— 因此可以在 Node 里跑基准脚本
// （scripts/physics-bench.mts），用真实数据给出量化结论。
//
// 确定性：迭代顺序固定（按 id 插入序），重合节点的分离方向由 id 哈希派生，
// 无 Math.random()，同一输入必然得到同一输出。

import { forceConfigFor, HUB_PHYSICS, type ForceConfig, type ForceView } from './physicsConfig'

export type EdgeKind = 'hierarchy' | 'relation' | 'spoke'

export interface Vec {
  x: number
  y: number
}

export interface SyncHub {
  id: string
  x: number
  y: number
}

export interface SyncNode {
  id: string
  x: number
  y: number
  radius: number
  /** 层级深度（0 = 挂在 Hub 上的一级节点），用于指标统计。 */
  level: number
  domain: string
  /** 所属 Hub 的 id（`hub:<domain>`）；局部网络里没有 Hub。 */
  hubId: string | null
  /** 该层级的**结构半径**（引擎坐标到 Hub 的距离）—— 只读，用于指标与验收。 */
  homeR: number
  /** 弱锚点（结构位置 / 用户落点）—— 只防长期漂移。 */
  homeX: number
  homeY: number
  /** 结构方位角（引擎坐标相对 Hub 的角度）—— 同层顺序锁的依据。 */
  homeAngle?: number
  pinned?: boolean
}

export interface SyncEdge {
  a: string
  b: string
  kind: EdgeKind
  /** 静止长度，**已含**两端半径（由适配器按 kind 算好）。 */
  rest: number
  crossDomain?: boolean
}

export interface ForceNode extends SyncNode {
  vx: number
  vy: number
  fx: number
  fy: number
  pinned: boolean
  active: boolean
  degree: number
  /** 该节点挂了多少个孩子（hierarchy 边）；兄弟越多，方位牵引越弱。 */
  children: number
  /**
   * 力学实际使用的**层带半径**：取 max(结构半径, 该层容量所需半径)。
   * 同一 (Hub, 层级) 的所有节点共用一个值；新增节点把层挤满时整层外扩，
   * 而不是让它们互相重叠或挤进下一层。
   */
  bandR: number
  /** Hub 松手后的回位目标（未拖过时为 undefined，等价于 homeX/homeY）。 */
  retX?: number
  retY?: number
  /** 结构方位角（引擎给的）。 */
  homeAngle?: number
  /** 结构扇区 [a0,a1] —— 节点只允许在自己的扇区内活动，这是「实线不交叉」的保证。 */
  wedge0?: number
  wedge1?: number
  /** 诊断用：各分量的合力贡献（0 表示该分量本 tick 未发力）。 */
  parts: { rep: Vec; band: Vec; spring: Vec; anchor: Vec }
}

export interface StepStats {
  maxSpeed: number
  maxStep: number
  kinetic: number
  movingCount: number
  activeCount: number
  overlapPairs: number
  /** 本 tick 是否已满足收敛条件。 */
  asleep: boolean
}

export interface MetricsSnapshot {
  nodes: number
  hubs: number
  active: number
  overlapPairs: number
  minEdgeGap: number
  maxSpeed: number
  kinetic: number
  settleTicks: number
  settleMs: number
  asleep: boolean
}

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** 把角度差归一到「偏向某个方向」的一个周期内（-1: 取负侧, 1: 取正侧, 0: 就近） */
function normRel(v: number, side: -1 | 0 | 1): number {
  let x = v
  while (x > Math.PI) x -= Math.PI * 2
  while (x < -Math.PI) x += Math.PI * 2
  if (side < 0 && x > 0) x -= Math.PI * 2
  if (side > 0 && x < 0) x += Math.PI * 2
  return x
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export class ForceModel {
  private cfg: ForceConfig
  private view: ForceView

  private byId = new Map<string, ForceNode>()
  private arr: ForceNode[] = []
  private edges: SyncEdge[] = []
  private adj = new Map<string, SyncEdge[]>()

  private draggingId: string | null = null
  /** 本 tick 之外：层带半径发生变化（新增节点把层挤满等）的节点。 */
  private bandDirty = new Set<string>()
  /** 正在「绕回父节点方位」的节点（允许走环外道）。 */
  private crossing = new Set<string>()
  /**
   * 每个「绕回中」节点的**旋转方向**（+1 逆时针 / −1 顺时针）。
   * 必须锁住：在正对面（|Δθ|≈π）附近 sign(Δθ) 每帧翻号，节点会在对面来回抖，
   * 永远走不出去（实测 8 秒原地不动、dAng 在 ±179 之间跳）。
   */
  private crossDir = new Map<string, number>()
  private idleFrames = 0
  private settleTicks = 0
  private settleStartTick = 0
  private running = false
  private maxSpeed = 0
  private maxStep = 0
  private kinetic = 0

  constructor(view: ForceView) {
    this.view = view
    this.cfg = forceConfigFor(view)
  }

  // --- 配置 / 视图 ---------------------------------------------------------
  setView(view: ForceView): void {
    this.view = view
    this.cfg = forceConfigFor(view)
    this.recomputeBands()
  }

  getView(): ForceView {
    return this.view
  }

  getConfig(): ForceConfig {
    return this.cfg
  }

  // --- 数据同步 ------------------------------------------------------------
  /**
   * 把「当前可见的图谱」同步进模型。
   * 已存在的节点保留位置与速度（不跳变），只更新结构字段；新节点按给定位置落座；
   * 消失的节点从模型里移除。返回新增节点 id（调用方可据此做局部重新布局）。
   */
  sync(hubs: SyncHub[], nodes: SyncNode[], edges: SyncEdge[]): string[] {
    const seen = new Set<string>()
    const added: string[] = []

    const upsert = (def: SyncNode): void => {
      seen.add(def.id)
      const existed = this.byId.get(def.id)
      if (existed) {
        existed.radius = def.radius
        existed.level = def.level
        existed.domain = def.domain
        existed.hubId = def.hubId
        existed.homeR = def.homeR
        if (def.homeAngle !== undefined) existed.homeAngle = def.homeAngle
        existed.pinned = !!def.pinned
        // Hub 的位置必须跟随调用方给的坐标（sharedPos 或引擎坐标）。1.2.0 首版
        // 只在新建时写入 Hub 位置，于是「引擎重算后的 homeR」和「模型里旧的 Hub」
        // 处在两个坐标帧 —— 层级审计会出现 20 处交错、minLevelGap -121px。
        if (existed.pinned) {
          existed.x = def.x
          existed.y = def.y
          existed.homeX = def.x
          existed.homeY = def.y
        }
        // homeX/homeY 是锚点，由调用方在 restore/reset 时显式 setPositions；
        // 常规同步不覆盖，避免折叠/展开把锚点拖回引擎位置。
        return
      }
      const node: ForceNode = {
        ...def,
        vx: 0,
        vy: 0,
        fx: 0,
        fy: 0,
        pinned: !!def.pinned,
        active: !def.pinned,
        degree: 0,
        children: 0,
        bandR: def.homeR,
        homeAngle: def.homeAngle,
        parts: { rep: { x: 0, y: 0 }, band: { x: 0, y: 0 }, spring: { x: 0, y: 0 }, anchor: { x: 0, y: 0 } },
      }
      this.byId.set(node.id, node)
      added.push(node.id)
    }

    // Hub 作为 pinned 节点进入模型：它必须参与「推开别人」的排斥与辐条弹簧。
    // 1.1.0 只把 Hub 半径读进配对公式，从未把它放进力学集合，辐条弹簧与 Hub
    // 安全间距实际上一直是失效的。
    for (const h of hubs) {
      upsert({
        id: h.id,
        x: h.x,
        y: h.y,
        radius: HUB_PHYSICS.radius,
        level: -1,
        domain: h.id.startsWith('hub:') ? h.id.slice(4) : h.id,
        hubId: null,
        homeR: 0,
        homeX: h.x,
        homeY: h.y,
        pinned: true,
      })
    }
    for (const def of nodes) upsert(def)
    for (const id of [...this.byId.keys()]) {
      if (!seen.has(id)) this.byId.delete(id)
    }

    this.edges = edges.filter((e) => this.byId.has(e.a) && this.byId.has(e.b))
    this.adj.clear()
    for (const n of this.byId.values()) {
      n.degree = 0
      n.children = 0
    }
    for (const e of this.edges) {
      ;(this.adj.get(e.a) ?? this.adj.set(e.a, []).get(e.a)!).push(e)
      ;(this.adj.get(e.b) ?? this.adj.set(e.b, []).get(e.b)!).push(e)
      this.byId.get(e.a)!.degree += 1
      this.byId.get(e.b)!.degree += 1
      if (e.kind === 'hierarchy') {
        // 谁是父？层带半径更大的那个是孩子（父更靠内）
        const na = this.byId.get(e.a)!
        const nb = this.byId.get(e.b)!
        const parent = na.bandR <= nb.bandR ? na : nb
        parent.children += 1
      }
    }

    // 固定迭代顺序（插入序 + id 排序，保证跨会话确定性）
    this.arr = [...this.byId.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    this.computeWedges()
    this.recomputeBands()
    return added.filter((id) => !this.byId.get(id)?.pinned)
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  getNode(id: string): ForceNode | undefined {
    return this.byId.get(id)
  }

  /** 知识节点 id（不含 Hub）。 */
  ids(): string[] {
    return this.arr.filter((n) => !n.pinned).map((n) => n.id)
  }

  allIds(): string[] {
    return this.arr.map((n) => n.id)
  }

  hubPosition(hubId: string): Vec | undefined {
    const n = this.byId.get(hubId)
    return n && n.pinned ? { x: n.x, y: n.y } : undefined
  }

  positions(): Map<string, Vec> {
    const out = new Map<string, Vec>()
    for (const n of this.arr) out.set(n.id, { x: n.x, y: n.y })
    return out
  }

  /** 直接写入位置（恢复布局 / 重置布局用），同时清速度。 */
  setPositions(map: Map<string, Vec>, alsoAnchor = true): void {
    for (const n of this.arr) {
      const p = map.get(n.id)
      if (!p) continue
      n.x = p.x
      n.y = p.y
      n.vx = 0
      n.vy = 0
      if (alsoAnchor && !n.pinned) {
        n.homeX = p.x
        n.homeY = p.y
      }
    }
  }

  // --- 拖动 ---------------------------------------------------------------
  /** 被拖动的节点：位置跟随指针，速度清零（不累积惯性），并标记为用户控制。 */
  dragTo(id: string, x: number, y: number): void {
    const n = this.byId.get(id)
    if (!n) return
    n.x = x
    n.y = y
    n.vx = 0
    n.vy = 0
    this.draggingId = id
  }

  /** 松手：把落点作为新的锚点（用户意图），速度保留一点惯性但不外传。 */
  release(id: string): void {
    const n = this.byId.get(id)
    this.draggingId = null
    if (!n) return
    n.homeX = n.x
    n.homeY = n.y
    n.vx *= 0.25
    n.vy *= 0.25

    // 跨心松手：落点明显偏离父节点方位（被拖到 Hub 另一侧）时，给一个沿环的初速度。
    // 否则只能靠层带+弹簧慢慢「蹭」回去 —— 实测 200° 要 6 秒以上。
    if (!n.hubId) return
    const hub = this.byId.get(n.hubId)
    if (!hub) return
    const thc = Math.atan2(n.y - hub.y, n.x - hub.x)
    for (const e of this.adj.get(id) ?? []) {
      if (e.kind !== 'hierarchy') continue
      const other = this.byId.get(e.a === id ? e.b : e.a)
      if (!other || !other.hubId || other.hubId !== n.hubId) continue
      const thp = Math.atan2(other.y - hub.y, other.x - hub.x)
      let dth = thc - thp
      while (dth > Math.PI) dth -= Math.PI * 2
      while (dth < -Math.PI) dth += Math.PI * 2
      if (Math.abs(dth) < 1.0) break
      const s = -Math.sign(dth) // 朝父节点方位转
      const kick = this.cfg.vMax * 0.7
      n.vx += -Math.sin(thc) * kick * s
      n.vy += Math.cos(thc) * kick * s
      break
    }
  }

  /**
   * Hub 拖动 = 整个领域刚性平移：Hub 自身、所属节点、它们的锚点一起移动。
   * 父子关系、层半径（相对 Hub）全部保持不变。
   */
  translateDomain(hubId: string, dx: number, dy: number): void {
    this.draggingId = hubId
    if (!dx && !dy) return
    const hub = this.byId.get(hubId)
    if (!hub) return
    hub.x += dx
    hub.y += dy
    // Hub 自己的锚点**不动** —— 它就是「结构位置」，回位弹簧的参照。
    // （早期版本把锚点一起平移，于是 offset 永远为 0：既夹不住、也回不去。）
    for (const n of this.arr) {
      if (n.pinned || n.hubId !== hubId) continue
      n.x += dx
      n.y += dy
      n.homeX += dx
      n.homeY += dy
    }
  }

  /** 松开 Hub：位置已经是新真值，把锚点对齐并清速度。 */
  releaseDomain(hubId: string): void {
    this.draggingId = null
    const hub = this.byId.get(hubId)
    if (!hub) return
    // 回位目标 = 结构原点 + 有界偏移：落点越远，回来的位置也略微往那边靠，
    // 但永不超过 hubRestMax —— 既「与拖动位置相关」，又不会真的把领域搬走。
    const ox = hub.x - hub.homeX
    const oy = hub.y - hub.homeY
    const d = Math.hypot(ox, oy)
    const cap = this.cfg.hubRestMax
    const k = d > cap && d > 1e-6 ? cap / d : 1
    hub.retX = hub.homeX + ox * k
    hub.retY = hub.homeY + oy * k
    hub.vx = 0
    hub.vy = 0
  }

  // --- 激活集 -------------------------------------------------------------
  activateAll(): void {
    for (const n of this.arr) n.active = !n.pinned
  }

  deactivateAll(): void {
    for (const n of this.arr) n.active = false
  }

  activate(ids: Iterable<string>): void {
    for (const id of ids) {
      const n = this.byId.get(id)
      if (n && !n.pinned) n.active = true
    }
  }

  /** 以给定节点为中心，激活半径内 / 指定跳数内的节点。 */
  activateAround(ids: Iterable<string>, radius: number, hops = 2): void {
    const seeds = [...ids].filter((id) => this.byId.has(id))
    if (!seeds.length) return
    // 跳数扩散（父子 / 关系都算一跳）
    let frontier = new Set(seeds)
    const reached = new Set(seeds)
    for (let h = 0; h < hops; h++) {
      const next = new Set<string>()
      for (const id of frontier) {
        for (const e of this.adj.get(id) ?? []) {
          const other = e.a === id ? e.b : e.a
          if (!reached.has(other)) {
            reached.add(other)
            next.add(other)
          }
        }
      }
      frontier = next
    }
    // 几何邻域
    for (const seedId of seeds) {
      const s = this.byId.get(seedId)
      if (!s) continue
      for (const n of this.arr) {
        if (reached.has(n.id)) continue
        if (Math.hypot(n.x - s.x, n.y - s.y) <= radius) reached.add(n.id)
      }
    }
    for (const id of reached) {
      const n = this.byId.get(id)
      if (n && !n.pinned) n.active = true
    }
  }

  /** 某节点所在的领域整域激活（领域不大时用于拖动：整簇自然松弛）。 */
  activateDomain(domain: string): string[] {
    const ids: string[] = []
    for (const n of this.arr) {
      if (n.domain !== domain || n.pinned) continue
      n.active = true
      ids.push(n.id)
    }
    return ids
  }

  domainSize(domain: string): number {
    let c = 0
    for (const n of this.arr) if (!n.pinned && n.domain === domain) c++
    return c
  }

  /**
   * 松手瞬间的「邻里响应」：给附近的自由节点一个很小的离心速度，
   * 让周围的节点像被轻轻拨开一样自然让位（需求 C2）。有上限、会衰减。
   */
  impulseAround(id: string, k: number, radius: number): void {
    const src = this.byId.get(id)
    if (!src) return
    for (const n of this.arr) {
      if (n.id === id || n.pinned) continue
      const dx = n.x - src.x
      const dy = n.y - src.y
      const d = Math.hypot(dx, dy) || 1
      if (d > radius) continue
      const falloff = 1 - d / radius
      const push = k * falloff * falloff
      n.vx = clamp(n.vx + (dx / d) * push, -this.cfg.vMax, this.cfg.vMax)
      n.vy = clamp(n.vy + (dy / d) * push, -this.cfg.vMax, this.cfg.vMax)
    }
  }

  /**
   * 层带半径 = max(结构半径, 该层容量所需半径)，并按层级向外递推。
   *
   * 为什么需要它：物理引擎无法「重排」层级，但如果一个层级被新增节点塞满，
   * 硬守住结构半径只会让节点互相压（重叠）或被排斥力顶进下一层（层级交错）。
   * 让整层按容量外扩，既保住层级顺序，也保住不重叠 —— 这正是引擎在新节点入库后
   * 会做的事，只是这里由力学自己完成，不需要重算全图。
   */
  private recomputeBands(): void {
    const cfg = this.cfg
    const prev = new Map<string, number>()
    for (const n of this.arr) prev.set(n.id, n.bandR)
    this.bandDirty.clear()
    // (hubId|level) → 结构半径最大值 / 半径之和 / 数量
    const groups = new Map<string, { hubId: string; level: number; maxR: number; rSum: number; n: number }>()
    for (const n of this.arr) {
      if (n.pinned || !n.hubId) {
        n.bandR = 0
        continue
      }
      const key = `${n.hubId}|${n.level}`
      const g = groups.get(key) ?? { hubId: n.hubId, level: n.level, maxR: 0, rSum: 0, n: 0 }
      g.maxR = Math.max(g.maxR, n.homeR)
      g.rSum += n.radius
      g.n++
      groups.set(key, g)
    }
    // 每个 Hub 内按层级升序递推，保证层与层至少隔 levelStepMin
    const byHub = new Map<string, { level: number; r: number }[]>()
    for (const g of groups.values()) {
      const arc = 2 * (g.rSum / g.n) + cfg.contactGap + cfg.levelLabelRoom
      const need = ((arc * g.n) / (Math.PI * 2)) * cfg.levelPackFactor
      const r = Math.max(g.maxR, need)
      const list = byHub.get(g.hubId) ?? []
      list.push({ level: g.level, r })
      byHub.set(g.hubId, list)
    }
    const bandOf = new Map<string, number>()
    for (const [hubId, list] of byHub) {
      list.sort((a, b) => a.level - b.level)
      let prev = 0
      for (let i = 0; i < list.length; i++) {
        const item = list[i]
        const r = i === 0 ? item.r : Math.max(item.r, prev + cfg.levelStepMin)
        bandOf.set(`${hubId}|${item.level}`, r)
        prev = r
      }
    }
    for (const n of this.arr) {
      if (n.pinned || !n.hubId) continue
      n.bandR = bandOf.get(`${n.hubId}|${n.level}`) ?? n.homeR
      const was = prev.get(n.id)
      if (was !== undefined && Math.abs(was - n.bandR) > 0.5) this.bandDirty.add(n.id)
    }
  }

  /**
   * 新增节点「就位」：直接放到「父节点方位角 + 自己的层带半径」上。
   *
   * 为什么：新节点的初始坐标往往离它的层带很远（引擎重排后坐标系变了，或调用方
   * 只给了一个粗略位置），靠力学走过去要走几十上百像素、还要绕开邻居 —— 实测
   * 一次新增 12 个节点要 6.5 秒才静下来。按结构直接落位后，力学只需要处理局部
   * 拥挤，收敛时间降到和普通拖动同一量级。
   *
   * 位置仍然是「结构推导」的（父节点方向 + 层半径），不引入随机数：
   * 同一份数据永远得到同一个落点。
   */
  placeOnBand(ids: Iterable<string>): void {
    for (const id of ids) {
      const n = this.byId.get(id)
      if (!n || n.pinned || !n.hubId || n.bandR <= 0) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      // 父节点方位角（取第一条 hierarchy 边的对端）
      let angle = Number.NaN
      for (const e of this.adj.get(id) ?? []) {
        if (e.kind !== 'hierarchy') continue
        const other = e.a === id ? e.b : e.a
        const p = this.byId.get(other)
        if (!p || p.id === id) continue
        angle = Math.atan2(p.y - hub.y, p.x - hub.x)
        break
      }
      if (!Number.isFinite(angle)) {
        // 没有父节点：用 id 哈希取一个确定的方向
        angle = ((hashStr(id) % 360) * Math.PI) / 180
      }
      // 同父兄弟之间做一点确定性错位，避免全部落在同一射线上
      const jitter = ((hashStr(id) % 97) / 97 - 0.5) * 0.28
      const a = angle + jitter
      n.x = hub.x + Math.cos(a) * n.bandR
      n.y = hub.y + Math.sin(a) * n.bandR
      n.homeX = n.x
      n.homeY = n.y
      n.vx = 0
      n.vy = 0
    }
  }

  /**
   * 把结构基准（homeR）重置为「当前位置到 Hub 的距离」。
   * 只在坐标被整体替换成引擎坐标（重置布局）时调用：那一刻当前位置就是结构位置。
   */
  rebaseStructure(ids?: Iterable<string>): void {
    const list = ids ? [...ids] : this.arr.map((n) => n.id)
    for (const id of list) {
      const n = this.byId.get(id)
      if (!n || n.pinned || !n.hubId) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      n.homeR = Math.hypot(n.x - hub.x, n.y - hub.y)
    }
    this.recomputeBands()
  }

  /** 层带被挤满而外扩的节点：调用方应把它们一起纳入激活集（整层外移）。 */
  dirtyBandIds(): string[] {
    return [...this.bandDirty]
  }

  /** 供指标：某节点当前的层带目标半径。 */
  bandRadiusOf(id: string): number | undefined {
    return this.byId.get(id)?.bandR
  }

  // --- 一个 tick -----------------------------------------------------------
  step(): StepStats {
    const cfg = this.cfg
    this.settleTicks++
    this.resetForces()
    this.computeCrossing()
    this.applyRepulsion(cfg)
    this.applyLevelBands(cfg)
    this.applySprings(cfg)
    this.applyAnchors(cfg)
    this.applyCrossingReturn(cfg)
    if (cfg.angularOrderLock) this.enforceWedges()
    this.stepHubReturns(cfg)
    const integ = this.integrate(cfg)
    const collided = this.resolveCollisions(cfg)

    const still =
      this.maxSpeed <= cfg.sleepSpeed &&
        this.maxStep <= cfg.sleepStep &&
        !collided.changed &&
        !this.hubsNeedReturn() &&
        this.crossing.size === 0
    if (still) this.idleFrames++
    else this.idleFrames = 0

    const timedOut = this.settleTicks - this.settleStartTick > cfg.maxSettleTicks
    const asleep = this.idleFrames >= cfg.sleepFrames || timedOut

    return {
      maxSpeed: this.maxSpeed,
      maxStep: this.maxStep,
      kinetic: this.kinetic,
      movingCount: integ.moved,
      activeCount: integ.active,
      overlapPairs: collided.pairs,
      asleep,
    }
  }

  /** 开始一次 settle：清计数，重新计收敛时长。 */
  startSettle(): void {
    this.idleFrames = 0
    this.settleTicks = 0
    this.settleStartTick = 0
    this.running = true
  }

  stopSettle(): void {
    this.running = false
    for (const n of this.arr) {
      n.vx = 0
      n.vy = 0
    }
  }

  isRunning(): boolean {
    return this.running
  }

  activeIds(): string[] {
    return this.arr.filter((n) => n.active && !n.pinned).map((n) => n.id)
  }

  metrics(): MetricsSnapshot {
    const { pairs, minGap } = this.overlapStats()
    return {
      nodes: this.arr.filter((n) => !n.pinned).length,
      hubs: this.arr.filter((n) => n.pinned).length,
      active: this.arr.filter((n) => n.active && !n.pinned).length,
      overlapPairs: pairs,
      minEdgeGap: minGap,
      maxSpeed: this.maxSpeed,
      kinetic: this.kinetic,
      settleTicks: this.settleTicks,
      settleMs: this.settleTicks * this.cfg.tickMs,
      asleep: this.idleFrames >= this.cfg.sleepFrames,
    }
  }

  // --- 内部：力的各分量 ----------------------------------------------------
  /**
   * 「正在绕回」的节点：被拖到 Hub 另一侧、与父节点方位差 > 0.9rad 的节点。
   *
   * 这类节点如果被按在它自己的层带上，就只能**挤过一圈同类节点**回到原位 ——
   * 实测在 27 个节点的环上根本挤不过去，8 秒后仍卡在对面（用户反馈的现象）。
   * 给它们一条「外道」：绕回期间暂时不受层带约束、碰撞修正也不夹径向，
   * 于是它们从环外侧滑过去，回到父节点方位后再落回自己的层带。
   */
  private computeCrossing(): void {
    this.crossing.clear()
    const keep = new Set<string>()
    for (const n of this.arr) {
      if (n.pinned || !n.hubId) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      const thc = Math.atan2(n.y - hub.y, n.x - hub.x)
      for (const e of this.adj.get(n.id) ?? []) {
        if (e.kind !== 'hierarchy') continue
        const other = this.byId.get(e.a === n.id ? e.b : e.a)
        if (!other || other.hubId !== n.hubId) continue
        const thp = Math.atan2(other.y - hub.y, other.x - hub.x)
        let dth = thc - thp
        while (dth > Math.PI) dth -= Math.PI * 2
        while (dth < -Math.PI) dth += Math.PI * 2
        if (Math.abs(dth) > 0.9) {
          this.crossing.add(n.id)
          if (!this.crossDir.has(n.id)) {
            // 方向只在「进入绕回状态」时决定一次；正对面用 id 哈希打破对称
            const s =
              Math.abs(dth) > Math.PI - 0.08
                ? hashStr(n.id) % 2 === 0
                  ? 1
                  : -1
                : Math.sign(dth)
            this.crossDir.set(n.id, s || 1)
          }
        }
        keep.add(n.id)
        break
      }
    }
    // 结束绕回的节点清掉方向锁
    for (const id of [...this.crossDir.keys()]) if (!keep.has(id)) this.crossDir.delete(id)
  }

  private resetForces(): void {
    for (const n of this.arr) {
      n.fx = 0
      n.fy = 0
      n.parts.rep.x = 0
      n.parts.rep.y = 0
      n.parts.band.x = 0
      n.parts.band.y = 0
      n.parts.spring.x = 0
      n.parts.spring.y = 0
      n.parts.anchor.x = 0
      n.parts.anchor.y = 0
    }
  }

  /** 诊断：单个节点当前的力分解 + 结构指标（供基准脚本 / 控制台排查）。 */
  debugNode(id: string):
    | {
        id: string
        level: number
        degree: number
        active: boolean
        speed: number
        force: number
        parts: { rep: number; band: number; spring: number; anchor: number }
        radial: number
        homeR: number
        bandR: number
      }
    | undefined {
    const n = this.byId.get(id)
    if (!n) return undefined
    const hub = n.hubId ? this.byId.get(n.hubId) : undefined
    const radial = hub ? Math.hypot(n.x - hub.x, n.y - hub.y) : 0
    const mag = (v: Vec) => Math.hypot(v.x, v.y)
    return {
      id,
      level: n.level,
      degree: n.degree,
      active: n.active,
      speed: Math.hypot(n.vx, n.vy),
      force: Math.hypot(n.fx, n.fy),
      parts: {
        rep: mag(n.parts.rep),
        band: mag(n.parts.band),
        spring: mag(n.parts.spring),
        anchor: mag(n.parts.anchor),
      },
      radial,
      homeR: n.homeR,
      bandR: n.bandR,
    }
  }

  /** 供适配器判断是否需要跑一次 settle。 */
  private pairMin(a: ForceNode, b: ForceNode): number {
    const hubPair = a.pinned || b.pinned
    const air = hubPair ? Math.max(this.cfg.contactGap, this.cfg.hubClearance) : this.cfg.contactGap
    return a.radius + b.radius + air
  }

  /** A1 持续排斥（空间网格裁剪）。 */
  private applyRepulsion(cfg: ForceConfig): void {
    const arr = this.arr
    if (arr.length < 2) return
    const cell = cfg.repulsionRange
    const grid = new Map<string, number[]>()
    const cellOf = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`
    for (let i = 0; i < arr.length; i++) {
      const n = arr[i]
      const key = cellOf(n.x, n.y)
      const bucket = grid.get(key)
      if (bucket) bucket.push(i)
      else grid.set(key, [i])
    }

    for (let i = 0; i < arr.length; i++) {
      const a = arr[i]
      const cx = Math.floor(a.x / cell)
      const cy = Math.floor(a.y / cell)
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const bucket = grid.get(`${gx},${gy}`)
          if (!bucket) continue
          for (const j of bucket) {
            if (j <= i) continue // 每对只算一次
            const b = arr[j]
            if (a.pinned && b.pinned) continue
            const dx = a.x - b.x
            const dy = a.y - b.y
            const dist = Math.hypot(dx, dy)
            const reach = cfg.repulsionRange + a.radius + b.radius
            if (dist > reach) continue
            const min = this.pairMin(a, b)
            let ux: number
            let uy: number
            if (dist < 0.01) {
              // 完全重合：方向由 id 对哈希派生（确定性）
              const ang = ((hashStr(a.id + b.id) % 360) * Math.PI) / 180
              ux = Math.cos(ang)
              uy = Math.sin(ang)
            } else {
              ux = dx / dist
              uy = dy / dist
            }
            const ratio = min / Math.max(dist, min * 0.3)
            let f = cfg.repulsionAtContact * ratio * ratio
            f = Math.min(f, cfg.repulsionMax)
            // 距离越远越弱（在 reach 处平滑归零，避免力的硬边）
            const falloff = 1 - dist / reach
            f *= falloff * falloff
            if (a.pinned) {
              b.fx -= ux * f
              b.fy -= uy * f
              b.parts.rep.x -= ux * f
              b.parts.rep.y -= uy * f
            } else if (b.pinned) {
              a.fx += ux * f
              a.fy += uy * f
              a.parts.rep.x += ux * f
              a.parts.rep.y += uy * f
            } else {
              a.fx += ux * f
              a.fy += uy * f
              b.fx -= ux * f
              b.fy -= uy * f
              a.parts.rep.x += ux * f
              a.parts.rep.y += uy * f
              b.parts.rep.x -= ux * f
              b.parts.rep.y -= uy * f
            }
          }
        }
      }
    }
  }

  /**
   * A2 层级距离约束（柔性）：只在越出死区后回拉，径向；切向零约束。
   * 这条约束的角色：保证「层级越低，离所属 Hub 越远」不被其它力破坏，
   * 但不把节点钉死在某个固定点（1.1.0 的硬投影就是「钉死」）。
   */
  private applyLevelBands(cfg: ForceConfig): void {
    for (const n of this.arr) {
      if (n.pinned || !n.active) continue
      if (!n.hubId || n.bandR <= 0) continue
      if (this.crossing.has(n.id)) continue // 绕回期间走环外道，不压层带
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      const dx = n.x - hub.x
      const dy = n.y - hub.y
      const r = Math.hypot(dx, dy)
      if (r < 1e-3) continue
      const err = r - n.bandR
      const over = Math.abs(err) - cfg.levelBandTol
      if (over <= 0) continue
      const mag = Math.min(cfg.levelBandMax, cfg.levelBandStiffness * over)
      const dir = err > 0 ? -1 : 1 // 太远向内拉，太近向外推
      n.fx += (dx / r) * mag * dir
      n.fy += (dy / r) * mag * dir
      n.parts.band.x += (dx / r) * mag * dir
      n.parts.band.y += (dy / r) * mag * dir
    }
  }

  /** A3 弹簧（层级 / 辐条 / 关系）。 */
  private applySprings(cfg: ForceConfig): void {
    const relForce = new Map<string, Vec>()
    const hierForce = new Map<string, Vec>()
    for (const e of this.edges) {
      const a = this.byId.get(e.a)
      const b = this.byId.get(e.b)
      if (!a || !b) continue
      if (a.pinned && b.pinned) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const d = Math.hypot(dx, dy) || 1
      let k: number
      if (e.kind === 'hierarchy') {
        // 兄弟越多，单个孩子被拉向父节点**方位**的力越弱：12 个兄弟不可能全挤在
        // 父节点那一条射线上，硬拉只会让它们在层带里互相顶、永远静不下来
        // （实测一次新增 12 节点要 6.5 秒）。按 √兄弟数 归一后，排斥力能正常
        // 把它们绕环铺开，而 2~4 个兄弟的常规情况几乎不变。
        const siblings = Math.max(1, a.children, b.children)
        k = cfg.hierarchyStiffness / Math.sqrt(siblings)
      } else if (e.kind === 'spoke') k = cfg.spokeStiffness
      else {
        // 跨领域的关系虚线**没有力学作用**（只作为视觉信息）：它连接的是两个
        // 独立领域的节点，任何引力都会把两个域往中间拽，破坏领域独立性。
        if (e.crossDomain) continue
        k = cfg.relationStiffness
        if (cfg.relationDegreeNorm) {
          k /= Math.sqrt(Math.max(1, Math.min(a.degree, b.degree)))
        }
      }

      // 父子 / 辐条的静止长度取「两端层带半径之差」：层带外扩后弹簧目标跟着走。
      let target = e.rest
      if (e.kind !== 'relation' && a.hubId && a.hubId === b.hubId) {
        const bandGap = Math.abs(b.bandR - a.bandR)
        if (bandGap > 1) target = bandGap
      }
      const pull = (d - target) * k
      let ux = (dx / d) * pull
      let uy = (dy / d) * pull

          if (e.kind === 'relation') {
        // 关系力单独累计并按节点上限裁剪（A3/D：防止高连接度节点吸干邻居）
        if (!a.pinned) {
          const acc = relForce.get(a.id) ?? { x: 0, y: 0 }
          acc.x += ux
          acc.y += uy
          relForce.set(a.id, acc)
        }
        if (!b.pinned) {
          const acc = relForce.get(b.id) ?? { x: 0, y: 0 }
          acc.x -= ux
          acc.y -= uy
          relForce.set(b.id, acc)
        }
      } else {
        if (!a.pinned) {
          const acc = hierForce.get(a.id) ?? { x: 0, y: 0 }
          acc.x += ux
          acc.y += uy
          hierForce.set(a.id, acc)
        }
        if (!b.pinned) {
          const acc = hierForce.get(b.id) ?? { x: 0, y: 0 }
          acc.x -= ux
          acc.y -= uy
          hierForce.set(b.id, acc)
        }
      }
    }
    // 层级 / 辐条弹簧按节点裁剪：一条链上的强拉力不许顶到 vMax（否则拥挤时
    // 排斥力永远赢不了，图谱卡在抖动里不收敛）。
    for (const [id, f] of hierForce) {
      const n = this.byId.get(id)
      if (!n) continue
      const mag = Math.hypot(f.x, f.y)
      // 绕回中的节点不受常规层级力上限约束（否则又会被压回 0.6，只能以
      // 0.15px/tick 爬行 —— 实测 17 个 tick 几乎没动）。
      const cap = this.crossing.has(id) ? cfg.vMax * 4 : cfg.hierarchyForceCap
      const s = mag > cap && mag > 0 ? cap / mag : 1
      n.fx += f.x * s
      n.fy += f.y * s
      n.parts.spring.x += f.x * s
      n.parts.spring.y += f.y * s
    }

    for (const [id, f] of relForce) {
      const n = this.byId.get(id)
      if (!n) continue
      const mag = Math.hypot(f.x, f.y)
      if (mag > cfg.relationForceCap && mag > 0) {
        const s = cfg.relationForceCap / mag
        n.fx += f.x * s
        n.fy += f.y * s
        n.parts.spring.x += f.x * s
        n.parts.spring.y += f.y * s
      } else {
        n.fx += f.x
        n.fy += f.y
        n.parts.spring.x += f.x
        n.parts.spring.y += f.y
      }
    }
  }

  /** A4 弱锚定 + 收束（防漂移 / 防无限扩散）。 */
  private applyAnchors(cfg: ForceConfig): void {
    for (const n of this.arr) {
      if (n.pinned || !n.active) continue
      n.fx += (n.homeX - n.x) * cfg.anchorGravity
      n.fy += (n.homeY - n.y) * cfg.anchorGravity
      n.parts.anchor.x += (n.homeX - n.x) * cfg.anchorGravity
      n.parts.anchor.y += (n.homeY - n.y) * cfg.anchorGravity
      if (!n.hubId || n.bandR <= 0) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      const dx = n.x - hub.x
      const dy = n.y - hub.y
      const r = Math.hypot(dx, dy)
      const limit = n.bandR + cfg.containmentSlack
      if (r <= limit || r < 1e-3) continue
      const mag = Math.min(cfg.containmentMax, cfg.containmentStiffness * (r - limit))
      n.fx -= (dx / r) * mag
      n.fy -= (dy / r) * mag
    }
  }

  /**
   * Hub 回位：Hub 被拖走后按阻尼弹簧回到结构位置，域内节点**刚性跟随**。
   *
   * 这正是「延续现有力学规则」的做法：Hub 不是自由粒子（它不接受排斥/弹簧），
   * 只受一根回位弹簧 + 阻尼约束，所以永远只是「有限偏移 + 自动回位」。
   * 拖动中的 Hub 由指针控制（`draggingId`），弹簧不参与。
   */
  private stepHubReturns(cfg: ForceConfig): void {
    if (cfg.hubReturnStiffness <= 0) return
    for (const hub of this.arr) {
      if (!hub.pinned) continue
      if (hub.id === this.draggingId) continue
      const tx = hub.retX ?? hub.homeX
      const ty = hub.retY ?? hub.homeY
      const dx = tx - hub.x
      const dy = ty - hub.y
      const off = Math.hypot(dx, dy)
      const spd = Math.hypot(hub.vx, hub.vy)
      if (off < 1.5 && spd < 0.12) {
        // 贴近目标时直接吸附：残留亚像素偏移会让「是否还在动」永远为真
        const ddx = tx - hub.x
        const ddy = ty - hub.y
        hub.x = tx
        hub.y = ty
        for (const n of this.arr) {
          if (n.pinned || n.hubId !== hub.id) continue
          n.x += ddx
          n.y += ddy
          n.homeX += ddx
          n.homeY += ddy
        }
        hub.vx = 0
        hub.vy = 0
        continue
      }
      hub.vx = (hub.vx + dx * cfg.hubReturnStiffness) * cfg.hubReturnDamping
      hub.vy = (hub.vy + dy * cfg.hubReturnStiffness) * cfg.hubReturnDamping
      const mx = clamp(hub.vx, -cfg.vMax, cfg.vMax)
      const my = clamp(hub.vy, -cfg.vMax, cfg.vMax)
      if (Math.abs(hub.vx) < 0.002) hub.vx = 0
      if (Math.abs(hub.vy) < 0.002) hub.vy = 0
      hub.x += mx
      hub.y += my
      // 注意：域内节点**不再**跟着 Hub 平移 —— Hub 只是自己回去，
      // 其余节点由层带（圆心 = Hub）与辐条弹簧在 settle 里自然跟过去。
    }
  }

  /**
   * 定速绕回：被拖到 Hub 另一侧的节点沿环转回父节点方位。
   *
   * 为什么不用力：在正对面，切向力的方向在 ±π 两侧每帧翻号，力平衡永远走不出去
   * （实测 8 秒原地抖）。这里改成结构驱动的运动 —— 保持半径、按固定角速度旋转，
   * 方向在进入绕回时锁定。它仍然是「回到该去的位置」，只是不再和物理打架。
   */
  private applyCrossingReturn(cfg: ForceConfig): void {
    if (!this.crossing.size || cfg.crossReturnRad <= 0) return
    for (const id of this.crossing) {
      const n = this.byId.get(id)
      if (!n || n.pinned || !n.active || !n.hubId) continue
      if (id === this.draggingId) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      let parentAngle: number | null = null
      for (const e of this.adj.get(id) ?? []) {
        if (e.kind !== 'hierarchy') continue
        const other = this.byId.get(e.a === id ? e.b : e.a)
        if (!other || other.hubId !== n.hubId) continue
        parentAngle = Math.atan2(other.y - hub.y, other.x - hub.x)
        break
      }
      if (parentAngle === null) continue
      const px = n.x - hub.x
      const py = n.y - hub.y
      const r = Math.hypot(px, py)
      if (r < 1e-3) continue
      const th = Math.atan2(py, px)
      let dth = parentAngle - th
      while (dth > Math.PI) dth -= Math.PI * 2
      while (dth < -Math.PI) dth += Math.PI * 2
      let sgn = Math.sign(dth)
      if (!sgn) sgn = this.crossDir.get(id) ?? 1
      const step = Math.min(Math.abs(dth), cfg.crossReturnRad)
      const nth = th + step * sgn
      n.x = hub.x + Math.cos(nth) * r
      n.y = hub.y + Math.sin(nth) * r
      // 切向速度清零，避免物理把刚转过去的角度又拽回来
      n.vx *= 0.2
      n.vy *= 0.2
    }
  }

  /**
   * 结构扇区：把每个节点限制在「布局引擎原本分给它的那一块扇形」里。
   *
   * 这是「所有实线都不交叉」的充分条件：父子连线只会落在父节点自己的扇区内，
   * 兄弟子树的扇区互不相交，因此任意两条层级边不可能相交；根部辐条也各自落在
   * 自己的扇区里。扇区由结构角度（引擎坐标）推导，纯确定性、不引入随机。
   */
  private computeWedges(): void {
    const children = new Map<string, ForceNode[]>()
    const roots: ForceNode[] = []
    for (const n of this.byId.values()) {
      if (n.pinned) continue
      n.wedge0 = undefined
      n.wedge1 = undefined
      if (!n.hubId) continue
      // 找父节点：同 Hub 内、层级更浅、且存在 hierarchy 边
      let parent: ForceNode | null = null
      for (const e of this.adj.get(n.id) ?? []) {
        if (e.kind !== 'hierarchy') continue
        const o = this.byId.get(e.a === n.id ? e.b : e.a)
        if (!o || o.hubId !== n.hubId || o.pinned) continue
        if (o.level < n.level) parent = o
      }
      if (parent) {
        const arr = children.get(parent.id)
        if (arr) arr.push(n)
        else children.set(parent.id, [n])
      } else {
        roots.push(n)
      }
    }
    // 根：按结构角排序后平分一圈（用相邻中点作边界）
    const byHub = new Map<string, ForceNode[]>()
    for (const r of roots) {
      const arr = byHub.get(r.hubId as string)
      if (arr) arr.push(r)
      else byHub.set(r.hubId as string, [r])
    }
    const angOf = (n: ForceNode) =>
      n.homeAngle ?? Math.atan2(n.y - (this.byId.get(n.hubId as string)?.y ?? 0), n.x - (this.byId.get(n.hubId as string)?.x ?? 0))
    for (const list of byHub.values()) {
      const sorted = [...list].sort((a, b) => angOf(a) - angOf(b))
      const n = sorted.length
      for (let i = 0; i < n; i++) {
        const cur = angOf(sorted[i])
        const next = angOf(sorted[(i + 1) % n]) + (i + 1 >= n ? Math.PI * 2 : 0)
        const prev = angOf(sorted[(i - 1 + n) % n]) - (i - 1 < 0 ? Math.PI * 2 : 0)
        sorted[i].wedge0 = normRel((prev + cur) / 2 - cur, -1)
        sorted[i].wedge1 = normRel((cur + next) / 2 - cur, 1)
      }
    }
    // 子节点：在父扇区内按结构角顺序切分
    const stack = [...byHub.values()].flat()
    while (stack.length) {
      const p = stack.pop() as ForceNode
      const kids = children.get(p.id)
      if (!kids || !kids.length || p.wedge0 === undefined || p.wedge1 === undefined) continue
      const sorted = [...kids].sort((a, b) => angOf(a) - angOf(b))
      const lo = p.wedge0
      const hi = p.wedge1
      for (let i = 0; i < sorted.length; i++) {
        const cur = angOf(sorted[i])
        const nextA = i + 1 < sorted.length ? angOf(sorted[i + 1]) : hi
        const prevA = i > 0 ? angOf(sorted[i - 1]) : lo
        const relLo = normRel((prevA + cur) / 2 - cur, -1)
        const relHi = normRel((cur + nextA) / 2 - cur, 1)
        sorted[i].wedge0 = Math.max(normRel(lo - cur, -1), relLo)
        sorted[i].wedge1 = Math.min(normRel(hi - cur, 1), relHi)
        stack.push(sorted[i])
      }
    }
  }

  /**
   * 同层「角度顺序锁」—— 保证层级连线不交叉的唯一可靠手段。
   *
   * 布局引擎已经按扇区排好角度，物理只要**不改变同层的先后顺序**，父子连线就
   * 不可能交叉（子节点永远在自己的扇区内）。这里按结构角度给同层节点排序，
   * 再把实际角度夹进「相邻邻居的中点」之间：节点可以自由滑动、可以在自己的
   * 区间里松散排列，但不能越过邻居。
   *
   * 它对「拖到别处」的限制是：松手后节点会滑回自己的扇区（配合跨心绕回），
   * 换来的是任何时刻都不交叉。
   */
  private enforceAngularOrder(): void {
    const groups = new Map<string, ForceNode[]>()
    for (const n of this.arr) {
      if (n.pinned || !n.hubId || n.bandR <= 0) continue
      const key = `${n.hubId}|${n.level}`
      const g = groups.get(key)
      if (g) g.push(n)
      else groups.set(key, [n])
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue
      const hub = this.byId.get(list[0].hubId as string)
      if (!hub) continue
      // 按结构角度排序（结构角度缺失时退回当前角度，保持稳定）
      const order = [...list].sort(
        (a, b) =>
          (a.homeAngle ?? Math.atan2(a.y - hub.y, a.x - hub.x)) -
          (b.homeAngle ?? Math.atan2(b.y - hub.y, b.x - hub.x)),
      )
      // 先把实际角度解出来，按结构顺序做一次单调修正
      let prev = -Infinity
      const fixed: { n: ForceNode; ang: number; r: number }[] = []
      for (const n of order) {
        const dx = n.x - hub.x
        const dy = n.y - hub.y
        const r = Math.hypot(dx, dy)
        if (r < 1e-3) continue
        let ang = Math.atan2(dy, dx)
        // 把角度展开到与结构角度同一圈，避免 ±π 断裂
        const ref = n.homeAngle ?? ang
        while (ang - ref > Math.PI) ang -= Math.PI * 2
        while (ang - ref < -Math.PI) ang += Math.PI * 2
        if (ang <= prev) ang = prev + 1e-4
        prev = ang
        fixed.push({ n, ang, r })
      }
      // 再整体夹回 [-π, π)：极端情况下（整组被拖过一圈）保持相对顺序即可
      for (const f of fixed) {
        f.n.x = hub.x + Math.cos(f.ang) * f.r
        f.n.y = hub.y + Math.sin(f.ang) * f.r
      }
    }
  }

  /** 把节点夹回自己的结构扇区（保证实线不交叉）。 */
  private enforceWedges(): void {
    for (const n of this.arr) {
      if (n.pinned || !n.active || !n.hubId) continue
      if (n.wedge0 === undefined || n.wedge1 === undefined) continue
      if (n.id === this.draggingId || this.crossing.has(n.id)) continue
      const hub = this.byId.get(n.hubId)
      if (!hub) continue
      const dx = n.x - hub.x
      const dy = n.y - hub.y
      const r = Math.hypot(dx, dy)
      if (r < 1e-3) continue
      const ang = Math.atan2(dy, dx)
      const rel = normRel(ang - (n.homeAngle ?? ang), 0)
      const lo = n.wedge0
      const hi = n.wedge1
      if (!(hi > lo)) continue // 扇区非法（数据异常）就跳过，绝不卡死
      const diff = 0 // 占位，保持结构清晰
      void diff
      // 越界量（正 = 超出 hi，负 = 越过 lo）
      const over = rel > hi ? rel - hi : rel < lo ? rel - lo : 0
      if (over === 0) continue
      const mag = Math.min(this.cfg.wedgeMax, this.cfg.wedgeStiffness * Math.abs(over) * r * 10)
      // 软墙：沿切向把节点推回扇区（不瞬移，避免与其它力互相「对打」而抖动）
      const dirToCenter = over > 0 ? -1 : 1
      n.vx += -Math.sin(ang) * mag * dirToCenter
      n.vy += Math.cos(ang) * mag * dirToCenter
      // 兜底：越界太多才硬夹（例如被别的力硬顶出去）
      if (Math.abs(over) > this.cfg.wedgeHardMargin) {
        const fixed = over > 0 ? hi - 0.002 : lo + 0.002
        const target = (n.homeAngle ?? ang) + fixed
        n.x = hub.x + Math.cos(target) * r
        n.y = hub.y + Math.sin(target) * r
        n.vx *= 0.5
        n.vy *= 0.5
      }
    }
  }

  /** 是否有 Hub 正在回位（用于判定「还在动」）。 */
  hubsNeedReturn(): boolean {
    for (const hub of this.arr) {
      if (!hub.pinned || hub.id === this.draggingId) continue
      if (Math.hypot(hub.homeX - hub.x, hub.homeY - hub.y) > 1.5) return true
      if (Math.hypot(hub.vx, hub.vy) > 0.12) return true
    }
    return false
  }

  /** C 积分：半隐式欧拉 + 双档阻尼 + 力死区 + 速度上限。 */
  private integrate(cfg: ForceConfig): { moved: number; active: number } {
    let maxSpeed = 0
    let maxStep = 0
    let kinetic = 0
    let moved = 0
    let active = 0
    for (const n of this.arr) {
      if (n.pinned || !n.active) {
        n.vx = 0
        n.vy = 0
        continue
      }
      active++
      // 力死区（静摩擦）：合力极小时不再推动节点。阻尼的稳态速度是 1.5×残余力，
      // 没有这道闸门，一张已经排好的图会永远以 0.1px/tick 漂移、永不判稳。
      if (Math.hypot(n.fx, n.fy) < cfg.forceDeadband) {
        n.fx = 0
        n.fy = 0
      }
      n.vx += n.fx
      n.vy += n.fy
      // 双档阻尼：高速保留惯性（有弹性、跟手），低速迅速吃掉残余（不抖、不停在半路）
      const speed = Math.hypot(n.vx, n.vy)
      const damp = speed > cfg.dampingSwitchSpeed ? cfg.dampingFast : cfg.dampingSlow
      n.vx *= damp
      n.vy *= damp
      const s2 = Math.hypot(n.vx, n.vy)
      if (s2 > cfg.vMax) {
        const s = cfg.vMax / s2
        n.vx *= s
        n.vy *= s
      }
      if (Math.abs(n.vx) < 0.002) n.vx = 0
      if (Math.abs(n.vy) < 0.002) n.vy = 0
      n.x += n.vx
      n.y += n.vy
      const step = Math.abs(n.vx) + Math.abs(n.vy)
      if (step > 0.05) moved++
      maxStep = Math.max(maxStep, step)
      maxSpeed = Math.max(maxSpeed, Math.hypot(n.vx, n.vy))
      kinetic += n.vx * n.vx + n.vy * n.vy
    }
    this.maxSpeed = maxSpeed
    this.maxStep = maxStep
    this.kinetic = kinetic
    return { moved, active }
  }

  /**
   * A5 硬性不重叠（位置修正）。力平衡无法保证不重叠：短距时弹簧拉力与排斥力
   * 会精确抵消，节点停在互相压住的位置。这里按半径做最后一道几何修正。
   * pinned（Hub）永不移动 —— 它只会把别人推开。
   */
  private resolveCollisions(cfg: ForceConfig): { pairs: number; changed: boolean } {
    let changed = false
    let maxShift = 0
    let pairs = 0
    for (let pass = 0; pass < cfg.collisionPasses; pass++) {
      let corrected = false
      for (let i = 0; i < this.arr.length; i++) {
        const a = this.arr[i]
        for (let j = i + 1; j < this.arr.length; j++) {
          const b = this.arr[j]
          if (a.pinned && b.pinned) continue
          // 绕回中的节点「绝对光滑」：不参与硬性不重叠，直接从别的节点上滑过去。
          // 极端情况下它会挤进 1px 的缝里 —— 这是可以接受的代价，换的是永不卡死。
          if (this.crossing.has(a.id) || this.crossing.has(b.id)) continue
          // 硬性不重叠只看绘制半径（Hub 的额外安全间距由排斥力承担）
          const hardMin = a.radius + b.radius + cfg.collisionAir
          const dx = a.x - b.x
          const dy = a.y - b.y
          const dist = Math.hypot(dx, dy)
          if (dist >= hardMin) continue
          if (pass === 0) pairs++
          let ux: number
          let uy: number
          if (dist < 0.01) {
            const ang = ((hashStr(a.id + b.id) % 360) * Math.PI) / 180
            ux = Math.cos(ang)
            uy = Math.sin(ang)
          } else {
            ux = dx / dist
            uy = dy / dist
          }
          const need = hardMin - dist + 0.05
          // 「碰撞即唤醒」：被拖动的节点压到静止节点时，让静止节点也参与力学
          // （局部重新布局）。否则只有一方能退让，会与层带回拉形成死循环 ——
          // 实测就是「节点被拖进邻域后以 vMax 永远抖动」。
          const wakeFree = (x: ForceNode, y: ForceNode): void => {
            if (x.pinned || x.active || x.id === this.draggingId) return
            if (y.active || y.id === this.draggingId) x.active = true
          }
          wakeFree(a, b)
          wakeFree(b, a)
          const freeA = !a.pinned && a.active && a.id !== this.draggingId
          const freeB = !b.pinned && b.active && b.id !== this.draggingId
          if (!freeA && !freeB) continue
          const shareA = freeA ? (freeB ? need / 2 : need) : 0
          const shareB = freeB ? (freeA ? need / 2 : need) : 0
          // 分离量先投影回层带：走廊不够时沿切向分开，不靠「爬层」解决拥挤。
          if (shareA) {
            const d = this.clampSeparationToBand(a, ux * shareA, uy * shareA)
            a.x += d.x
            a.y += d.y
            a.vx *= cfg.collisionVelRetain
            a.vy *= cfg.collisionVelRetain
            maxShift = Math.max(maxShift, Math.abs(d.x) + Math.abs(d.y))
          }
          if (shareB) {
            const d = this.clampSeparationToBand(b, -ux * shareB, -uy * shareB)
            b.x += d.x
            b.y += d.y
            b.vx *= cfg.collisionVelRetain
            b.vy *= cfg.collisionVelRetain
            maxShift = Math.max(maxShift, Math.abs(d.x) + Math.abs(d.y))
          }
          corrected = true
        }
      }
      if (!corrected) break
      // 只有「真的动了」才算在动：0.02px 量级的碾压抖动不算运动，
      // 否则一对刚好贴住的节点会永远报「还在修正」，判稳永远不成立。
      if (maxShift > 0.15) changed = true
    }
    return { pairs, changed }
  }

  /**
   * 把一次位移拆成「径向 + 切向」，径向部分夹在层带内、切向部分原样保留。
   * 场景：同层两个节点挤在一起，径向推开会把其中一个顶进下一层（层级交错）。
   * 投影之后它们优先沿环向让开 —— 层级与不重叠同时成立。
   */
  private clampSeparationToBand(n: ForceNode, dx: number, dy: number): Vec {
    if (!n.hubId || n.bandR <= 0) return { x: dx, y: dy }
    if (this.crossing.has(n.id)) return { x: dx, y: dy } // 绕回期间允许被推离环
    const hub = this.byId.get(n.hubId)
    if (!hub) return { x: dx, y: dy }
    const px = n.x - hub.x
    const py = n.y - hub.y
    const r = Math.hypot(px, py)
    if (r < 1e-3) return { x: dx, y: dy }
    const ex = px / r
    const ey = py / r
    const radial = dx * ex + dy * ey
    let tang = dx * -ey + dy * ex
    const hi = n.bandR + this.cfg.levelBandTol
    const lo = Math.max(0, n.bandR - this.cfg.levelBandTol)
    const rClamped = Math.min(hi, Math.max(lo, r + radial))
    const dr = rClamped - r
    // 径向被层级吃掉的部分转成切向：否则「同角度、两层带边缘」的一对节点每次
    // 修正都被夹回原位 —— 修正永远做不完、也永远分不开（实测每 tick 修正、
    // 收敛判据永不满足）。切向方向由 id 哈希决定：确定性，且两端天然相反。
    const lost = radial - dr
    if (Math.abs(lost) > 0.2 && Math.abs(tang) < Math.abs(lost) * 0.5) {
      tang += (hashStr(n.id) % 2 === 0 ? 1 : -1) * Math.abs(lost)
    }
    return { x: ex * dr + -ey * tang, y: ey * dr + ex * tang }
  }

  /** 诊断：当前距离小于硬性间距的节点对（含是否可动）。 */
  debugCollisions(limit = 8): { a: string; b: string; dist: number; need: number; aFree: boolean; bFree: boolean }[] {
    const out: { a: string; b: string; dist: number; need: number; aFree: boolean; bFree: boolean }[] = []
    for (let i = 0; i < this.arr.length; i++) {
      const a = this.arr[i]
      for (let j = i + 1; j < this.arr.length; j++) {
        const b = this.arr[j]
        if (a.pinned && b.pinned) continue
        const need = a.radius + b.radius + this.cfg.collisionAir
        const dist = Math.hypot(a.x - b.x, a.y - b.y)
        if (dist >= need) continue
        out.push({
          a: a.id,
          b: b.id,
          dist: +dist.toFixed(2),
          need,
          aFree: !a.pinned && a.active,
          bFree: !b.pinned && b.active,
        })
        if (out.length >= limit) return out
      }
    }
    return out
  }

  /** 只读：重叠对数与最小边缘间隙（供指标 / 验收）。 */
  overlapStats(): { pairs: number; minGap: number } {
    let pairs = 0
    let minGap = Number.POSITIVE_INFINITY
    for (let i = 0; i < this.arr.length; i++) {
      const a = this.arr[i]
      for (let j = i + 1; j < this.arr.length; j++) {
        const b = this.arr[j]
        const dist = Math.hypot(a.x - b.x, a.y - b.y)
        const gap = dist - (a.radius + b.radius)
        if (gap < minGap) minGap = gap
        if (gap < 0) pairs++
      }
    }
    if (!Number.isFinite(minGap)) minGap = 0
    return { pairs, minGap }
  }

  /** 供基准脚本：跑到收敛或超时，返回统计。 */
  settleToRest(maxTicks = 600): { ticks: number; stats: StepStats } {
    this.startSettle()
    let stats = this.step()
    let ticks = 1
    while (!stats.asleep && ticks < maxTicks) {
      stats = this.step()
      ticks++
    }
    return { ticks, stats }
  }
}
