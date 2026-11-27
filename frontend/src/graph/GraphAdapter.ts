// Cytoscape adapter — the ONLY place that touches Cytoscape internals.
// Business code feeds Graph DTOs in, receives high-level callbacks out.
//
// One graph, one coordinate map:
//   - node positions live in a SINGLE shared store (nodeId → model position),
//     used by every view (universe / category tree / local network). A view owns
//     its viewport and filters, never the coordinates.
//   - the engine layout is only a seed: nodes without a shared position (new
//     ones, or after 重置布局) start there.
//   - drag reactions use a short force settle (repulsion + spring + damping) that
//     stops itself; positions are committed to the shared store on drop/settle.
//   - per-node breathing float, run independently via a low-frequency timer
//   - edge tap, keyboard navigation, zoom-gated labels
import cytoscape, { Core, ElementDefinition } from 'cytoscape'
import type { GraphEdgeDTO, GraphSpec } from '../types'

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
// 收敛判定：连续若干帧速度都低于阈值才算稳定（physicsIteration 返回值）。
// 时间上限只是保险丝 —— 上一版把它当成了"到点就停"，拖动后约 2.6 秒图谱会
// 在半途硬刹车，而那时显然还没平衡。
const IDLE_MAX_FRAMES = 6
const MAX_SETTLE_MS = 8000
// 停止后呼吸振幅用 0.7 秒淡入，避免"急停 → 突然开始抖"的跳变。
const BREATHE_RAMP_MS = 700
const BREATHE_INTERVAL_MS = 100
const BREATHE_SCREEN_AMP = 4

// Initial fit is capped: a sparse graph must not auto-zoom itself past the
// label threshold (that is what made labels look "always on"). Kept safely
// below every LABEL_ZOOM value so the opening view is still label-free.
// The local view is a deliberate close-up of a handful of nodes, so it gets a
// higher cap.
const MAX_FIT_ZOOM = 1.45
const MAX_FIT_ZOOM_LOCAL = 2.6

// Drawn radii — must stay in sync with the style block (`node[kind="hub"]` is a
// 58px circle) and with the engine's depth-based node sizing.
const HUB_RADIUS = 29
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

// Force constants (tuned for ~1120×620 model space).
// Repulsion fires inside each pair's own minimum separation, which is computed
// from the two nodes' radii (see `pairMin` in physicsIteration) — never from a
// flat constant, so a 20px dot and a 58px hub each get the room they need.
const REPULSION = 0.014
const REPULSION_MAX = 0.62
const IMPULSE_K = 0.45
const DAMPING = 0.55
const VCLAMP = 1.9

interface PhysCfg {
  min: number // absolute floor for any pair's centre distance
  gap: number // air kept between two dots' edges (label room)
  child: number // parent → child rest length (the tree's radial step)
  ideal: number // relation rest length (supporting links stay loose)
  spoke: number // hub → top-level rest length
  spring: number
  gravity: number // pull back to the structural position — higher = keeps the tidy shape
}

// A child is pulled to its parent harder than any other link: when a parent is
// dragged, its subtree should follow it instead of being left behind.
const HIERARCHY_PULL = 1.8
// 关系（虚线）在力学里只是弱提示：拖动时几乎不牵动对端，由层级弹簧主导。
const RELATION_PULL = 0.25

// The tree view must keep its hierarchy readable, so gravity dominates its
// springs: the layout relaxes local crowding but does not dissolve the tree.
// The universe overview keeps the organic cluster feel; local rings are free.
const PHYS: Record<GraphSpec['view'], PhysCfg> = {
  universe: { min: 52, gap: 26, child: 74, ideal: 122, spoke: 96, spring: 0.005, gravity: 0.00035 },
  tree: { min: 84, gap: 30, child: 80, ideal: 132, spoke: 96, spring: 0.0013, gravity: 0.0016 },
  local: { min: 72, gap: 32, child: 90, ideal: 132, spoke: 120, spring: 0.005, gravity: 0.0004 },
}

