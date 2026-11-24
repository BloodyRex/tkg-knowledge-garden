// Cytoscape adapter — the ONLY place that touches Cytoscape internals.
// Business code feeds Graph DTOs in, receives high-level callbacks out.
//
// Layered on the structural layout:
//   - force simulation (repulsion + spring + soft gravity + damping) with
//     event-driven rAF that STOPS once settled (state machine: idle/running/
//     suspended/disposed)
//   - per-node breathing float, run independently via a low-frequency timer
//   - draggable nodes/hubs that nudge neighbours in real time
//   - edge tap, keyboard navigation, progressive label reveal + label pill
//   - V2.6 layout-offset migration (kg_v26_graph_layout → kg_layout_offsets)
import cytoscape, { Core, ElementDefinition } from 'cytoscape'
import type { GraphSpec } from '../types'

export interface GraphCallbacks {
  onNodeClick: (id: string) => void
  onHubClick: (domainId: string) => void
  onControlClick: (nodeId: string) => void
  onBackgroundClick: () => void
  onEdgeClick: (sourceId: string, targetId: string, kind: 'relation' | 'hierarchy') => void
}

export interface GraphOptions {
  domain: string
  focusMode: boolean
  dark: boolean
  language: 'zh' | 'en'
}

// Layout persistence: per-layout offsets isolated by layoutKey (version 2).
// The old global `kg_layout_offsets` (v1) had no layout attribution, so it is
// deliberately NOT migrated — stale offsets must not pollute new layouts.
const LS_OFFSETS_V2 = 'kg_layout_offsets_v2'
const LAYOUT_VERSION = 2

const PHYS_STEP_MS = 20
const IDLE_MAX_FRAMES = 8
const IDLE_TIME_MS = 2600
const BREATHE_INTERVAL_MS = 100
const BREATHE_SCREEN_AMP = 4

// 0.1 zoom range (absolute linear wheel step of ±0.12).
const MIN_ZOOM = 0.55
const MAX_ZOOM = 2.8

// Force constants (tuned for ~1120×620 model space).
const SPRING = 0.005
const REPULSION = 0.01
const REPULSION_MAX = 0.5
const GRAVITY = 0.00035
const IMPULSE_K = 0.45
const DAMPING = 0.55
const VCLAMP = 1.2

type Phase = 'idle' | 'running' | 'suspended' | 'disposed'

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

function labelThreshold(view: GraphSpec['view']): number {
  // Label appears only after zooming in further (min-zoomed-font-size = font 10 × threshold).
  return view === 'universe' ? 20 : view === 'tree' ? 13 : 11
}

