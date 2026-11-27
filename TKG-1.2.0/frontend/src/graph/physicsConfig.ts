// =============================================================================
// 图谱力学习题参数 —— 唯一真源（1.2.0）
// =============================================================================
//
// 规则：**任何力学常量都只在这里出现**。适配器（GraphAdapter）只负责把
// DTO 翻译成力学输入、把力学输出画出来，不再持有任何魔数。
//
// 分层说明（与需求文档的任务编号对应）：
//   A 持续排斥 / 层级距离（软约束） / 关系引力 / 全局中心 / 碰撞
//   B 中心节点（Hub）特殊规则
//   C 拖动与弹性恢复（积分器、阻尼、速度上限、收敛判据）
//   D 自然聚类（关系引力按度数归一，避免「高连接度节点吸干邻居」）
//   E 稳定性与性能（局部激活、收敛判据、静止即停）
//
// 单位约定：坐标 = 模型 px；时间 = 一个 physics tick（20ms，见 tickMs）。
// 力的量纲 = px / tick²；速度 = px / tick。vMax 2.6 ≈ 130 px/s。
//
// 调参纪律：改这里的值 → 跑 `node scripts/physics-bench.mjs`（先 esbuild 打包）
// 得到 7 个场景的量化结果，再进浏览器验证交互。

export type ForceView = 'universe' | 'tree' | 'local'

export interface ForceConfig {
  // --- A1. 持续排斥 ---------------------------------------------------------
  /** 排斥力作用半径（px）。超出即 0，靠空间网格裁剪，保证 O(n·k)。 */
  repulsionRange: number
  /** 「两圆刚好接触」时的斥力强度（无量纲）。距离越近按 (pairMin/d)² 放大。 */
  repulsionAtContact: number
  /** 单对斥力上限，防止完全重合时的数值爆炸。 */
  repulsionMax: number
  /** 两圆边缘之间希望保留的空气（px）。这部分就是标签要占的地方。 */
  contactGap: number
  /**
   * Hub 与任何节点之间的最小边缘间距（px）。与 contactGap 取较大值，**不叠加**：
   * 叠加会让 L1 节点被无谓地推离（引擎 RING0_CLEARANCE 恰好是 29+13+26）。
   */
  hubClearance: number

  // --- A2. 层级距离（柔性约束，取代旧的硬性径向投影） -----------------------
  /** 死区半宽（px）：节点半径落在 homeR ± tol 之内时**完全不受**径向力。 */
  levelBandTol: number
  /** 越出死区后的弹簧系数（px/tick² per px）。 */
  levelBandStiffness: number
  /** 单帧径向力上限。 */
  levelBandMax: number
  /**
   * 力的「静摩擦」死区（px/tick²）。合力小于该值的节点直接视作静止 —— 否则
   * 阻尼的稳态速度是 1.5×残余力，永远到不了判稳阈值（实测 166 节点静置 8s 不停）。
   */
  forceDeadband: number

  /**
   * 层容量预算：一个节点在环上占的弧长 = 2r + contactGap + levelLabelRoom。
   * 用来判断「这一层现在装不装得下」——装了新节点就让整层外扩，而不是让它们
   * 互相压在一起或挤进下一层。
   */
  levelLabelRoom: number
  /** 弧长需求的折算系数（引擎是紧凑排布，不是均匀铺满，0.75 实测最接近）。 */
  levelPackFactor: number
  /** 相邻两层的最小间隔（px）。层容量外扩后仍然遵守。 */
  levelStepMin: number

  /**
   * 绕回速度（rad / tick）。被拖到 Hub 另一侧的节点不是靠力平衡慢慢蹭，
   * 而是沿环**定速**转回父节点方位：0.055 rad/tick ≈ 2.8°/帧、150°/秒，
   * 180° 大约 1.2~1.5 秒走完，不会在正对面来回抖。
   */
  crossReturnRad: number

  // --- B2. 中心节点弹性 -----------------------------------------------------
  /**
   * Hub 回到结构位置的弹簧系数。Hub 可以被拖动，但只允许在一定范围内偏移，
   * 松手后按阻尼弹簧回到原位（整域随之刚性平移）。
   */
  hubReturnStiffness: number
  /** Hub 回位弹簧的阻尼（速度保留率）。 */
  hubReturnDamping: number
  /**
   * Hub 松手后允许保留的偏移上限（模型 px）。0 = 完全回到原位；
   * 取正值时「落在哪里」与用户拖到哪里有关，但只在原位附近。
   */
  hubRestMax: number

