// Cytoscape adapter — the ONLY place that touches Cytoscape internals.
// Business code feeds Graph DTOs in, receives high-level callbacks out.
//
// One graph, one coordinate map:
//   - node positions live in a SINGLE shared store (nodeId → model position),
//     used by every view (universe / category tree / local network). A view owns
//     its viewport and filters, never the coordinates.
//   - the engine layout is only a seed: nodes without a shared position (new
//     ones, or after 重置布局) start there.
//   - 1.2.0: physics lives in `graph/forceModel.ts` (pure, testable, no Cytoscape).
//     The adapter只负责三件事：把 DTO 翻译成力学输入、把力学输出画出来、把
//     用户拖动翻译成力学事件。所有常量在 `graph/physicsConfig.ts`。
//   - per-node breathing float, run independently via a low-frequency timer
//   - hover highlights the local neighbourhood (visual only, never physics)
//   - edge tap, keyboard navigation, zoom-gated labels
import cytoscape, { Core, ElementDefinition } from 'cytoscape'
import type { GraphEdgeDTO, GraphSpec } from '../types'
import { ForceModel, type SyncEdge, type SyncNode, type EdgeKind } from './forceModel'
import { DRAG_PHYSICS, HUB_PHYSICS, structuralRest } from './physicsConfig'

export interface GraphCallbacks {
  onNodeClick: (id: string, additive: boolean) => void
  onHubClick: (domainId: string) => void
  onControlClick: (nodeId: string) => void
  onBackgroundClick: () => void
  onEdgeClick: (sourceId: string, targetId: string, kind: 'relation' | 'hierarchy') => void
  onNodeContextMenu: (id: string, x: number, y: number) => void
  onEdgeContextMenu: (
    sourceId: string,
    targetId: string,
    kind: 'relation' | 'hierarchy',
    lineStyle: 'solid' | 'dashed',
    x: number,
    y: number,
  ) => void
  onZoom?: (zoom: number) => void
}

export interface GraphOptions {
  domain: string
  focusMode: boolean
  dark: boolean
  language: 'zh' | 'en'
}

// Layout persistence: ONE shared map of absolute node positions, keyed by node
// id. The universe and the category tree are views of this same map, so a drag
// in one view is visible in the other and survives a reload. Older per-view
// offset stores (kg_layout_offsets*, v1/v2/v3) are deliberately not migrated —
// they described different layouts that no longer exist.
const LS_SHARED_POSITIONS = 'kg_shared_layout_v2'
const SHARED_LAYOUT_VERSION = 2

const PHYS_STEP_MS = 20
// 停止后呼吸振幅用 0.7 秒淡入，避免"急停 → 突然开始抖"的跳变。
const BREATHE_RAMP_MS = 700
const BREATHE_INTERVAL_MS = 60
const BREATHE_SCREEN_AMP = 2.6
/**
 * 呼吸位移的模型空间上限。原先按 `屏幕振幅 / zoom` 换算，总览（zoom 0.4）时
 * 放大成 ±10 模型 px，而呼吸每 100ms 才刷新一次 —— 看上去就是「整张图抖一下」。
 * 现在既提高刷新率（60ms），又给模型位移封顶。
 */
const BREATHE_MAX_MODEL = 2.4

// Initial fit is capped: a sparse graph must not auto-zoom itself past the
// label threshold (that is what made labels look "always on"). Kept safely
// below every LABEL_ZOOM value so the opening view is still label-free.
// The local view is a deliberate close-up of a handful of nodes, so it gets a
// higher cap.
const MAX_FIT_ZOOM = 1.45
const MAX_FIT_ZOOM_LOCAL = 2.6

// Drawn radii — must stay in sync with the style block (`node[kind="hub"]` is a
// 58px circle) and with the engine's depth-based node sizing.
const HUB_RADIUS = HUB_PHYSICS.radius
const MIN_NODE_RADIUS = 6

// Labels appear only after the user zooms past these levels. Absolute zoom is
// used (not `min-zoomed-font-size`, whose power-of-two texture quantisation
// makes the effective threshold snap to 1×/2× and fire far too early).
const LABEL_ZOOM: Record<GraphSpec['view'], number> = {
  universe: 1.75,
  tree: 1.6,
  local: 1.4,
}

// 0.1 zoom range (absolute linear wheel step of ±0.12).
const MIN_ZOOM = 0.4
const MAX_ZOOM = 2.8

// 与中心节点（Hub）直接相连的辐条永远最细，其余线条按层级逐级递减：
//   一级 2.6 ┃ 二级 2.0 ┃ 三级 1.4 ┃ 四级 0.9（辐条固定 1.6）
// 关系虚线单独一档（≤ 1.0），并且只画按信息量筛过的那几条。
const EDGE_SPOKE_W = 1.6
const EDGE_TOP_W = 2.6
const EDGE_STEP = 0.6
const EDGE_MIN_W = 0.9
const EDGE_REL_MAX_W = 1
const EDGE_REL_STEP = 0.2
const EDGE_REL_MIN_W = 0.45

function edgeWidth(kind: GraphEdgeDTO['kind'], level: number): number {
  // 辐条（Hub → 一级）是整张图的主干，且不随层级衰减。
  if (kind === 'spoke') return EDGE_SPOKE_W
  if (kind === 'relation') {
    return Math.max(EDGE_REL_MIN_W, +(EDGE_REL_MAX_W - level * EDGE_REL_STEP).toFixed(2))
  }
  return Math.max(EDGE_MIN_W, +(EDGE_TOP_W - level * EDGE_STEP).toFixed(2))
}

function edgeOpacity(kind: GraphEdgeDTO['kind'], level: number): number {
  if (kind === 'spoke') return 0.24
  // Relations are context: faint hairlines, deepest ones nearly gone.
  if (kind === 'relation') return Math.max(0.22, 0.5 - level * 0.08)
  return Math.max(0.55, 1 - level * 0.14)
}

// Semantic zoom for context edges: 0.1 at overview zoom (readable structure
// only), 1.0 once the user has zoomed past ~1.35.
function contextFactor(zoom: number): number {
  return Math.min(1, Math.max(0.1, (zoom - 0.85) / 0.5))
}

// Label anchored on the outward side of the dot: four directions so that names
// on a radial ring do not all pile up in the same two strips.
function labelPlacement(side: 'top' | 'bottom' | 'left' | 'right') {
  const GAP = 5
  switch (side) {
    case 'top':
      return { labelHalign: 'center', labelValign: 'top', labelMarginX: 0, labelMarginY: -GAP }
    // cytoscape: text-halign 'left' puts the label on the LEFT of the dot, so the
    // outward side of a node sitting left of its hub is 'left', not 'right'.
    case 'left':
      return { labelHalign: 'left', labelValign: 'center', labelMarginX: -GAP, labelMarginY: 0 }
    case 'right':
      return { labelHalign: 'right', labelValign: 'center', labelMarginX: GAP, labelMarginY: 0 }
    default:
      return { labelHalign: 'center', labelValign: 'bottom', labelMarginX: 0, labelMarginY: GAP }
  }
}

type Phase = 'idle' | 'running' | 'suspended' | 'disposed'

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

// Fit the hub name inside its circle (≈48 model px of usable width) while
// keeping it the largest label in the graph.
function hubLabelSize(label: string): number {
  const w = labelEmWidth(label)
  return Math.max(7, Math.min(10.5, 48 / Math.max(1, w)))
}

function labelEmWidth(label: string): number {
  let w = 0
  for (const ch of label) w += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.56
  return w
}