// 与中心节点（Hub）直接相连的辐条永远最粗，其余线条按层级逐级递减：
//   辐条 3.4 ┃ 一级 2.6 ┃ 二级 2.0 ┃ 三级 1.4 ┃ 四级 0.9
// 关系虚线单独一档（≤ 1.0），并且只画按信息量筛过的那几条。
// 辐条（Hub → 一级）回到「细线」：一级节点本身已经足够大，再用粗线会把它压住。
// 这样视觉重心从「连线」转移到「节点」，也更接近 0.4 的观感。
const EDGE_SPOKE_W = 1.6
const EDGE_TOP_W = 2.6
const EDGE_STEP = 0.6
const EDGE_MIN_W = 0.9
const EDGE_REL_MAX_W = 1
const EDGE_REL_STEP = 0.2
const EDGE_REL_MIN_W = 0.45

function edgeWidth(kind: GraphEdgeDTO['kind'], level: number): number {
  // 辐条（Hub → 一级）是整张图的主干，永远最粗，且不随层级衰减。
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
  ]
}

interface Vec {
  x: number
  y: number
}

interface AdjEntry {
  other: string
  kind: string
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

  private basePos = new Map<string, Vec>()
  private restPos = new Map<string, Vec>()
  private simPos = new Map<string, Vec>()
  private vel = new Map<string, Vec>()
  private sharedPos = new Map<string, Vec>() // nodeId → absolute model position (shared by all views)
  private radius = new Map<string, number>() // nodeId → drawn radius, drives radius-aware spacing
  private currentKey = ''
  private viewKey = '' // `${view}|${domain}` — viewport identity, never a layout identity
  private breathe = new Map<string, { amp: number; phase: number; freq: number }>()
  private adj = new Map<string, AdjEntry[]>()

  private physCfg: PhysCfg = PHYS.universe
  private simEnabled = false
  private motionActive = false
  private dragging: string | null = null
  private phase: Phase = 'idle'
  private raf = 0
  private breatheTimer: number | null = null
  private lastPhys = 0
  private idleFrames = 0
  private maxStep = 0
  private baseR = new Map<string, number>() // nodeId → 该节点所属层级的基准半径
  private hubOf = new Map<string, Vec>() // nodeId → 所属领域 Hub 的位置
  private settleEndAt = 0
  private breatheScale = 1
  private physStart = 0
  private reducedMotion = false

  // Keyboard focus state.
  private focusables: string[] = []
  private focusIndex = -1

  private lastStyleKey = ''