// Return type intentionally loose (see skill).
function buildStyles(dark: boolean, threshold: number): any[] {
  const labelColor = dark ? '#f6f7f2' : '#202520'
  return [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        'font-family': "'Noto Sans SC', system-ui, sans-serif",
        'text-halign': 'center',
        'overlay-opacity': 0,
      },
    },
    {
      // Domain hub / center node — the largest node in every graph.
      selector: 'node[kind="hub"]',
      style: {
        width: 44,
        height: 44,
        shape: 'ellipse',
        'background-color': 'data(color)',
        'border-width': 2,
        'border-color': dark ? '#f4f4f0' : '#202520',
        label: 'data(label)',
        color: '#ffffff',
        'text-outline-width': 2,
        'text-outline-color': '#202520',
        'font-size': 10,
        'font-weight': 700,
        'text-valign': 'bottom',
        'text-margin-y': 6,
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': 110,
        'min-zoomed-font-size': 8,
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
        'text-valign': 'bottom',
        'text-margin-y': 7,
        'text-wrap': 'wrap',
        'text-max-width': 170,
        'min-zoomed-font-size': 'data(minZoomFont)',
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
      selector: 'node[kind="control"]',
      style: {
        width: 24,
        height: 24,
        shape: 'ellipse',
        'background-color': '#171916',
        'border-width': 2,
        'border-color': '#e0a000',
        label: 'data(label)',
        color: '#ffffff',
        'font-size': 16,
        'font-weight': 700,
        'text-valign': 'center',
        'text-halign': 'center',
        'min-zoomed-font-size': 999,
        'z-index': 30,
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
  private container: HTMLElement

  private basePos = new Map<string, Vec>()
  private restPos = new Map<string, Vec>()
  private simPos = new Map<string, Vec>()
  private vel = new Map<string, Vec>()
  private layoutOffsets = new Map<string, Map<string, Vec>>() // layoutKey → (nodeId → Vec)
  private currentKey = ''
  private breathe = new Map<string, { amp: number; phase: number; freq: number }>()
  private adj = new Map<string, AdjEntry[]>()

  private overview = false
  private motionActive = false
  private dragging: string | null = null
  private phase: Phase = 'idle'
  private raf = 0
  private breatheTimer: number | null = null
  private lastPhys = 0
  private idleFrames = 0
  private physStart = 0
  private reducedMotion = false

  // Keyboard focus state.
  private focusables: string[] = []
  private focusIndex = -1

  private lastStyleKey = ''

  constructor(container: HTMLElement, cb: GraphCallbacks) {
    this.cb = cb
    this.container = container
    this.layoutOffsets = this.loadLayoutOffsets()
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.cy = cytoscape({
      container,
      elements: [],
      style: buildStyles(false, 8.2),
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
    if (kind === 'node') this.cb.onNodeClick(el.id())
    else if (kind === 'hub') this.cb.onHubClick(el.data('domainId'))
    else if (kind === 'control') this.cb.onControlClick(el.data('nodeId'))
  }

  private clearFocus() {
    this.cy.nodes('.kg-keyfocus').removeClass('kg-keyfocus')
    this.focusIndex = -1
  }

  // --- layout persistence + V2.6 migration ------------------------------
  private offsetsFromObj(obj: unknown): Map<string, Vec> {
    const src = (obj && (obj as { offsets?: unknown }).offsets) || obj
    const m = new Map<string, Vec>()
    for (const [k, v] of Object.entries((src as Record<string, unknown>) ?? {})) {
      const p = v as { x?: number; y?: number }
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) m.set(k, { x: p.x!, y: p.y! })
    }
    return m
  }

  private currentOffsets(): Map<string, Vec> {
    let m = this.layoutOffsets.get(this.currentKey)
    if (!m) {
      m = new Map()
      this.layoutOffsets.set(this.currentKey, m)
    }
    return m
  }

  private loadLayoutOffsets(): Map<string, Map<string, Vec>> {
    const store = new Map<string, Map<string, Vec>>()
    try {
      const raw = localStorage.getItem(LS_OFFSETS_V2)
      if (raw) {
        const obj = JSON.parse(raw)
        if (obj && obj.version === LAYOUT_VERSION && obj.layouts) {
          for (const [key, entries] of Object.entries(obj.layouts as Record<string, unknown>)) {
            store.set(key, this.offsetsFromObj(entries))
          }
        }
      }
    } catch {
      /* corrupt store → safe default */
    }
    return store
  }

  private persistLayoutOffsets() {
    const layouts: Record<string, Record<string, Vec>> = {}
    this.layoutOffsets.forEach((m, key) => {
      const entries: Record<string, Vec> = {}
      m.forEach((v, id) => {
        entries[id] = v
      })
      layouts[key] = entries
    })
    try {
      localStorage.setItem(LS_OFFSETS_V2, JSON.stringify({ version: LAYOUT_VERSION, layouts }))
    } catch {
      /* ignore quota errors */
    }
  }

  // --- events -------------------------------------------------------------
  private bindEvents() {
    const cy = this.cy
    cy.on('tap', 'node[kind="hub"]', (e) => this.cb.onHubClick(e.target.data('domainId')))
    cy.on('tap', 'node[kind="node"]', (e) => this.cb.onNodeClick(e.target.id()))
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
    const grabbable = 'node[kind="node"], node[kind="hub"]'
    cy.on('drag', grabbable, (e) => {
      const node = e.target
      const id = node.id()
      this.dragging = id
      const p = node.position()
      this.simPos.set(id, { x: p.x, y: p.y })
      this.wake()
    })
    cy.on('dragfree', grabbable, (e) => {
      const node = e.target
      const id = node.id()
      const p = node.position()
      const base = this.basePos.get(id)
      if (base) {
        this.currentOffsets().set(id, { x: p.x - base.x, y: p.y - base.y })
        this.restPos.set(id, { x: p.x, y: p.y })
        this.persistLayoutOffsets()
      }
      this.simPos.set(id, { x: p.x, y: p.y })
      this.vel.set(id, { x: 0, y: 0 })
      this.impulseNeighbors(id)
      this.dragging = null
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
    this.motionActive = true
    this.idleFrames = 0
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
      // continues via its own timer.
      this.persistSettled()
      this.phase = 'idle'
      this.raf = 0
      if (!this.reducedMotion) this.startBreathing()
      return
    }
    this.raf = requestAnimationFrame(this.frame)
  }

  // Save the settled positions as offsets relative to the structural base, so
  // a refresh/return restores the same layout without a visible re-settle.
  private persistSettled() {
    let changed = false
    const offs = this.currentOffsets()
    this.basePos.forEach((base, id) => {
      const p = this.simPos.get(id)
      if (!p) return
      const off = { x: +(p.x - base.x).toFixed(2), y: +(p.y - base.y).toFixed(2) }
      const cur = offs.get(id)
      if (!cur || Math.abs(cur.x - off.x) > 0.05 || Math.abs(cur.y - off.y) > 0.05) {
        offs.set(id, off)
        changed = true
      }
    })
    if (changed) this.persistLayoutOffsets()
  }

  // --- graph building -------------------------------------------------------
  setGraph(spec: GraphSpec, opts: GraphOptions) {
    const cy = this.cy
    const threshold = labelThreshold(spec.view)

    const styleKey = `${opts.dark}|${spec.view}`
    if (this.lastStyleKey !== styleKey) {
      cy.style(buildStyles(opts.dark, threshold))
      this.lastStyleKey = styleKey
    }

    this.overview = spec.view === 'universe'

    const structural = spec.layoutKey !== this.currentKey
    if (structural) {
      this.simPos.clear()
      this.vel.clear()
      this.dragging = null
      this.currentKey = spec.layoutKey
    }
    const offs = this.currentOffsets()

    const els: ElementDefinition[] = []
    const simIds = new Set<string>()
    const adj = new Map<string, AdjEntry[]>()

    for (const h of spec.hubs) {
      simIds.add(h.id)
      const base = { x: h.x, y: h.y }
      this.basePos.set(h.id, base)
      const off = offs.get(h.id) ?? { x: 0, y: 0 }
      const rest = { x: base.x + off.x, y: base.y + off.y }
      this.restPos.set(h.id, rest)
      if (!this.simPos.has(h.id)) {
        this.simPos.set(h.id, { ...rest })
        this.vel.set(h.id, { x: 0, y: 0 })
      }
      const unit = opts.language === 'en' ? 'notes' : '个节点'
      const pos = this.simPos.get(h.id) ?? rest
      els.push({
        group: 'nodes',
        data: {
          id: h.id,
          kind: 'hub',
          label: `${h.label}\n${h.count} ${unit}`,
          color: h.color,
          domainId: h.domainId,
        },
        position: { x: pos.x, y: pos.y },
      })
    }

    for (const n of spec.nodes) {
      simIds.add(n.id)
      const base = { x: n.x, y: n.y }
      this.basePos.set(n.id, base)
      const off = offs.get(n.id) ?? { x: 0, y: 0 }
      const rest = { x: base.x + off.x, y: base.y + off.y }
      this.restPos.set(n.id, rest)
      if (!this.simPos.has(n.id)) {
        this.simPos.set(n.id, { ...rest })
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
      const labelAlways = !!n.selected || (spec.view === 'local' && !!n.focused)
      const pos = this.simPos.get(n.id) ?? rest
      els.push({
        group: 'nodes',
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
          labelSize: n.selected ? 11.5 : 10,
          labelWeight: n.selected ? 700 : 600,
          labelColor: n.selected ? n.color : opts.dark ? '#f6f7f2' : '#202520',
          minZoomFont: labelAlways ? 1 : threshold,
        },
        position: { x: pos.x, y: pos.y },
      })
    }

    for (const c of spec.controls) {
      els.push({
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
      const lineStyle = e.kind === 'relation' ? 'dashed' : 'solid'
      const width = e.kind === 'hierarchy' ? 2 : e.kind === 'relation' ? 2 : 1.3
      let opacity = e.kind === 'spoke' ? 0.35 : 1
      if (spec.view !== 'local' && opts.focusMode && !e.incidentToSelected) opacity = 0.12
      if (!adj.has(e.source)) adj.set(e.source, [])
      if (!adj.has(e.target)) adj.set(e.target, [])
      adj.get(e.source)!.push({ other: e.target, kind: e.kind })
      adj.get(e.target)!.push({ other: e.source, kind: e.kind })
      els.push({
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
        },
      })
    }

    for (const key of [...this.simPos.keys()]) if (!simIds.has(key)) this.simPos.delete(key)
    for (const key of [...this.vel.keys()]) if (!simIds.has(key)) this.vel.delete(key)
    this.adj = adj

    cy.batch(() => {
      cy.elements().remove()
      cy.add(els)
    })

    try {
      cy.$('node[kind="control"]').ungrabify()
    } catch {
      /* ignore if unsupported */
    }

    cy.layout({ name: 'preset' }).run()

    if (structural && cy.elements().length) {
      cy.fit(undefined, 46)
    }

    // Rebuild keyboard focusables (insertion order: hubs, nodes, controls).
    this.focusables = cy.nodes().map((n) => n.id())
    this.focusIndex = -1
    this.cy.nodes('.kg-keyfocus').removeClass('kg-keyfocus')

    this.wake()
  }

  // --- physics --------------------------------------------------------------
  private physicsStep() {
    const ids: string[] = []
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      ids.push(n.id())
    })
    if (ids.length === 0) {
      this.motionActive = false
      return
    }
    const idSet = new Set(ids)
    const min = this.overview ? 52 : 66
    const ideal = this.overview ? 104 : 126
    const spokeIdeal = this.overview ? 104 : 48

    const forces = new Map<string, Vec>()
    ids.forEach((id) => forces.set(id, { x: 0, y: 0 }))

    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i]
        const b = ids[j]
        const pa = this.simPos.get(a)
        const pb = this.simPos.get(b)
        if (!pa || !pb) continue
        const dx = pa.x - pb.x
        const dy = pa.y - pb.y
        const dist = Math.sqrt(dx * dx + dy * dy + 1)
        const f = Math.min(REPULSION_MAX, Math.max(0, (min - dist) * REPULSION))
        forces.get(a)!.x += (dx / dist) * f
        forces.get(a)!.y += (dy / dist) * f
        forces.get(b)!.x -= (dx / dist) * f
        forces.get(b)!.y -= (dy / dist) * f
      }
    }

    for (const id of ids) {
      if (id === this.dragging) continue // dragged node is user-controlled
      const pos = this.simPos.get(id)
      if (!pos) continue
      const f = forces.get(id)!
      const rest = this.restPos.get(id) ?? pos
      f.x += (rest.x - pos.x) * GRAVITY
      f.y += (rest.y - pos.y) * GRAVITY

      const neighbors = this.adj.get(id) ?? []
      const springK = this.dragging ? SPRING * 5 : SPRING
      for (const { other, kind } of neighbors) {
        if (!idSet.has(other)) continue
        const q = this.simPos.get(other)
        if (!q) continue
        const dx = q.x - pos.x
        const dy = q.y - pos.y
        const d = Math.hypot(dx, dy) || 1
        const target = kind === 'spoke' ? spokeIdeal : ideal
        const pull = (d - target) * springK
        f.x += (dx / d) * pull
        f.y += (dy / d) * pull
      }

      let v = this.vel.get(id) ?? { x: 0, y: 0 }
      v.x = (v.x + f.x) * DAMPING
      v.y = (v.y + f.y) * DAMPING
      if (Math.abs(v.x) < 0.018) v.x = 0
      if (Math.abs(v.y) < 0.018) v.y = 0
      pos.x += Math.max(-VCLAMP, Math.min(VCLAMP, v.x))
      pos.y += Math.max(-VCLAMP, Math.min(VCLAMP, v.y))
      this.vel.set(id, v)
    }

    let moving = false
    this.vel.forEach((v) => {
      if (Math.abs(v.x) > 0.025 || Math.abs(v.y) > 0.025) moving = true
    })
    if (!moving) this.idleFrames++
    else this.idleFrames = 0
    if (this.idleFrames >= IDLE_MAX_FRAMES || performance.now() - this.physStart > IDLE_TIME_MS) {
      this.motionActive = false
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
          const screenAmp = BREATHE_SCREEN_AMP / zoom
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
      ctrl.position({ x: pp.x + size / 2 + 8, y: pp.y - size / 2 - 6 })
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

  zoomIn() {
    const cy = this.cy
    cy.zoom({
      level: Math.min(MAX_ZOOM, cy.zoom() + 0.15),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
  }
  zoomOut() {
    const cy = this.cy
    cy.zoom({
      level: Math.max(MIN_ZOOM, cy.zoom() - 0.15),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
  }
  zoomReset() {
    const cy = this.cy
    cy.zoom({
      level: 1,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    })
  }

  // --- layout restore / reset ---------------------------------------------
  private rebuildFromOffsets() {
    const offs = this.currentOffsets()
    this.simPos.clear()
    this.vel.clear()
    this.cy.nodes('[kind="node"], [kind="hub"]').forEach((n) => {
      const id = n.id()
      const base = this.basePos.get(id)
      if (!base) return
      const off = offs.get(id) ?? { x: 0, y: 0 }
      const rest = { x: base.x + off.x, y: base.y + off.y }
      this.restPos.set(id, rest)
      this.simPos.set(id, { ...rest })
      this.vel.set(id, { x: 0, y: 0 })
      n.position({ x: rest.x, y: rest.y })
    })
  }

  restoreLayout() {
    // Reload the saved offsets for the current layout, discarding unsaved edits.
    const fresh = this.loadLayoutOffsets()
    const snapshot = fresh.get(this.currentKey) ?? new Map()
    this.layoutOffsets.set(this.currentKey, new Map(snapshot))
    this.rebuildFromOffsets()
    this.wake()
  }

  resetLayout() {
    // Clear the current layout's manual offsets only; keep the default algorithm.
    this.layoutOffsets.set(this.currentKey, new Map())
    this.persistLayoutOffsets()
    this.rebuildFromOffsets()
    if (this.cy.elements().length) this.cy.fit(undefined, 46)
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
    this.ro?.disconnect()
    this.ro = null
    this.cy.destroy()
  }
}