// Return type intentionally loose (see skill).
function buildStyles(dark: boolean): any[] {
  return [
    {
      selector: 'node',
      style: {
        // Text is off by default; `node.kg-label` turns it back on (see
        // applyLabels — zoom gate + always-on for selected/focus nodes).
        label: '',
        'font-family': "'Noto Sans SC', system-ui, sans-serif",
        'text-halign': 'center',
        'overlay-opacity': 0,
      },
    },
    {
      // Domain hub / center node — the largest node in every graph.
      selector: 'node[kind="hub"]',
      style: {
        width: 58,
        height: 58,
        shape: 'ellipse',
        'background-color': 'data(color)',
        'border-width': 2,
        'border-color': dark ? '#f4f4f0' : '#202520',
        color: '#ffffff',
        'text-outline-width': 2,
        'text-outline-color': '#202520',
        // Largest label in the graph; the hub glyph sits inside the circle, so
        // its size is fitted per name (see hubLabelSize).
        'font-size': 'data(labelSize)',
        'font-weight': 700,
        // The domain name sits inside the hub circle: an outside label would be
        // the one piece of text the surrounding ring can never dodge.
        'text-valign': 'center',
        'text-margin-y': 0,
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': 48,
        'z-index': 5,
      },
    },
    {
      // Knowledge nodes: uniform circles, distinguished by colour (V2.6 language).
      selector: 'node[kind="node"]',
      style: {
        width: 'data(size)',
        height: 'data(size)',
        shape: 'ellipse',
        'background-color': 'data(color)',
        'border-width': 'data(borderWidth)',
        'border-color': 'data(borderColor)',
        'font-size': 'data(labelSize)',
        'font-weight': 'data(labelWeight)',
        color: 'data(labelColor)',
        'text-halign': 'data(labelHalign)',
        'text-valign': 'data(labelValign)',
        'text-margin-x': 'data(labelMarginX)',
        'text-margin-y': 'data(labelMarginY)',
        'text-wrap': 'wrap',
        'text-max-width': 46,
        opacity: 'data(opacity)',
        'z-index': 10,
      },
    },
    {
      selector: 'node.kg-keyfocus',
      style: {
        'border-width': 3,
        'border-color': '#e0a000',
        'border-style': 'dashed',
      },
    },
    {
      // Collapse control: amber disc + near-black glyph. The glyph is a text
      // label, so it must never be zoom-gated — an earlier `min-zoomed-font-size`
      // gate hid it permanently and the control read as a plain dark dot.
      selector: 'node[kind="control"]',
      style: {
        width: 15,
        height: 15,
        shape: 'ellipse',
        'background-color': '#e0a000',
        'background-opacity': 1,
        'border-width': 1,
        'border-color': dark ? '#171916' : '#ffffff',
        label: 'data(label)',
        color: '#171916',
        'font-size': 11,
        'font-weight': 900,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-margin-y': 0,
        'text-outline-width': 0,
        'z-index': 30,
      },
    },
    {
      // Label reveal (order matters: cytoscape applies rules in order).
      selector: 'node.kg-label',
      style: {
        label: 'data(label)',
      },
    },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        'line-color': 'data(color)',
        width: 'data(width)',
        'line-style': 'data(lineStyle)',
        opacity: 'data(opacity)',
        'target-arrow-shape': 'none',
      },
    },
    // --- 悬停关联高亮（纯视觉：只切 class，不碰任何力学参数） ---
    // 必须排在数据映射之后，才能覆盖 `data(opacity)` / `data(width)` 的结果。
    {
      selector: 'node.kg-dim',
      style: { opacity: 0.18 },
    },
    {
      selector: 'edge.kg-dim',
      style: { opacity: 0.06, width: 1 },
    },
    {
      selector: 'node.kg-hl',
      style: {
        'border-width': 3,
        'border-color': dark ? '#ffffff' : '#171916',
        'z-index': 20,
      },
    },
    {
      selector: 'edge.kg-hl',
      style: { opacity: 1, width: 2.4, 'z-index': 15 },
    },
  ]
}

interface Vec {
  x: number
  y: number
}

export class GraphAdapter {
  private cy: Core
  private cb: GraphCallbacks
  private ro: ResizeObserver | null = null
  private wheelHandler: ((e: WheelEvent) => void) | null = null
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null
  private contextHandler: ((e: MouseEvent) => void) | null = null
  private ctrlDownHandler: ((e: PointerEvent) => void) | null = null
  private ctrlUpHandler: ((e: PointerEvent) => void) | null = null
  private ctrlClickHandler: ((e: MouseEvent) => void) | null = null
  private ctrlPointerNode: string | null = null
  private ctrlSuppressTapUntil = 0
  private zoomTimer: number | null = null
  private zoomNotifyTimer: number | null = null
  private container: HTMLElement

  /** 力学引擎：no Cytoscape 依赖，纯数据。 */
  private sim = new ForceModel('universe')

  private basePos = new Map<string, Vec>() // 引擎坐标（结构真源，层带半径由它算）
  private simPos = new Map<string, Vec>() // 当前渲染坐标 = 力学的镜像
  private sharedPos = new Map<string, Vec>() // nodeId → absolute model position (shared by all views)
  private currentKey = ''
  private viewKey = '' // `${view}|${domain}` — viewport identity, never a layout identity
  private breathe = new Map<string, { amp: number; phase: number; freq: number }>()

  private simEnabled = false
  private motionActive = false
  /** 是否处于一次 settle 中（拖动过程不算：此时节点由指针控制，不该被判定为「已收敛」）。 */
  private settling = false
  private dragging: string | null = null
  private hubDragFrom: Vec | null = null
  private phase: Phase = 'idle'
  private raf = 0
  private breatheTimer: number | null = null
  private lastPhys = 0
  /** 固定步长累加器：掉帧时补步，让「模拟时间 ≈ 真实时间」（每一步力学仍是 20ms）。 */
  private accum = 0
  private settleEndAt = 0
  private breatheScale = 1
  private reducedMotion = false
  private sizedOnce = false
  private lastSize = { w: 0, h: 0 }

  // 指标（验收用）：最近一次 settle 的耗时与 tick 数。
  private lastSettleMs = 0
  private lastSettleTicks = 0
  private settleStartAt = 0

  // Keyboard focus state.
  private focusables: string[] = []
  private focusIndex = -1

  private lastStyleKey = ''

  // Label gate: reveal text only past the view's zoom threshold.
  private labelZoom = LABEL_ZOOM.tree
  private labelsOn = false

  // Hover highlight (visual only).
  private hoverId: string | null = null
  private hoverLocked = false
  private hoverTimer: number | null = null
  private pointerHandler: ((e: PointerEvent) => void) | null = null