  // Label gate: reveal text only past the view's zoom threshold.
  private labelZoom = LABEL_ZOOM.tree
  private labelsOn = false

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
    this.cy.nodes('node[kind="node"]').forEach((node) => {
      const box = node.renderedBoundingBox({ includeLabels: false, includeOverlays: false })
      if (px >= box.x1 && px <= box.x2 && py >= box.y1 && py <= box.y2) {
        const area = box.w * box.h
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

    const grabbable = 'node[kind="node"], node[kind="hub"]'
    cy.on('drag', grabbable, (e) => {
      const node = e.target
      const id = node.id()
      this.dragging = id
      const p = node.position()
      this.simPos.set(id, { x: p.x, y: p.y })
      this.simEnabled = true
      this.wake()
    })
    cy.on('dragfree', grabbable, (e) => {
      const node = e.target
      const id = node.id()
      const p = node.position()
      this.simPos.set(id, { x: p.x, y: p.y })
      // The dropped position is the graph's new truth: commit it to the shared
      // store immediately so the other view (and a reload) sees the same place.
      this.restPos.set(id, { x: p.x, y: p.y })
      this.sharedPos.set(id, { x: p.x, y: p.y })
      this.persistSharedPositions()
      this.vel.set(id, { x: 0, y: 0 })
      this.dragging = null
      this.simEnabled = true
      this.impulseNeighbors(id)
      this.wake()
    })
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
    this.motionActive = true
    this.idleFrames = 0
    this.settleEndAt = 0
    this.physStart = performance.now()
    this.lastPhys = 0
    if (this.phase === 'suspended') return // resume on visibilitychange
    if (this.phase !== 'running') {
      this.phase = 'running'
      this.stopBreathing()
      this.raf = requestAnimationFrame(this.frame)
    }
  }

  private frame = (now: number) => {
    if (this.phase !== 'running') return
    if (this.motionActive && now - this.lastPhys >= PHYS_STEP_MS) {
      this.lastPhys = now
      this.physicsStep()
    }
    this.renderPositions(now)
    if (!this.motionActive) {
      // Settled → persist the settled layout, stop the rAF loop; breathing
      // fades back in over BREATHE_RAMP_MS instead of snapping on.
      if (!this.settleEndAt) this.settleEndAt = now
      this.persistSettled()
      this.simEnabled = false
      this.phase = 'idle'
      this.raf = 0
      if (!this.reducedMotion) this.startBreathing()
      return
    }
    this.raf = requestAnimationFrame(this.frame)
  }

  // Persist the settled positions into the shared store, so both views and a
  // reload agree on where the graph stands.
  private persistSettled() {
    let changed = false
    this.simPos.forEach((p, id) => {
      const cur = this.sharedPos.get(id)
      if (!cur || Math.abs(cur.x - p.x) > 0.05 || Math.abs(cur.y - p.y) > 0.05) changed = true
      this.sharedPos.set(id, { x: +p.x.toFixed(2), y: +p.y.toFixed(2) })
      this.restPos.set(id, { x: p.x, y: p.y })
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

    const styleKey = `${opts.dark}|${spec.view}`
    if (this.lastStyleKey !== styleKey) {
      cy.style(buildStyles(opts.dark))
      this.lastStyleKey = styleKey
    }

    this.physCfg = PHYS[spec.view]

    // A view switch is a VIEWPORT change, never a layout change: the node
    // coordinates stay exactly as they are, only the fit/zoom is recomputed.
    const viewKey = `${spec.view}|${opts.domain}`
    const viewportChanged = viewKey !== this.viewKey
    this.viewKey = viewKey

    // Drawn radii, for radius-aware spacing in the force step. The engine sends
    // each node's diameter and depth; the hub is a fixed 58px circle.
    const radii = new Map<string, number>()
    spec.hubs.forEach((h) => radii.set(h.id, HUB_RADIUS))
    spec.nodes.forEach((n) => radii.set(n.id, Math.max(n.size / 2, MIN_NODE_RADIUS)))
    this.radius = radii

    const structural = spec.layoutKey !== this.currentKey

    if (viewportChanged && !structural) {
      // Switching view/domain must not move a single node: commit the current
      // positions and stop any in-flight settle.
      this.motionActive = false
      this.simEnabled = false
      this.vel.clear()
      this.persistSettled()
    }

    if (structural) {
      this.simPos.clear()
      this.vel.clear()
      this.dragging = null
      this.currentKey = spec.layoutKey
      // Positions come from the shared store; the force simulation only reacts
      // to dragging, so nothing re-settles on open.
      this.simEnabled = false
    }

    // Phase 1 — register base (engine) positions and the shared positions every
    // view renders from. Soft re-renders keep the running state as-is.
    const simIds = new Set<string>()

    for (const h of spec.hubs) {
      simIds.add(h.id)
      const base = { x: h.x, y: h.y }
      this.basePos.set(h.id, base)
      const shared = this.sharedPos.get(h.id) ?? base
      this.restPos.set(h.id, { ...shared })
      if (!this.simPos.has(h.id)) {
        this.simPos.set(h.id, { ...shared })
        this.vel.set(h.id, { x: 0, y: 0 })
      }
    }

    for (const n of spec.nodes) {
      simIds.add(n.id)
      const base = { x: n.x, y: n.y }
      this.basePos.set(n.id, base)
      const shared = this.sharedPos.get(n.id) ?? base
      this.restPos.set(n.id, { ...shared })
      if (!this.simPos.has(n.id)) {
        this.simPos.set(n.id, { ...shared })
        this.vel.set(n.id, { x: 0, y: 0 })
      }
      if (!this.breathe.has(n.id)) {
        const hsh = hashStr(n.id)
        this.breathe.set(n.id, {
          amp: 0.38,
          phase: (hsh % 360) * (Math.PI / 180),
          freq: 0.61 + (hsh % 48) * 0.01,
        })
      }
    }

    const adj = new Map<string, AdjEntry[]>()
    for (const e of spec.edges) {
      if (!adj.has(e.source)) adj.set(e.source, [])
      if (!adj.has(e.target)) adj.set(e.target, [])
      adj.get(e.source)!.push({ other: e.target, kind: e.kind })
      adj.get(e.target)!.push({ other: e.source, kind: e.kind })
    }
    this.adj = adj

    for (const key of [...this.simPos.keys()]) if (!simIds.has(key)) this.simPos.delete(key)
    for (const key of [...this.vel.keys()]) if (!simIds.has(key)) this.vel.delete(key)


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

    // 层级径向带：记下每个节点「应该在」的半径（引擎坐标到本域 Hub 的距离）。
    // 力学只能在这个半径附近 ±TOL 内活动，越界即被拉回 —— 层级优先于弹簧。
    this.baseR.clear()
    this.hubOf.clear()
    const hubById = new Map(spec.hubs.map((h) => [h.domainId, h]))
    for (const n of spec.nodes) {
      const hub = hubById.get(n.domainId)
      if (!hub) continue
      this.hubOf.set(n.id, { x: hub.x, y: hub.y })
      this.baseR.set(n.id, Math.hypot(n.x - hub.x, n.y - hub.y))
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

    this.wake()
  }

  // --- physics --------------------------------------------------------------
  // One discrete force step over the given ids. It touches only the adapter's
  // own state (no Cytoscape elements), so it is independent of what is painted.
  private physicsIteration(ids: string[]): boolean {
    if (ids.length === 0) return false
    const idSet = new Set(ids)
    // Spacing is deliberately generous: labels sit right under the dots, so
    // roomier spacing keeps connector lines out from under the text.
    const cfg = this.physCfg
    const min = cfg.min
    const ideal = cfg.ideal
    const spokeIdeal = cfg.spoke

    const forces = new Map<string, Vec>()
    ids.forEach((id) => forces.set(id, { x: 0, y: 0 }))
    this.maxStep = 0

    // Pairwise minimum separation is radius-aware: two dots push each other only
    // once their EDGES are closer than `gap`, so a small node can sit next to
    // another small node, while a 58px hub claims the room it actually takes.
    const radiusOf = (id: string) => this.radius.get(id) ?? MIN_NODE_RADIUS

    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i]
        const b = ids[j]
        const pa = this.simPos.get(a)
        const pb = this.simPos.get(b)
        if (!pa || !pb) continue
        const dx = pa.x - pb.x
        const dy = pa.y - pb.y
        const dist = Math.hypot(dx, dy)
        const pairMin = Math.max(min, radiusOf(a) + radiusOf(b) + cfg.gap)
        if (dist > pairMin) continue
        // Coincident nodes have no direction to push along — without a fallback
        // they would stay stacked forever (dist 0 → zero force vector). Derive a
        // stable direction from the id pair so they always drift apart.
        let ux: number
        let uy: number
        if (dist < 0.01) {
          const ang = ((hashStr(a + b) % 360) * Math.PI) / 180
          ux = Math.cos(ang)
          uy = Math.sin(ang)
        } else {
          ux = dx / dist
          uy = dy / dist
        }
        const f = Math.min(REPULSION_MAX, Math.max(0, (pairMin - Math.max(dist, 0.5)) * REPULSION))
        forces.get(a)!.x += ux * f
        forces.get(a)!.y += uy * f
        forces.get(b)!.x -= ux * f
        forces.get(b)!.y -= uy * f
      }
    }

    for (const id of ids) {
      if (id === this.dragging) continue // dragged node is user-controlled
      const pos = this.simPos.get(id)
      if (!pos) continue
      const f = forces.get(id)!
      const rest = this.restPos.get(id) ?? pos
      f.x += (rest.x - pos.x) * cfg.gravity
      f.y += (rest.y - pos.y) * cfg.gravity

      const neighbors = this.adj.get(id) ?? []
      const springK = this.dragging ? cfg.spring * 5 : cfg.spring
      for (const { other, kind } of neighbors) {
        if (!idSet.has(other)) continue
        const q = this.simPos.get(other)
        if (!q) continue
        const dx = q.x - pos.x
        const dy = q.y - pos.y
        const d = Math.hypot(dx, dy) || 1
        // Rest length carries the two radii as well: bigger endpoints sit
        // farther apart instead of overlapping their drawn circles. Each link
        // kind has its own rest length — a child hangs just outside its parent,
        // a relation stretches across the cluster.
        const rest =
          kind === 'spoke' ? spokeIdeal : kind === 'hierarchy' ? cfg.child : ideal
        const target = rest + radiusOf(id) + radiusOf(other)
        const kindK =
          kind === 'hierarchy'
            ? springK * HIERARCHY_PULL
            : kind === 'relation'
              ? springK * RELATION_PULL
              : springK
        const pull = (d - target) * kindK
        f.x += (dx / d) * pull
        f.y += (dy / d) * pull
      }

      // 阻尼随收敛进程递增：前半段保持快速运动（看得见在动），越接近平衡越
      // 快吃掉残余速度，几秒内真正停下，而不是以 0.1px/帧漂移十几秒。
      const settleProgress = Math.min(1, (performance.now() - this.physStart) / 2800)
      const damp = DAMPING + (0.92 - DAMPING) * settleProgress
      const v = this.vel.get(id) ?? { x: 0, y: 0 }
      v.x = (v.x + f.x) * damp
      v.y = (v.y + f.y) * damp
      if (Math.abs(v.x) < 0.03) v.x = 0
      if (Math.abs(v.y) < 0.03) v.y = 0
      const stepX = Math.max(-VCLAMP, Math.min(VCLAMP, v.x))
      const stepY = Math.max(-VCLAMP, Math.min(VCLAMP, v.y))
      pos.x += stepX
      pos.y += stepY
      this.maxStep = Math.max(this.maxStep, Math.abs(stepX) + Math.abs(stepY))
      this.vel.set(id, v)
    }

    // 「还在动」= 速度超阈值 或 本帧实际位移超阈值。后者能抓住"阻尼把速度压下去、
    // 但弹簧残余力仍在推动"的情况 —— 只看速度会提前判定稳定。
    if (this.maxStep > 0.05) return true
    let moving = false
    for (const id of ids) {
      const v = this.vel.get(id)
      if (v && (Math.abs(v.x) > 0.04 || Math.abs(v.y) > 0.04)) {
        moving = true
        break
      }
    }
    return moving
  }

  private physicsStep() {
    const ids: string[] = []
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      ids.push(n.id())
    })
    if (ids.length === 0) {
      this.motionActive = false
      return
    }
    const moving = this.physicsIteration(ids)
    // Forces alone cannot guarantee clearance: at short range the spring toward
    // `ideal` exactly cancels repulsion, so a pair can settle on top of each
    // other. A hard radius constraint resolves that positionally.
    // 重叠修正直接改坐标（不经过速度），所以它也是一次"还在动"的信号：
    // 否则拖动后把节点丢进拥挤区，力学判稳了、修正却还在推，图谱会带着错位停住。
    const separated = this.separateOverlaps(ids)
    // 最高优先级：先修重叠（同层拥挤），再把所有人拉回自己的径向带（层级）。
    const banded = this.enforceRadialBands(ids)
    if (moving || separated || banded) this.idleFrames = 0
    else this.idleFrames++
    // 只有"连续 N 帧不动"才算收敛；时间上限纯粹是保险丝（防抖不收敛）。
    if (this.idleFrames >= IDLE_MAX_FRAMES || performance.now() - this.physStart > MAX_SETTLE_MS) {
      this.motionActive = false
    }
  }