  /**
   * 同层「角度顺序锁」：同一 (Hub, 层级) 的节点，方位角必须保持与结构一致的先后
   * 顺序。开启后同层节点不可能互相换位，因此层级连线不会交叉。
   */
  angularOrderLock: boolean
  /** 扇区边界力（软墙）：越界后按此系数回推；超过 hardMargin 才硬夹。 */
  wedgeStiffness: number
  wedgeMax: number
  wedgeHardMargin: number

  // --- A3. 关系引力 ---------------------------------------------------------
  /** 层级边（父子）弹簧系数。 */
  hierarchyStiffness: number
  /** Hub → 一级 辐条弹簧系数。 */
  spokeStiffness: number
  /** 关系（虚线）弹簧系数，比层级弹簧小一个量级：关联只提示，不塑形。 */
  relationStiffness: number
  /** 关系弹簧按 √度 归一：高度数节点不会把一圈邻居全部吸到自己身上。 */
  relationDegreeNorm: boolean
  /** 单节点「关系弹簧合力」上限，防止密集关联区被拉成一个结。 */
  relationForceCap: number
  /**
   * 单节点「层级 / 辐条弹簧合力」上限。没有它，一条链上的强拉力（例如 40 个
   * 兄弟节点争一个父节点的角度）会一直顶到 vMax、永不收敛；有它在，排斥力
   * 总能在拥挤时赢下来，节点沿环向散开。
   */
  hierarchyForceCap: number

  // --- A4. 全局中心约束 -----------------------------------------------------
  /** 指向结构锚点的极弱重力：只用来消除长期随机游走，不锁定位置。 */
  anchorGravity: number
  /** 超出 homeR 这么多 px 后，收束力开始发力（防无限扩散）。 */
  containmentSlack: number
  containmentStiffness: number
  containmentMax: number

  // --- A5. 碰撞 -------------------------------------------------------------
  /** 硬性不重叠的额外空气（px）：边缘至少隔开这么多。 */
  collisionAir: number
  /** 位置修正迭代轮数。 */
  collisionPasses: number
  /**
   * 碰撞是**非弹性**的：位置修正的同时削掉速度（保留率）。
   * 纯位置修正会把节点「瞬移」出去，弹簧势能随之升高并转成动能 —— 实测就是
   * 「节点绕着 Hub 匀速转圈、永不收敛」。削速度即切断了这个能量泵。
   */
  collisionVelRetain: number

  // --- C. 积分与收敛 --------------------------------------------------------
  /** 高速阶段的阻尼（速度保留率）。越大越有惯性。 */
  dampingFast: number
  /** 低速阶段的阻尼：迅速吃掉残余动能，避免长时间微振。 */
  dampingSlow: number
  /** 低于该速度切换到 dampingSlow（px/tick）。 */
  dampingSwitchSpeed: number
  /** 单 tick 速度上限（px/tick）。防节点飞走。 */
  vMax: number
  /** 判稳：最大速度阈值。 */
  sleepSpeed: number
  /** 判稳：单 tick 最大位移阈值。 */
  sleepStep: number
  /** 连续多少 tick 满足判稳条件才算收敛。 */
  sleepFrames: number
  /** 收敛时间上限（tick 数），仅作保险丝。 */
  maxSettleTicks: number
  /** 一个 tick 对应的真实时间（ms），用于换算收敛时长。 */
  tickMs: number
}

// 基础档：所有视图从这里派生。数值经过 7 场景基准脚本（scripts/physics-bench.mjs）
// 实测标定，改动请在基准里重新验证收敛时间与重叠对数。
const BASE: ForceConfig = {
  repulsionRange: 300,
  repulsionAtContact: 0.1,
  repulsionMax: 0.9,
  contactGap: 18,
  hubClearance: 26,

  levelBandTol: 8,
  levelLabelRoom: 20,
  levelPackFactor: 0.85,
  levelStepMin: 34,
  crossReturnRad: 0.055,
  hubReturnStiffness: 0.06,
  hubReturnDamping: 0.72,
  hubRestMax: 70,
  angularOrderLock: true,
  wedgeStiffness: 0.16,
  wedgeMax: 1.4,
  wedgeHardMargin: 0.02,
  levelBandStiffness: 0.045,
  levelBandMax: 1.5,
  forceDeadband: 0.075,

  hierarchyStiffness: 0.02,
  spokeStiffness: 0.02,
  relationStiffness: 0.003,
  relationDegreeNorm: true,
  relationForceCap: 0.3,
  hierarchyForceCap: 0.6,

  anchorGravity: 0.00045,
  containmentSlack: 90,
  containmentStiffness: 0.03,
  containmentMax: 1.2,

  collisionAir: 8,
  collisionPasses: 4,
  collisionVelRetain: 0.35,

  dampingFast: 0.88,
  dampingSlow: 0.2,
  dampingSwitchSpeed: 0.6,
  vMax: 2.4,
  sleepSpeed: 0.06,
  sleepStep: 0.08,
  sleepFrames: 6,
  maxSettleTicks: 400,
  tickMs: 20,
}