  constructor(container: HTMLElement, cb: GraphCallbacks) {
    this.cb = cb
    this.container = container
    this.sharedPos = this.loadSharedPositions()
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.cy = cytoscape({
      container,
      elements: [],
      style: buildStyles(false),
      layout: { name: 'preset' },
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      boxSelectionEnabled: false,
      autoungrabify: false,
      userZoomingEnabled: false, // we implement 0.1's linear wheel zoom below
      userPanningEnabled: true,
    })
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.cy.resize()
        // 首次拿到真实尺寸时补一次 fit：布局计算发生在容器还是 0 高度的时候，
        // 视口会停在无效状态（表现为「开屏是一块空白画布」）。
        const w = this.container.clientWidth
        const h = this.container.clientHeight
        const grew = Math.abs(w - this.lastSize.w) > 24 || Math.abs(h - this.lastSize.h) > 24
        this.lastSize = { w, h }
        if (grew && h > 80 && this.cy.elements().length && !this.motionActive) {
          // 容器尺寸变了（首次拿到真实尺寸 / 窗口缩放）就重新适配一次，
          // 否则内容会按旧视口摆放，表现为「图谱被裁掉一截」。
          this.fitInitial()
        }
        this.wake()
      })
      this.ro.observe(container)
    }
    if (typeof window !== 'undefined') {
      ;(window as unknown as { __kgCy?: Core; __kgAdapter?: GraphAdapter }).__kgCy = this.cy
      ;(window as unknown as { __kgAdapter?: GraphAdapter }).__kgAdapter = this
    }
    this.bindEvents()
    this.attachWheel(container)
    this.attachKeyboard(container)
    document.addEventListener('visibilitychange', this.onVisibility)
    if (!this.reducedMotion) this.startBreathing()
  }

  // --- wheel (0.1 linear zoom) -----------------------------------------
  private attachWheel(container: HTMLElement) {
    this.wheelHandler = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY < 0 ? 0.12 : -0.12
      const cy = this.cy
      const rect = container.getBoundingClientRect()
      cy.zoom({
        level: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cy.zoom() + delta)),
        renderedPosition: { x: e.clientX - rect.left, y: e.clientY - rect.top },
      })
    }
    container.addEventListener('wheel', this.wheelHandler, { passive: false })
  }

  // --- keyboard ----------------------------------------------------------
  private attachKeyboard(container: HTMLElement) {
    container.tabIndex = 0
    container.setAttribute('role', 'application')
    container.setAttribute('aria-label', '知识图谱画布')
    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow')) {
        e.preventDefault()
        const backward = e.shiftKey || e.key === 'ArrowUp' || e.key === 'ArrowLeft'
        this.moveFocus(backward ? -1 : 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        this.activateFocus()
      } else if (e.key === 'Escape') {
        this.clearFocus()
      }
    }
    container.addEventListener('keydown', this.keydownHandler)
  }

  /** 画布内、指针下方的知识节点（忽略 hub / control 和标签外框）。 */
  private nodeAtClient(x: number, y: number): string | null {
    const rect = this.container.getBoundingClientRect()
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
    const top = document.elementFromPoint(x, y)
    if (!top || !this.container.contains(top)) return null
    const px = x - rect.left
    const py = y - rect.top
    let hit: string | null = null
    let bestArea = Number.POSITIVE_INFINITY
    this.cy.nodes('node[kind="node"], node[kind="hub"]').forEach((node) => {
      const box = node.renderedBoundingBox({ includeLabels: false, includeOverlays: false })
      if (px >= box.x1 && px <= box.x2 && py >= box.y1 && py <= box.y2) {
        // 知识节点优先于 Hub：Hub 覆盖面积大，压在它上面的节点要能选中
        const area = box.w * box.h + (node.data('kind') === 'hub' ? 1e6 : 0)
        if (area < bestArea) {
          bestArea = area
          hit = node.id()
        }
      }
    })
    return hit
  }

  private handleCtrlPointerDown(e: PointerEvent) {
    if (e.button !== 0 || !(e.ctrlKey || e.metaKey)) return
    const id = this.nodeAtClient(e.clientX, e.clientY)
    if (!id) return
    this.ctrlPointerNode = id
    e.preventDefault()
    e.stopPropagation()
  }

  private handleCtrlPointerUp(e: PointerEvent) {
    const id = this.ctrlPointerNode
    this.ctrlPointerNode = null
    if (!id || e.button !== 0) return
    const releasedOn = this.nodeAtClient(e.clientX, e.clientY)
    e.preventDefault()
    e.stopPropagation()
    if (releasedOn === id) {
      this.ctrlSuppressTapUntil = Date.now() + 120
      this.cb.onNodeClick(id, true)
    }
  }

  private handleCtrlClick(e: MouseEvent) {
    if (!(e.ctrlKey || e.metaKey)) return
    if (Date.now() > this.ctrlSuppressTapUntil) return
    // 指针阶段已经处理过；这里只负责吞掉同一次点击的 click 事件。
    e.preventDefault()
    e.stopPropagation()
  }

  private moveFocus(dir: number) {
    if (this.focusables.length === 0) return
    this.cy.nodes('.kg-keyfocus').removeClass('kg-keyfocus')
    if (this.focusIndex < 0) this.focusIndex = dir > 0 ? 0 : this.focusables.length - 1
    else this.focusIndex = (this.focusIndex + dir + this.focusables.length) % this.focusables.length
    const el = this.cy.getElementById(this.focusables[this.focusIndex])
    if (el && !el.empty()) el.addClass('kg-keyfocus')
  }

  private activateFocus() {
    if (this.focusIndex < 0 || this.focusIndex >= this.focusables.length) return
    const el = this.cy.getElementById(this.focusables[this.focusIndex])
    if (!el || el.empty()) return
    const kind = el.data('kind')
    if (kind === 'node') this.cb.onNodeClick(el.id(), false)
    else if (kind === 'hub') this.cb.onHubClick(el.data('domainId'))
    else if (kind === 'control') this.cb.onControlClick(el.data('nodeId'))
  }

  private clearFocus() {
    this.cy.nodes('.kg-keyfocus').removeClass('kg-keyfocus')
    this.focusIndex = -1
  }

  // --- layout persistence + V2.6 migration ------------------------------
  private loadSharedPositions(): Map<string, Vec> {
    const store = new Map<string, Vec>()
    try {
      const raw = localStorage.getItem(LS_SHARED_POSITIONS)
      if (raw) {
        const obj = JSON.parse(raw)
        if (obj && obj.version === SHARED_LAYOUT_VERSION && obj.positions) {
          for (const [id, v] of Object.entries(obj.positions as Record<string, unknown>)) {
            const p = v as { x?: number; y?: number }
            if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) store.set(id, { x: p.x!, y: p.y! })
          }
        }
      }
    } catch {
      /* corrupt store → fall back to the engine layout */
    }
    return store
  }

  private persistSharedPositions() {
    const positions: Record<string, Vec> = {}
    this.sharedPos.forEach((v, id) => {
      positions[id] = { x: +v.x.toFixed(2), y: +v.y.toFixed(2) }
    })
    try {
      localStorage.setItem(
        LS_SHARED_POSITIONS,
        JSON.stringify({ version: SHARED_LAYOUT_VERSION, positions }),
      )
    } catch {
      /* ignore quota errors */
    }
  }

  // --- events -------------------------------------------------------------
  private bindEvents() {
    const cy = this.cy
    // 右键菜单：阻止浏览器自带菜单，改由 React 渲染节点/连线操作
    this.contextHandler = (e: MouseEvent) => e.preventDefault()
    this.container.addEventListener('contextmenu', this.contextHandler)

    const additive = (e: { originalEvent?: MouseEvent }) => {
      const oe = e.originalEvent as MouseEvent | undefined
      return !!(oe && (oe.ctrlKey || oe.metaKey))
    }
    const point = (e: unknown): { x: number; y: number } => {
      const ev = e as { originalEvent?: MouseEvent; renderedPosition?: { x: number; y: number } }
      const rect = this.container.getBoundingClientRect()
      if (ev.originalEvent && Number.isFinite(ev.originalEvent.clientX)) {
        return { x: ev.originalEvent.clientX, y: ev.originalEvent.clientY }
      }
      return {
        x: rect.left + (ev.renderedPosition?.x ?? 0),
        y: rect.top + (ev.renderedPosition?.y ?? 0),
      }
    }

    cy.on('tap', 'node[kind="hub"]', (e) => this.cb.onHubClick(e.target.data('domainId')))
    cy.on('tap', 'node[kind="node"]', (e) => {
      // Ctrl 点击已由原生 pointer 事件处理，避免 renderer 再当成普通选择。
      if (Date.now() < this.ctrlSuppressTapUntil) return
      this.cb.onNodeClick(e.target.id(), additive(e))
    })

    // Cytoscape 的 tap.originalEvent 在真实 Ctrl+点击里并不可靠，导致
    // “先选 A 再 Ctrl 点 B”被当成普通选择。这里在 window 捕获阶段直接
    // 处理 Ctrl/⌘ + 点击，绕开 renderer 的事件归一化；同时阻止事件继续
    // 传到画布，避免同一次点击又触发一次普通 select。
    this.ctrlDownHandler = (e) => this.handleCtrlPointerDown(e)
    this.ctrlUpHandler = (e) => this.handleCtrlPointerUp(e)
    this.ctrlClickHandler = (e) => this.handleCtrlClick(e)
    window.addEventListener('pointerdown', this.ctrlDownHandler, true)
    window.addEventListener('pointerup', this.ctrlUpHandler, true)
    window.addEventListener('click', this.ctrlClickHandler, true)
    cy.on('tap', 'node[kind="control"]', (e) => this.cb.onControlClick(e.target.data('nodeId')))
    cy.on('tap', 'edge', (e) => {
      const edge = e.target
      const kind = edge.data('kind')
      if (kind === 'relation' || kind === 'hierarchy') {
        this.cb.onEdgeClick(edge.data('source'), edge.data('target'), kind)
      }
    })
    cy.on('tap', (e) => {
      if (e.target === cy) this.cb.onBackgroundClick()
    })
    cy.on('cxttap', 'node[kind="node"]', (e) => {
      const p = point(e)
      this.cb.onNodeContextMenu(e.target.id(), p.x, p.y)
    })
    cy.on('cxttap', 'edge', (e) => {
      const edge = e.target
      const kind = edge.data('kind')
      if (kind !== 'relation' && kind !== 'hierarchy') return
      const p = point(e)
      this.cb.onEdgeContextMenu(
        edge.data('source'),
        edge.data('target'),
        kind,
        edge.data('lineStyle') === 'solid' ? 'solid' : 'dashed',
        p.x,
        p.y,
      )
    })
    cy.on('zoom', () => {
      const zoom = this.cy.zoom()
      // 缩放期间暂停呼吸重绘，并把标签开关延后到缩放停下来之后：
      // 逐帧切 class 会让整张画布闪烁。
      this.stopBreathing()
      this.applyContextOpacity()
      if (this.zoomTimer !== null) window.clearTimeout(this.zoomTimer)
      this.zoomTimer = window.setTimeout(() => {
        this.zoomTimer = null
        this.applyLabels(true)
        if (!this.reducedMotion && this.phase !== 'suspended' && this.phase !== 'disposed') this.startBreathing()
      }, 110)
      if (this.cb.onZoom) {
        if (this.zoomNotifyTimer !== null) window.clearTimeout(this.zoomNotifyTimer)
        this.zoomNotifyTimer = window.setTimeout(() => {
          this.zoomNotifyTimer = null
          this.cb.onZoom?.(zoom)
        }, 60)
      }
    })

    // --- 悬停：高亮「当前节点 + 直接关联节点 + 连线」，其余弱化 ---
    // 纯视觉：只切 class。节流 50ms，移动鼠标不会触发任何布局或力学计算。
    //
    // 为什么不用 cytoscape 的 mouseover/mouseout：实测在画布内「从节点移到空白处」
    // 并不会稳定地派发 node 的 mouseout，高亮会一直挂着（我们量到 hl 始终为 1）。
    // 改成容器级 pointermove + 命中测试：进入/离开/切换三种情况一条代码路径搞定，
    // 且复用适配器已有的 nodeAtClient（不走新的关系计算）。
    this.pointerHandler = (e: PointerEvent) => {
      if (this.hoverLocked || this.dragging) return
      if (this.hoverTimer !== null) return
      const x = e.clientX
      const y = e.clientY
      this.hoverTimer = window.setTimeout(() => {
        this.hoverTimer = null
        if (this.hoverLocked || this.dragging) return
        this.scheduleHighlight(this.nodeAtClient(x, y))
      }, 50)
    }
    this.container.addEventListener('pointermove', this.pointerHandler, { passive: true })
    this.container.addEventListener('pointerleave', () => {
      if (!this.hoverLocked && !this.dragging) this.scheduleHighlight(null)
    })

    // Hub 拖动必须从「按下」这一帧开始记基准，否则第一个 drag 事件的位移会被
    // 吞掉 —— 域内节点整体比 Hub 少走 10~20px（实测 17.5px），看起来像域内变形。
    cy.on('grab', 'node', (e) => {
      const p = e.target.position()
      if (e.target.data('kind') === 'hub') this.hubDragFrom = { x: p.x, y: p.y }
      // 抓住任何节点时都关掉画布平移：否则「按下略偏 → 判定为平移」会让整张图
      // 跟着鼠标走，看起来就像「拖中心节点把整个图谱拖动了」。
      cy.userPanningEnabled(false)
    })
    cy.on('free', 'node', () => {
      cy.userPanningEnabled(true)
    })

    // --- 拖动：普通节点 = 局部力学；Hub = 整个领域刚性平移 ---
    cy.on('drag', 'node[kind="node"]', (e) => {
      const node = e.target
      const id = node.id()
      const p = node.position()
      this.dragging = id
      if (this.simEnabled) this.sim.deactivateAll()
      this.sim.dragTo(id, p.x, p.y)
      this.activateForDrag(id)
      this.simEnabled = true
      this.hoverLocked = true
      this.scheduleHighlight(id)
      this.wake()
    })

    cy.on('drag', 'node[kind="hub"]', (e) => {
      const hub = e.target
      const id = hub.id()
      const p = hub.position()
      const from = this.hubDragFrom ?? { x: p.x, y: p.y }
      const dx = p.x - from.x
      const dy = p.y - from.y
      // 拖动期间 1:1 跟手（和普通节点一致），不做限幅：
      // 「拉不远」交给松手后的回位弹簧去做（stepHubReturns），拖动时不跟手很别扭。
      this.dragging = id
      this.hubDragFrom = { x: p.x, y: p.y }
      void from
      void dx
      void dy
      // 只移动中心节点自己：领域内的节点先留在原地，松手后再由力学（层带圆心 +
      // 辐条弹簧）把它们「拉过去」，这样拖动时不会拽着一整块一起走。
      this.sim.dragTo(id, p.x, p.y)
      this.mirrorModel()
      this.simEnabled = true
      this.wake()
    })

    cy.on('dragfree', 'node[kind="node"]', (e) => {
      const node = e.target
      const id = node.id()
      const p = node.position()
      this.sim.dragTo(id, p.x, p.y)
      this.sim.release(id)
      this.dragging = null
      this.sim.impulseAround(id, DRAG_PHYSICS.impulseK, DRAG_PHYSICS.impulseRadius)
      this.simEnabled = true
      this.beginSettle()
      this.hoverLocked = false
      this.scheduleHighlight(id)
      this.wake()
    })

    cy.on('dragfree', 'node[kind="hub"]', (e) => {
      const id = e.target.id()
      // 注意：不要用指针位置改写 Hub 坐标 —— 拖动期间它被限幅在 maxOffset 内，
      // 指针可能已经跑到几百像素之外，直接写入会让 Hub 瞬移并把整域撕开。
      this.sim.releaseDomain(id)
      this.dragging = null
      this.hubDragFrom = null
      this.sim.releaseDomain(id)
      // 松手后：Hub 自己弹回原位附近，域内节点加入力学跟着归位
      const hubNode = this.sim.getNode(id)
      if (hubNode) this.sim.activateDomain(hubNode.domain)
      this.mirrorModel()
      this.simEnabled = true
      this.beginSettle()
      this.renderPositions(performance.now())
      this.scheduleHighlight(id)
      this.wake()
    })
  }

  // --- 悬停高亮 -----------------------------------------------------------
  private scheduleHighlight(id: string | null) {
    if (id === this.hoverId) return
    this.hoverId = id
    this.applyHighlight()
  }

  private applyHighlight() {
    const cy = this.cy
    const id = this.hoverId
    if (!id) {
      cy.batch(() => cy.elements().removeClass('kg-dim kg-hl'))
      return
    }
    const el = cy.getElementById(id)
    if (!el || el.empty()) {
      cy.batch(() => cy.elements().removeClass('kg-dim kg-hl'))
      return
    }
    // 只高亮「自己 + 直接邻居 + 相连的线」，其余弱化 —— 复用现有边数据，
    // 不另建关系系统（closedNeighborhood 走的就是 Cytoscape 已有的邻接表）。
    const keep = el.closedNeighborhood()
    // Hub 是领域锚点，弱化它会让「我在看什么」失去参照 —— 只弱化知识节点与线。
    const hubs = cy.nodes('[kind="hub"]')
    const dimmed = cy.elements().difference(keep).difference(hubs)
    cy.batch(() => {
      cy.elements().difference(keep).removeClass('kg-hl')
      dimmed.addClass('kg-dim')
      keep.removeClass('kg-dim')
      el.removeClass('kg-dim').addClass('kg-hl')
      el.connectedEdges().addClass('kg-hl')
    })
  }

  // --- 局部激活策略 -------------------------------------------------------
  /**
   * 拖动一个节点时激活哪些节点参与力学：
   *   · 领域不大（≤ fullDomainLimit）→ 整域松弛，结构完整、计算量仍有界；
   *   · 领域很大 → 2 跳邻域 + 半径邻域（局部重新布局）。
   * 其余节点保持静止但仍然提供力场（作为障碍物），所以拖动不会把全图搅动。
   */
  private activateForDrag(id: string) {
    const node = this.sim.getNode(id)
    if (!node) return
    const size = this.sim.domainSize(node.domain)
    if (size <= DRAG_PHYSICS.fullDomainLimit) this.sim.activateDomain(node.domain)
    this.sim.activateAround([id], DRAG_PHYSICS.activeRadius, 2)
  }

  /** 开始一次力学 settle（只有激活集内的节点会动）。 */
  private beginSettle() {
    if (!this.sim.activeIds().length && !this.sim.hubsNeedReturn()) {
      this.motionActive = false
      return
    }
    this.sim.startSettle()
    this.settleStartAt = performance.now()
    this.settling = true
    this.motionActive = true
    this.accum = 0
    this.settleEndAt = 0
    this.lastPhys = 0
  }

  // --- animation state machine -------------------------------------------
  private onVisibility = () => {
    if (this.phase === 'disposed') return
    if (document.hidden) {
      if (this.phase === 'running' && this.raf) {
        cancelAnimationFrame(this.raf)
        this.raf = 0
      }
      this.stopBreathing()
      this.phase = 'suspended'
    } else {
      this.phase = 'idle'
      if (this.motionActive) this.wake()
      else if (!this.reducedMotion) this.startBreathing()
    }
  }

  private startBreathing() {
    if (this.breatheTimer !== null || this.reducedMotion || this.phase === 'disposed') return
    this.breatheTimer = window.setInterval(() => {
      if (this.phase !== 'suspended') this.renderPositions(performance.now())
    }, BREATHE_INTERVAL_MS)
  }

  private stopBreathing() {
    if (this.breatheTimer !== null) {
      clearInterval(this.breatheTimer)
      this.breatheTimer = null
    }
  }

  private wake() {
    if (this.phase === 'disposed') return
    if (!this.simEnabled) {
      // Static until the user drags: the engine's layout is shown as-is, so a
      // graph opens in its final shape and never drifts or re-settles. Breathing
      // keeps the subtle motion.
      this.motionActive = false
      if (this.phase === 'running') {
        if (this.raf) cancelAnimationFrame(this.raf)
        this.raf = 0
        this.phase = 'idle'
      }
      this.renderPositions(performance.now())
      if (!this.reducedMotion) this.startBreathing()
      return
    }
    if (!this.motionActive && !this.dragging) this.beginSettle()
    // 拖动过程中不跑帧循环：被拖的节点由 Cytoscape 自己跟随指针，其他节点不动，
    // 逐帧回写 176 个坐标只会和指针事件抢主线程（实测会把渲染线程卡住数秒，
    // 手感上就是「拖不动 / 卡住」）。
    if (this.dragging && !this.motionActive) {
      this.renderPositions(performance.now())
      return
    }
    if (this.phase === 'suspended') return // resume on visibilitychange
    if (this.phase !== 'running') {
      this.phase = 'running'
      this.stopBreathing()
      this.raf = requestAnimationFrame(this.frame)
    }
  }

  private frame = (now: number) => {
    if (this.phase !== 'running') return
    if (this.motionActive) {
      // 固定步长 + 追帧：60fps 时每帧一步，30fps 时每帧两步。力学本身仍是
      // 20ms/步（确定性不变），但收敛的「墙钟时间」不会被掉帧拖长一倍。
      const dt = this.lastPhys ? Math.min(120, now - this.lastPhys) : PHYS_STEP_MS
      this.lastPhys = now
      this.accum += dt
      let steps = 0
      while (this.accum >= PHYS_STEP_MS && steps < 3 && this.motionActive) {
        this.physicsStep()
        this.accum -= PHYS_STEP_MS
        steps++
      }
      if (this.accum > PHYS_STEP_MS * 3) this.accum = 0
    }
    this.renderPositions(now)
    // 只有「正在 settle 且已经停下」才收尾。拖动过程中 motionActive 也是 false，
    // 若不加 settling 判断，帧循环会立刻当成「已收敛」而清空激活集 ——
    // 实测后果：拖完松手 activeIds 为 0，力学永远不启动。
    if (this.settling && !this.motionActive) {
      // Settled → persist the settled layout, stop the rAF loop; breathing
      // fades back in over BREATHE_RAMP_MS instead of snapping on.
      this.settling = false
      if (!this.settleEndAt) this.settleEndAt = now
      this.lastSettleMs = this.settleStartAt ? now - this.settleStartAt : 0
      this.persistSettled()
      // 收敛后清空激活集：力学完全静止，指标里也不会残留「37 个激活」
      this.sim.deactivateAll()
      this.simEnabled = false
      this.message('settled')
      this.phase = 'idle'
      this.raf = 0
      if (!this.reducedMotion) this.startBreathing()
      return
    }
    this.raf = requestAnimationFrame(this.frame)
  }

  /** 探针/日志用的极简事件钩子（不参与渲染）。 */
  private message(what: string) {
    if (what === 'settled') this.lastSettleTicks = this.sim.metrics().settleTicks
  }

  // Persist the settled positions into the shared store, so both views and a
  // reload agree on where the graph stands.
  private persistSettled() {
    let changed = false
    this.simPos.forEach((p, id) => {
      const cur = this.sharedPos.get(id)
      if (!cur || Math.abs(cur.x - p.x) > 0.05 || Math.abs(cur.y - p.y) > 0.05) changed = true
      this.sharedPos.set(id, { x: +p.x.toFixed(2), y: +p.y.toFixed(2) })
    })
    if (changed) this.persistSharedPositions()
  }

  // --- label gate ----------------------------------------------------------
  // Labels are toggled with a class instead of `min-zoomed-font-size` so the
  // threshold is a true zoom level. Selected / focus-local nodes keep theirs.
  private applyLabels(force = false) {
    if (force) this.applyContextOpacity()
    const on = this.cy.zoom() >= this.labelZoom
    if (!force && on === this.labelsOn) return
    this.labelsOn = on
    this.cy.batch(() => {
      this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
        n.toggleClass('kg-label', on || !!n.data('alwaysLabel'))
      })
    })
  }

  // Context (relation) edges fade with zoom; the tree skeleton never does.
  private applyContextOpacity() {
    const k = contextFactor(this.cy.zoom())
    this.cy.edges('[kind="relation"]').forEach((e) => {
      if (e.data('manual')) {
        e.data('opacity', 1)
        return
      }
      e.data('opacity', +((e.data('baseOpacity') ?? 0.4) * k).toFixed(3))
    })
  }

  // --- initial viewport ----------------------------------------------------
  // Fit the content, but never auto-zoom past MAX_FIT_ZOOM: on a sparse graph
  // the plain fit is so aggressive that every label would already be on.
  private fitInitial() {
    const cy = this.cy
    const cap = this.labelZoom === LABEL_ZOOM.local ? MAX_FIT_ZOOM_LOCAL : MAX_FIT_ZOOM
    cy.fit(undefined, 46)
    if (cy.zoom() > cap) {
      cy.zoom(cap)
      cy.center()
    }
    this.applyLabels(true)
  }

  // --- graph building -------------------------------------------------------
  setGraph(spec: GraphSpec, opts: GraphOptions) {
    const cy = this.cy
    this.labelZoom = LABEL_ZOOM[spec.view]
    this.sim.setView(spec.view)

    const styleKey = `${opts.dark}|${spec.view}`
    if (this.lastStyleKey !== styleKey) {
      cy.style(buildStyles(opts.dark))
      this.lastStyleKey = styleKey
    }

    // A view switch is a VIEWPORT change, never a layout change: the node
    // coordinates stay exactly as they are, only the fit/zoom is recomputed.
    const viewKey = `${spec.view}|${opts.domain}`
    const viewportChanged = viewKey !== this.viewKey
    this.viewKey = viewKey

    // Drawn radii, for radius-aware spacing in the force step. The engine sends
    // each node's diameter and depth; the hub is a fixed 58px circle.
    spec.hubs.forEach((h) => void h)

    // 结构变化 = 引擎坐标本身变了（换布局 / 重置）。节点集合的增删（折叠、展开、
    // 新增节点）不算结构变化：共享坐标与力学状态必须保留。
    const structural = spec.layoutKey !== this.currentKey

    if (viewportChanged && !structural) {
      // Switching view/domain must not move a single node: commit the current
      // positions and stop any in-flight settle.
      this.motionActive = false
      this.simEnabled = false
      this.persistSettled()
    }

    if (structural) {
      this.motionActive = false
      this.simEnabled = false
      this.dragging = null
      this.hubDragFrom = null
      this.currentKey = spec.layoutKey
      // Positions come from the shared store; the force simulation only reacts
      // to dragging, so nothing re-settles on open.
    }

    // Phase 1 — engine positions (structural truth) + shared positions (what we draw).
    const simIds = new Set<string>()
    const hubById = new Map(spec.hubs.map((h) => [h.id, h]))
    for (const h of spec.hubs) {
      simIds.add(h.id)
      this.basePos.set(h.id, { x: h.x, y: h.y })
      if (!this.simPos.has(h.id)) this.simPos.set(h.id, { ...(this.sharedPos.get(h.id) ?? { x: h.x, y: h.y }) })
    }
    for (const n of spec.nodes) {
      simIds.add(n.id)
      this.basePos.set(n.id, { x: n.x, y: n.y })
      if (!this.simPos.has(n.id)) this.simPos.set(n.id, { ...(this.sharedPos.get(n.id) ?? { x: n.x, y: n.y }) })
      if (!this.breathe.has(n.id)) {
        const hsh = hashStr(n.id)
        this.breathe.set(n.id, {
          amp: 0.38,
          phase: (hsh % 360) * (Math.PI / 180),
          freq: 0.61 + (hsh % 48) * 0.01,
        })
      }
    }
    for (const key of [...this.simPos.keys()]) if (!simIds.has(key)) this.simPos.delete(key)

    // Phase 1.5 — 把当前视图翻译成力学输入。
    //   homeR   = 引擎坐标到 Hub 的距离（层级结构，只读）
    //   homeX/Y = 当前绘制位置（弱锚点，防长期漂移）
    //   rest    = 引擎圆心距（静止长度，使引擎布局成为力学的不动点）
    const engineAt = (id: string): Vec | undefined =>
      this.basePos.get(id) ?? (hubById.get(id) ? { x: hubById.get(id)!.x, y: hubById.get(id)!.y } : undefined)
    const restOf = (kind: EdgeKind, a: string, b: string): number => {
      const pa = engineAt(a)
      const pb = engineAt(b)
      const d = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y) : 0
      return structuralRest(kind, d)
    }

    const syncNodes: SyncNode[] = spec.nodes.map((n) => {
      const hub = hubById.get(`hub:${n.domainId}`)
      const pos = this.simPos.get(n.id) ?? { x: n.x, y: n.y }
      // 结构半径只在节点「第一次进入模型」时从引擎坐标取。
      // 之后引擎重排会改变它的绝对坐标（新节点入库后网格/环半径都会变），
      // 而屏幕上这些节点还停留在旧坐标帧里 —— 若跟着改 homeR，层带目标就和
      // 实际位置对不上（实测新增一个词条后层级交错 -199px）。
      const prev = this.sim.getNode(n.id)
      const homeR = prev ? prev.homeR : hub ? Math.hypot(n.x - hub.x, n.y - hub.y) : 0
      return {
        id: n.id,
        x: pos.x,
        y: pos.y,
        radius: Math.max(n.size / 2, MIN_NODE_RADIUS),
        level: n.depth,
        domain: n.domainId,
        hubId: hub ? hub.id : null,
        homeR,
        homeAngle: hub ? Math.atan2(n.y - hub.y, n.x - hub.x) : undefined,
        homeX: pos.x,
        homeY: pos.y,
      }
    })
    const syncEdges: SyncEdge[] = spec.edges.map((e) => {
      const kind = e.kind as EdgeKind
      return {
        a: e.source,
        b: e.target,
        kind,
        rest: restOf(kind, e.source, e.target),
        crossDomain: e.crossDomain,
      }
    })

    const knownBefore = new Set(this.sim.ids())
    // Hub 坐标：用户拖过的（sharedPos 里有备份）优先，否则用引擎坐标。
    // 每个 spec 都把它写回模型 —— Hub 是层带的圆心，绝不能停留在旧坐标帧里。
    this.sim.sync(
      spec.hubs.map((h) => {
        const kept = this.sharedPos.get(h.id)
        return { id: h.id, x: kept?.x ?? h.x, y: kept?.y ?? h.y }
      }),
      syncNodes,
      syncEdges,
    )
    // 新出现的节点（本轮新增）需要一次局部重新布局：只让它们 + 邻域 + 被挤满的
    // 相邻层参与，老节点保持不动。整图重建（首次加载 / 重置）不做局部力学 ——
    // 引擎坐标本身就是权威，开屏不该自己动。
    const newcomers = this.sim.ids().filter((id) => !knownBefore.has(id))
    const incremental = knownBefore.size > 0 && newcomers.length > 0 && newcomers.length <= knownBefore.size * 0.3
    if (incremental) {
      // 先按结构就位（父节点方位 + 层带半径），再局部松弛 —— 否则新节点要从
      // 很远的地方「走」过去，收敛慢一个数量级。
      this.sim.placeOnBand(newcomers)
      this.sim.deactivateAll()
      this.sim.activate(newcomers)
      this.sim.activate(this.sim.dirtyBandIds())
      this.sim.activateAround(newcomers, DRAG_PHYSICS.activeRadius, 1)
      this.simEnabled = true
    } else {
      // 没有要松弛的东西：清空激活集，力学保持静止（metrics 也不会显示 167 个激活）
      this.sim.deactivateAll()
    }

    // Phase 2 — element data, built from the current (or restored) positions.
    const desired = new Map<string, ElementDefinition>()

    for (const h of spec.hubs) {
      const pos = this.simPos.get(h.id) ?? { x: h.x, y: h.y }
      desired.set(h.id, {
        group: 'nodes',
        data: {
          id: h.id,
          kind: 'hub',
          label: h.label,
          color: h.color,
          domainId: h.domainId,
          // The centre of every graph always shows its name.
          alwaysLabel: 1,
          labelSize: hubLabelSize(h.label),
        },
        position: { x: pos.x, y: pos.y },
      })
    }

    for (const n of spec.nodes) {
      const borderWidth = n.selected ? 3 : 1.5
      const borderColor = n.selected
        ? opts.dark
          ? '#ffffff'
          : '#171916'
        : opts.dark
          ? '#1d211e'
          : '#f8f7f1'
      let opacity = 1
      if (spec.view !== 'local' && opts.focusMode && !n.focused) opacity = 0.16
      else if (n.hop !== undefined && n.hop > 1) opacity = 0.68
      // Label tiers: 0 = centre of the current view (local-network focus node —
      // the only always-on label besides the hub), 1 = directly under the hub
      // (a domain's root nodes), 2, 3+ = deeper. Per 图谱显示规范 §五, non-centre
      // labels wait for the view's zoom threshold: at overview zoom a 40-node
      // graph with every name on is unreadable soup.
      const tier =
        spec.view === 'local'
          ? n.hop === 0
            ? 0
            : n.hop === 1
              ? 1
              : Math.min(3, n.depth + 1)
          : Math.min(3, n.depth + 1)
      const pos = this.simPos.get(n.id) ?? { x: n.x, y: n.y }
      desired.set(n.id, {
        group: 'nodes',
        classes: tier === 0 ? 'kg-label' : undefined,
        data: {
          id: n.id,
          kind: 'node',
          label: n.label,
          color: n.color,
          domainId: n.domainId,
          size: n.size,
          borderWidth,
          borderColor,
          opacity,
          depth: n.depth,
          labelSize: tier === 0 ? 11 : tier === 1 ? 9.5 : tier === 2 ? 8.5 : 7.5,
          labelWeight: tier <= 1 ? 700 : tier <= 2 ? 500 : 400,
          labelSide: n.labelSide ?? 'bottom',
          ...labelPlacement(n.labelSide ?? 'bottom'),
          labelColor: opts.dark ? '#f6f7f2' : '#202520',
          alwaysLabel: tier === 0 ? 1 : 0,
        },
        position: { x: pos.x, y: pos.y },
      })
    }

    for (const c of spec.controls) {
      desired.set(c.id, {
        group: 'nodes',
        data: {
          id: c.id,
          kind: 'control',
          nodeId: c.nodeId,
          label: c.collapsed ? '+' : '−',
        },
        position: { x: c.x, y: c.y },
      })
    }

    for (const e of spec.edges) {
      const lineStyle = e.lineStyle ?? (e.kind === 'relation' ? 'dashed' : 'solid')
      // Weight/opacity follow the edge's level: near the hub it is a strong
      // line, deep structure recedes to a hairline.
      const manual = !!e.manual
      const width = manual ? 2.4 : edgeWidth(e.kind, e.level ?? 0)
      let opacity = manual ? 1 : edgeOpacity(e.kind, e.level ?? 0)
      if (spec.view !== 'local' && opts.focusMode && !e.incidentToSelected) opacity = 0.12
      const baseOpacity = opacity
      // Relation edges are context and they are what makes an overview look
      // noisy: at overview zoom they fade out almost completely (applyContext
      // re-computes this on every zoom), so the first thing you see is the
      // LEVEL STRUCTURE — hub, top level, sub level — not a web. Zoom in and
      // the relations fade back in.
      if (e.kind === 'relation' && !manual) opacity = baseOpacity * contextFactor(this.cy.zoom())
      desired.set(e.id, {
        group: 'edges',
        data: {
          id: e.id,
          source: e.source,
          target: e.target,
          kind: e.kind,
          color: e.color,
          lineStyle,
          width,
          opacity,
          baseOpacity,
          manual,
        },
      })
    }

    // Incremental reconciliation: surviving elements are updated in place
    // instead of being torn down and re-added. The remove-all/add-all rebuild
    // made the whole canvas blink (and its labels with it) on every collapse.
    cy.batch(() => {
      cy.elements().forEach((el) => {
        if (!desired.has(el.id())) el.remove()
      })
      desired.forEach((def, id) => {
        const existing = cy.getElementById(id)
        if (!existing || existing.empty()) {
          cy.add(def)
          return
        }
        existing.data(def.data as Record<string, unknown>)
        existing.classes(def.classes ?? '')
        const pos = def.position as { x: number; y: number } | undefined
        if (pos) existing.position(pos)
      })
    })

    try {
      cy.$('node[kind="control"]').ungrabify()
    } catch {
      /* ignore if unsupported */
    }

    // NOTE: no `cy.layout({name:'preset'}).run()`. Positions are applied above
    // element-by-element; the preset layout defaults to `fit: true`, so running
    // it here re-fitted the viewport on every collapse (zoom jumped, labels
    // flipped). The viewport is owned by fitInitial().

    if ((structural || viewportChanged) && cy.elements().length) {
      this.fitInitial()
    } else {
      this.applyLabels(true)
    }

    // Rebuild keyboard focusables (insertion order: hubs, nodes, controls).
    this.focusables = cy.nodes().map((n) => n.id())
    this.focusIndex = -1
    this.cy.nodes('.kg-keyfocus').removeClass('kg-keyfocus')
    // 元素重建会清掉 class，高亮要重新上
    this.hoverId = null
    this.applyHighlight()

    this.wake()
  }

  // --- physics --------------------------------------------------------------
  /** 一个 tick：交给 ForceModel，再把结果镜像回渲染层。 */
  private physicsStep() {
    if (!this.sim.activeIds().length && !this.sim.hubsNeedReturn()) {
      this.motionActive = false
      return
    }
    const stats = this.sim.step()
    this.mirrorModel()
    if (stats.asleep) this.motionActive = false
  }

  /** 力学坐标 → 渲染坐标（唯一的方向：模型是唯一真源）。 */
  private mirrorModel() {
    this.sim.positions().forEach((p, id) => {
      this.simPos.set(id, { x: p.x, y: p.y })
    })
  }

  // 供自动化验收：按 领域 × 层级 汇总实际径向距离（读力学坐标，不读渲染坐标，
  // 避免呼吸位移造成 ±2–3px 的假抖动）。
  auditLevels(): Record<string, Record<string, { min: number; max: number; n: number }>> {
    const out: Record<string, Record<string, { min: number; max: number; n: number }>> = {}
    this.cy.nodes('[kind="node"]').forEach((n) => {
      const id = n.id()
      const model = this.sim.getNode(id)
      const p = this.simPos.get(id)
      if (!model || !model.hubId || !p) return
      const hub = this.sim.hubPosition(model.hubId)
      if (!hub) return
      const r = Math.hypot(p.x - hub.x, p.y - hub.y)
      const d = String(n.data('depth') ?? 0)
      const dom = String(n.data('domainId'))
      const domEntry = (out[dom] = out[dom] || {})
      const levelEntry = (domEntry[d] = domEntry[d] || { min: Infinity, max: -Infinity, n: 0 })
      levelEntry.min = Math.min(levelEntry.min, r)
      levelEntry.max = Math.max(levelEntry.max, r)
      levelEntry.n += 1
    })
    return out
  }

  /**
   * 布局指标（1.2.0 新增）：给验收脚本 / 控制台用的客观数字。
   *   overlapPairs  节点圆是否重叠（必须 0）
   *   minEdgeGap    两圆边缘的最小间隙（px）
   *   interleave    层级交错处（上一层最外半径 ≥ 下一层最内半径）
   *   minLevelGap   相邻层的最小径向间隔（px）
   *   settleMs/ticks 最近一次 settle 的耗时
   */
  layoutMetrics() {
    const m = this.sim.metrics()
    const audit = this.auditLevels()
    let interleave = 0
    let minLevelGap = Number.POSITIVE_INFINITY
    for (const dom of Object.keys(audit)) {
      const levels = Object.keys(audit[dom]).map(Number).sort((a, b) => a - b)
      for (let i = 1; i < levels.length; i++) {
        const prev = audit[dom][String(levels[i - 1])]
        const cur = audit[dom][String(levels[i])]
        const gap = cur.min - prev.max
        if (gap <= 0) interleave++
        if (gap < minLevelGap) minLevelGap = gap
      }
    }
    const tap = this.cy.zoom()
    return {
      view: this.viewKey,
      nodes: m.nodes,
      hubs: m.hubs,
      active: m.active,
      overlapPairs: m.overlapPairs,
      minEdgeGap: +m.minEdgeGap.toFixed(2),
      interleave,
      minLevelGap: Number.isFinite(minLevelGap) ? +minLevelGap.toFixed(2) : 0,
      levelAudit: audit,
      settleMs: Math.round(this.lastSettleMs),
      settleTicks: this.lastSettleTicks,
      maxSpeed: +m.maxSpeed.toFixed(4),
      kinetic: +m.kinetic.toFixed(3),
      simulating: this.motionActive,
      zoom: +tap.toFixed(3),
      labelsOn: this.labelsOn,
    }
  }

  private renderPositions(now: number) {
    const cy = this.cy
    const zoom = cy.zoom() || 1
    cy.nodes('[kind="node"], [kind="hub"]').forEach((node) => {
      const id = node.id()
      if (id === this.dragging) return
      const p = this.simPos.get(id)
      if (!p) return
      let dy = 0
      if (!this.reducedMotion && node.data('kind') === 'node') {
        const b = this.breathe.get(id)
        if (b) {
          // 运动中不叠加呼吸（位移本身就在动），停下来后 0.7 秒内淡入。
          // 相位从「停止那一刻」起算：settle 结束时 dy 恰好为 0，之后连续生长，
          // 不会出现「恢复呼吸的瞬间所有节点同时跳一下」的台阶。
          const sinceSettle = this.settleEndAt ? now - this.settleEndAt : BREATHE_RAMP_MS
          this.breatheScale = this.motionActive ? 0 : Math.min(1, Math.max(0, sinceSettle / BREATHE_RAMP_MS))
          const screenAmp = Math.min(BREATHE_SCREEN_AMP / zoom, BREATHE_MAX_MODEL) * this.breatheScale
          // 起始相位为 0（dy=0），靠频率与方向差异保持「各飘各的」
          const t0 = this.settleEndAt || now
          const dir = hashStr(id) % 2 === 0 ? 1 : -1
          dy = Math.sin((now - t0) * 0.001 * b.freq) * (screenAmp / 2) * dir
        }
      }
      node.position({ x: p.x, y: p.y + dy })
    })

    cy.nodes('[kind="control"]').forEach((ctrl) => {
      const nodeId = ctrl.data('nodeId')
      const parent = cy.getElementById(nodeId)
      if (!parent || parent.empty()) return
      const pp = parent.position()
      const size = parent.data('size') ?? 24
      ctrl.position({ x: pp.x + size / 2 + 5, y: pp.y - size / 2 - 4 })
    })
  }

  private notifyZoom() {
    if (this.zoomNotifyTimer !== null) window.clearTimeout(this.zoomNotifyTimer)
    this.zoomNotifyTimer = null
    this.cb.onZoom?.(this.cy.zoom())
  }

  zoomIn() {
    const cy = this.cy
    cy.zoom({
      level: Math.min(MAX_ZOOM, cy.zoom() + 0.15),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
    this.notifyZoom()
  }
  zoomOut() {
    const cy = this.cy
    cy.zoom({
      level: Math.max(MIN_ZOOM, cy.zoom() - 0.15),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
    this.notifyZoom()
  }
  zoomReset() {
    const cy = this.cy
    cy.zoom({
      level: 1,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
    this.notifyZoom()
  }

  // --- shared layout: restore / reset --------------------------------------
  // Both operate on the whole shared graph, never on "the current view".
  private applySharedPositions() {
    const map = new Map<string, Vec>()
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const id = n.id()
      const p = this.sharedPos.get(id) ?? this.basePos.get(id)
      if (!p) return
      map.set(id, { ...p })
      this.simPos.set(id, { ...p })
      n.position({ x: p.x, y: p.y })
    })
    this.sim.setPositions(map, true)
    this.motionActive = false
    this.simEnabled = false
    this.renderPositions(performance.now())
    this.wake()
  }

  restoreLayout() {
    // Re-read the last saved shared positions and drop any unsaved edit.
    this.sharedPos = this.loadSharedPositions()
    this.applySharedPositions()
  }

  resetLayout() {
    // Forget every manual position; the engine layout (basePos) becomes truth
    // again for the whole graph — both views follow.
    this.sharedPos.clear()
    this.persistSharedPositions()
    const map = new Map<string, Vec>()
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const base = this.basePos.get(n.id())
      if (!base) return
      map.set(n.id(), { ...base })
      this.simPos.set(n.id(), { ...base })
      n.position({ x: base.x, y: base.y })
    })
    this.sim.setPositions(map, true)
    this.sim.rebaseStructure()
    this.motionActive = false
    this.simEnabled = false
    this.renderPositions(performance.now())
    if (this.cy.elements().length) this.fitInitial()
    this.wake()
  }

  destroy() {
    this.phase = 'disposed'
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    if (this.hoverTimer !== null) window.clearTimeout(this.hoverTimer)
    if (this.pointerHandler) this.container.removeEventListener('pointermove', this.pointerHandler)
    this.stopBreathing()
    document.removeEventListener('visibilitychange', this.onVisibility)
    if (this.wheelHandler) this.container.removeEventListener('wheel', this.wheelHandler)
    if (this.keydownHandler) this.container.removeEventListener('keydown', this.keydownHandler)
    if (this.contextHandler) this.container.removeEventListener('contextmenu', this.contextHandler)
    if (this.ctrlDownHandler) window.removeEventListener('pointerdown', this.ctrlDownHandler, true)
    if (this.ctrlUpHandler) window.removeEventListener('pointerup', this.ctrlUpHandler, true)
    if (this.ctrlClickHandler) window.removeEventListener('click', this.ctrlClickHandler, true)
    if (this.zoomTimer !== null) window.clearTimeout(this.zoomTimer)
    if (this.zoomNotifyTimer !== null) window.clearTimeout(this.zoomNotifyTimer)
    this.ro?.disconnect()
    this.ro = null
    this.cy.destroy()
  }
}