  // Hard no-overlap constraint, expressed in radii: two circles may never be
  // closer than rA + rB + a few px of air, no matter what the springs want.
  // 层级径向带投影 —— 层级优先原则的执行点。
  //
  // 弹簧、父子牵引、全局引力、重叠修正都可能把节点推离自己的层；每轮力学之后
  // 把半径夹回 baseR ± RADIAL_BAND_TOL，层级顺序就永远成立，而切向仍然自由，
  // 所以「同一层内自然分布」不受影响。
  private RADIAL_BAND_TOL = 11

  private enforceRadialBands(ids: string[]): boolean {
    if (!this.baseR.size) return false
    let corrected = false
    for (const id of ids) {
      if (id === this.dragging) continue // 拖拽中的节点跟随指针，松手后再归位
      const base = this.baseR.get(id)
      const hub = this.hubOf.get(id)
      const pos = this.simPos.get(id)
      if (base === undefined || !hub || !pos) continue
      const dx = pos.x - hub.x
      const dy = pos.y - hub.y
      const r = Math.hypot(dx, dy)
      if (r < 1e-3) continue
      const lo = base - this.RADIAL_BAND_TOL
      const hi = base + this.RADIAL_BAND_TOL
      if (r >= lo && r <= hi) continue
      const target = Math.min(hi, Math.max(lo, r))
      const k = target / r
      pos.x = hub.x + dx * k
      pos.y = hub.y + dy * k
      this.maxStep = Math.max(this.maxStep, Math.abs(r - target) * 0.5)
      corrected = true
    }
    return corrected
  }