export const FORCE_PROFILES: Record<ForceView, ForceConfig> = {
  // 总览：九个领域同屏，节点密度最高 → 空气略大、关系更弱，簇内先自己排开。
  universe: {
    ...BASE,
    contactGap: 20,
    repulsionAtContact: 0.09,
    relationStiffness: 0.0028,
  },
  // 分类树：层级结构必须读得出来 → 父子弹簧更硬，层级带稍紧。
  tree: {
    ...BASE,
    hierarchyStiffness: 0.024,
    levelBandTol: 7,
    levelBandStiffness: 0.05,
  },
  // 局部网络：一次只看几个节点，允许更松、更弹的展开。
  local: {
    ...BASE,
    contactGap: 24,
    repulsionAtContact: 0.085,
    hierarchyStiffness: 0.016,
    relationStiffness: 0.006,
    anchorGravity: 0.0003,
  },
}

// --- B. 中心节点（Hub）规则 --------------------------------------------------
// Hub 是结构锚点，不是普通节点：
//   · 力学中永远 pinned —— 排斥、弹簧、锚定重力都不作用在它身上；
//   · 只有用户显式拖动才移动，且拖动 = 整个领域刚性平移；
//   · 碰撞半径 = 绘制半径（29px）+ hubClearance，任何节点不得压上去。
export const HUB_PHYSICS = {
  /** 与 `node[kind="hub"]` 的 58px 圆同源。 */
  radius: 29,
  /**
   * 拖动 Hub 时允许偏离原位的最远距离（模型 px）。超过即夹住 ——
   * 「移动幅度不宜过大」，松手后弹簧把它带回原位附近。
   */
  maxOffset: 150,
  /** 力学上视为 pinned（不可被力推动）。 */
  pinned: true,
  /** Hub 与一级节点的结构连接长度（再加两端半径）。 */
  spokeRest: 62,
} as const

// --- 弹簧静止长度 -------------------------------------------------------------
// **静止长度取「引擎排布时的真实圆心距」**，不是常数。
//
// 两条硬性理由：
//   1. 引擎的父子圆心距实测 40~118px（中位 62，随分支规模外扩），Hub 辐条 68~103px。
//      用常数 42 会让每一个链接都比真实距离短 20~30px，静置状态下图谱就会自己收缩
//      几十像素（实测平均漂移 27px、最大 180px）——「一打开就被揉一遍」。
//   2. 静止长度 = 结构距离时，引擎布局是力学的**不动点**：静置零漂移、收敛快；
//      一旦被拖动，弹簧才生效，把子节点带回结构距离，而角度仍然自由 ——
//      这正是「层级由结构决定、位置由物理优化」的分工。
//
// 下表只是下限（防止引擎里几乎重合的一对生成一条超硬短链）。
export const REST_LENGTHS = {
  hierarchy: 36,
  spoke: 62,
  relation: 96,
} as const

/** 按引擎圆心距算出某条边的静止长度（下限见 REST_LENGTHS）。 */
export function structuralRest(kind: 'hierarchy' | 'spoke' | 'relation', engineDist: number): number {
  const floor = REST_LENGTHS[kind]
  return Math.max(floor, Number.isFinite(engineDist) ? engineDist : floor)
}

// --- C. 拖动交互 -------------------------------------------------------------
export const DRAG_PHYSICS = {
  /** 松手时给附近节点的速度脉冲强度。 */
  impulseK: 0.22,
  /** 脉冲影响半径（px）。 */
  impulseRadius: 190,
  /** 拖动时激活的邻域半径（px）。 */
  activeRadius: 280,
  /**
   * 局部 / 全局更新策略：领域节点数 ≤ 该值时整域参与力学（结构完整、
   * 计算量仍有界），超过则退化为「2 跳邻域 + 半径邻域」。
   */
  fullDomainLimit: 60,
} as const

/** 一次力学 settle 的调参合集（供基准脚本与适配器共用）。 */
export function forceConfigFor(view: ForceView): ForceConfig {
  return FORCE_PROFILES[view] ?? FORCE_PROFILES.tree
}