  // 供自动化验收：按 领域 × 层级 汇总实际径向距离。
  auditLevels(): Record<string, Record<string, { min: number; max: number; n: number }>> {
    const out: Record<string, Record<string, { min: number; max: number; n: number }>> = {}
    this.cy.nodes('[kind="node"]').forEach((n) => {
      const id = n.id()
      const hub = this.hubOf.get(id)
      if (!hub) return
      const p = n.position()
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

  private separateOverlaps(ids: string[]): boolean {
    const radiusOf = (id: string) => this.radius.get(id) ?? MIN_NODE_RADIUS
    const slack = Math.min(this.physCfg.gap, 8)
    let anyCorrected = false
    for (let pass = 0; pass < 4; pass++) {
      let corrected = false
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = ids[i]
          const b = ids[j]
          const pa = this.simPos.get(a)
          const pb = this.simPos.get(b)
          if (!pa || !pb) continue
          const hardMin = radiusOf(a) + radiusOf(b) + slack
          const dx = pa.x - pb.x
          const dy = pa.y - pb.y
          const dist = Math.hypot(dx, dy)
          if (dist >= hardMin) continue
          let ux = dx / dist
          let uy = dy / dist
          if (dist < 0.01) {
            const ang = ((hashStr(a + b) % 360) * Math.PI) / 180
            ux = Math.cos(ang)
            uy = Math.sin(ang)
          }
          const need = (hardMin - dist) / 2 + 0.1
          const freeA = a !== this.dragging
          const freeB = b !== this.dragging
          if (!freeA && !freeB) continue
          // Half each when both are free, all of it to the free one otherwise.
          const shareA = freeA ? (freeB ? need : need * 2) : 0
          const shareB = freeB ? (freeA ? need : need * 2) : 0
          pa.x += ux * shareA
          pa.y += uy * shareA
          pb.x -= ux * shareB
          pb.y -= uy * shareB
          corrected = true
        }
      }
      if (!corrected) break
      anyCorrected = true
    }
    return anyCorrected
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
          const sinceSettle = this.settleEndAt ? now - this.settleEndAt : BREATHE_RAMP_MS
          this.breatheScale = this.motionActive ? 0 : Math.min(1, Math.max(0, sinceSettle / BREATHE_RAMP_MS))
          const screenAmp = (BREATHE_SCREEN_AMP / zoom) * this.breatheScale
          dy = Math.sin(now * 0.001 * b.freq + b.phase) * (screenAmp / 2)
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

  private impulseNeighbors(id: string) {
    const p = this.simPos.get(id)
    if (!p) return
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const nid = n.id()
      if (nid === id) return
      const q = this.simPos.get(nid)
      if (!q) return
      const dx = q.x - p.x
      const dy = q.y - p.y
      const dist = Math.hypot(dx, dy) || 1
      if (dist < 200) {
        const v = this.vel.get(nid) ?? { x: 0, y: 0 }
        const k = (1 - dist / 200) * IMPULSE_K
        v.x += (dx / dist) * k
        v.y += (dy / dist) * k
        this.vel.set(nid, v)
      }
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
    this.simPos.clear()
    this.vel.clear()
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const id = n.id()
      const p = this.sharedPos.get(id) ?? this.basePos.get(id)
      if (!p) return
      this.restPos.set(id, { ...p })
      this.simPos.set(id, { ...p })
      this.vel.set(id, { x: 0, y: 0 })
      n.position({ x: p.x, y: p.y })
    })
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
    this.simPos.clear()
    this.vel.clear()
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const base = this.basePos.get(n.id())
      if (!base) return
      this.restPos.set(n.id(), { ...base })
      this.simPos.set(n.id(), { ...base })
      this.vel.set(n.id(), { x: 0, y: 0 })
      n.position({ x: base.x, y: base.y })
    })
    this.renderPositions(performance.now())
    if (this.cy.elements().length) this.fitInitial()
    this.wake()
  }

  destroy() {
    this.phase = 'disposed'
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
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
