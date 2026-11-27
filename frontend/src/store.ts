import { create } from 'zustand'
import { api } from './api'
import { getVisibleNodes } from './graph/graphEngine'
import { hasSeenOnboarding, saveOnboarding, type OnboardingResult } from './onboarding/storage'
import type {
  Domain,
  KnowledgeNode,
  QueueItem,
  ViewMode,
  ViewKind,
  Language,
  Theme,
} from './types'

const LS = {
  favorites: 'kg_favorites',
  theme: 'kg_theme',
}

function loadSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return new Set()
    const v = JSON.parse(raw)
    return new Set(Array.isArray(v) ? v : [])
  } catch {
    return new Set()
  }
}

function saveSet(key: string, s: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(s)))
  } catch {
    /* ignore */
  }
}

function loadTheme(): Theme {
  const saved = localStorage.getItem(LS.theme)
  if (saved === 'dark' || saved === 'light') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark')
}

export interface CapturePreset {
  domainId?: string
  parentId?: string | null
  /** 保存新节点后，把这个已有节点挂到新节点下面（新增父级 / 插入中间父级） */
  reparentId?: string | null
  /** 预填的关联节点（新增父级/中间父级/同级时通常就是触发右键的节点） */
  relations?: string[]
  hint?: string
}

export interface ExpansionDraft {
  title: string
  englishName: string
  domainId: string
  parentId: string | null
  reason: string
  summary: string
  tags: string[]
}

interface AppState {
  // data
  domains: Domain[]
  nodes: KnowledgeNode[]
  queue: QueueItem[]
  loaded: boolean
  error: string | null

  // ui state
  domain: string
  mode: ViewMode
  view: ViewKind
  networkDepth: 1 | 2
  collapsed: Set<string>
  selectedId: string | null
  tag: string
  query: string
  showCrossDomain: boolean
  focusMode: boolean
  drawerOpen: boolean
  queueOpen: boolean
  captureOpen: boolean
  aiOpen: boolean
  aiVersion: number
  settingsOpen: boolean
  onboardingOpen: boolean
  onboardingStep: 'welcome' | 'discover' | 'edges' | 'create' | 'created'
  onboardingCapture: boolean
  onboardingAutoFill: boolean
  onboardingCreatedId: string | null
  onboardingCreatedCount: number
  editingId: string | null
  capturePreset: CapturePreset | null
  expandSeedId: string | null
  theme: Theme
  language: Language
  favorites: Set<string>
  toast: string | null

  // actions
  init: () => Promise<void>
  setDomain: (d: string) => void
  setMode: (m: ViewMode) => void
  setView: (v: ViewKind) => void
  setNetworkDepth: (d: 1 | 2) => void
  toggleCollapse: (id: string) => void
  select: (id: string) => void
  deselect: () => void
  setTag: (t: string) => void
  setQuery: (q: string) => void
  toggleCrossDomain: () => void
  toggleFocus: () => void
  setDrawerOpen: (b: boolean) => void
  setQueueOpen: (b: boolean) => void
  setAiOpen: (b: boolean) => void
  setSettingsOpen: (b: boolean) => void
  openOnboarding: () => void
  openOnboardingCapture: (autoFill?: boolean) => void
  setOnboardingStep: (step: 'welcome' | 'discover' | 'edges' | 'create' | 'created') => void
  finishOnboarding: (result: OnboardingResult) => void
  bumpAiConfig: () => void
  openExpand: (id: string) => void
  closeExpand: () => void
  applyExpansion: (seedId: string, items: ExpansionDraft[]) => Promise<void>
  openCapture: (nodeId?: string, preset?: CapturePreset) => void
  closeCapture: () => void
  focusNode: (id: string) => void
  linkNodes: (a: string, b: string) => Promise<void>
  unlinkNodes: (a: string, b: string) => Promise<void>
  setEdgeStyle: (sourceId: string, targetId: string, kind: 'relation' | 'hierarchy', style: 'solid' | 'dashed') => Promise<void>
  removeParentLink: (childId: string) => Promise<void>
  toggleTheme: () => void
  toggleLanguage: () => void
  toggleFavorite: (id: string) => void
  showToast: (msg: string) => void
  reconcileSelection: () => void
  handleEdgeClick: (sourceId: string, targetId: string, kind: 'relation' | 'hierarchy') => void
  refresh: () => Promise<void>
  createNode: (data: Partial<KnowledgeNode>, opts?: { reparentId?: string | null }) => Promise<void>
  updateNode: (id: string, data: Partial<KnowledgeNode>) => Promise<void>
  deleteNode: (id: string) => Promise<void>
  addQueueItem: (data: Partial<QueueItem>) => Promise<void>
  approveQueueItem: (id: string) => Promise<void>
  rejectQueueItem: (id: string) => Promise<void>
  resetDemo: () => Promise<void>
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

export const useStore = create<AppState>((set, get) => ({
  domains: [],
  nodes: [],
  queue: [],
  loaded: false,
  error: null,

  domain: 'all',
  mode: 'tree',
  view: 'graph',
  networkDepth: 1,
  collapsed: new Set<string>(),
  selectedId: null,
  tag: '',
  query: '',
  showCrossDomain: false,
  focusMode: false,
  drawerOpen: false,
  queueOpen: false,
  captureOpen: false,
  aiOpen: false,
  aiVersion: 0,
  settingsOpen: false,
  // 首次使用（或新版引导首次出现）时自动打开；只读 kg_onboarding_version。
  onboardingOpen: !hasSeenOnboarding(),
  onboardingStep: 'welcome',
  onboardingCapture: false,
  onboardingAutoFill: false,
  onboardingCreatedId: null,
  onboardingCreatedCount: 0,
  editingId: null,
  capturePreset: null,
  expandSeedId: null,
  theme: loadTheme(),
  language: 'zh',
  favorites: loadSet(LS.favorites),
  toast: null,

  init: async () => {
    applyTheme(get().theme)
    try {
      const [domains, nodes, queue] = await Promise.all([api.domains(), api.nodes(), api.queue()])
      set({ domains, nodes, queue, loaded: true, selectedId: null })
    } catch (e) {
      set({ error: (e as Error).message, loaded: true })
    }
  },

  setDomain: (d) => {
    set({ domain: d, mode: 'tree', view: 'graph', collapsed: new Set() })
    get().reconcileSelection()
  },
  setMode: (m) => {
    set({ mode: m })
    get().reconcileSelection()
  },
  setView: (v) => set({ view: v, drawerOpen: false }),
  setNetworkDepth: (d) => set({ networkDepth: d }),
  toggleCollapse: (id) => {
    const next = new Set(get().collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    set({ collapsed: next })
    get().reconcileSelection()
  },
  select: (id) => {
    const wasSearching = get().query.trim().length > 0
    const inLocal = get().mode === 'local'
    const node = get().nodes.find((n) => n.id === id)
    set({
      selectedId: id,
      drawerOpen: true,
      queueOpen: false,
      // 搜索出来的节点：直接进入以它为中心的局部网络。
      // 局部网络始终落在该词条所属领域，避免“全部领域 + 局部网络”出现跨领域毛线团。
      ...(wasSearching
        ? {
            mode: 'local' as const,
            networkDepth: 1 as const,
            focusMode: false,
            view: 'graph' as const,
            query: '',
            domain: node?.domainId ?? get().domain,
          }
        : inLocal && node
          ? { domain: node.domainId }
          : {}),
    })
  },
  deselect: () => set({ selectedId: null, drawerOpen: false }),
  setTag: (t) => {
    set({ tag: t })
    get().reconcileSelection()
  },
  setQuery: (q) => {
    set({ query: q })
    get().reconcileSelection()
  },
  toggleCrossDomain: () => set({ showCrossDomain: !get().showCrossDomain }),
  toggleFocus: () => set({ focusMode: !get().focusMode }),
  setDrawerOpen: (b) => set({ drawerOpen: b }),
  setQueueOpen: (b) => set({ queueOpen: b }),
  setAiOpen: (b) => set({ aiOpen: b }),
  setSettingsOpen: (b) => set({ settingsOpen: b }),

  openOnboarding: () =>
    set({
      onboardingOpen: true,
      onboardingStep: 'welcome',
      onboardingCapture: false,
      onboardingAutoFill: false,
      onboardingCreatedId: null,
      onboardingCreatedCount: 0,
      drawerOpen: false,
      queueOpen: false,
      captureOpen: false,
      settingsOpen: false,
      aiOpen: false,
      expandSeedId: null,
    }),

  // 从引导进入真实创建：用现有 AddEditModal，不另做一套表单。
  openOnboardingCapture: (autoFill = true) =>
    set({
      onboardingOpen: false,
      onboardingCapture: true,
      onboardingAutoFill: autoFill,
      onboardingStep: 'create',
      onboardingCreatedId: null,
      captureOpen: true,
      editingId: null,
      capturePreset: autoFill ? { domainId: 'life-practice' } : null,
      drawerOpen: false,
      queueOpen: false,
      settingsOpen: false,
      aiOpen: false,
      expandSeedId: null,
    }),

  setOnboardingStep: (step) => set({ onboardingStep: step }),

  finishOnboarding: (result) => {
    saveOnboarding(result)
    set({
      onboardingOpen: false,
      onboardingStep: 'welcome',
      onboardingCapture: false,
      onboardingAutoFill: false,
      onboardingCreatedId: null,
      onboardingCreatedCount: 0,
    })
  },
  bumpAiConfig: () => set((s) => ({ aiVersion: s.aiVersion + 1 })),
  openExpand: (id) => set({ expandSeedId: id }),
  closeExpand: () => set({ expandSeedId: null }),
  applyExpansion: async (seedId, items) => {
    const res = await api.applyExpansion({
      seedId,
      items: items.map((it) => ({
        title: it.title,
        englishName: it.englishName,
        domainId: it.domainId,
        parentId: it.parentId,
        reason: it.reason,
        summary: it.summary,
        tags: it.tags,
      })),
    })
    const nodes = get()
      .nodes.map((n) => (n.id === seedId ? res.seed : n))
      .concat(res.created)
    set({
      nodes,
      selectedId: seedId,
      drawerOpen: true,
      mode: 'local',
      networkDepth: 1,
      focusMode: false,
      view: 'graph',
      domain: res.seed.domainId,
    })
    get().showToast(`已扩展 ${res.created.length} 个关联词条`)
  },
  openCapture: (nodeId, preset) =>
    set({
      captureOpen: true,
      editingId: nodeId ?? null,
      capturePreset: preset ?? null,
      onboardingCapture: false,
      onboardingAutoFill: false,
    }),
  closeCapture: () => {
    const backToOnboarding = get().onboardingCapture
    set({
      captureOpen: false,
      editingId: null,
      capturePreset: null,
      onboardingCapture: false,
      onboardingAutoFill: false,
      ...(backToOnboarding
        ? { onboardingOpen: true, onboardingStep: 'create' as const }
        : {}),
    })
  },
  focusNode: (id) => {
    const node = get().nodes.find((n) => n.id === id)
    set({
      selectedId: id,
      drawerOpen: false,
      mode: 'local',
      networkDepth: 1,
      focusMode: false,
      view: 'graph',
      query: '',
      tag: '',
      queueOpen: false,
      collapsed: new Set(),
      // 局部网络只看当前词条所在的领域
      domain: node?.domainId ?? get().domain,
    })
  },
  linkNodes: async (a, b) => {
    if (!a || !b || a === b) return
    const aNode = get().nodes.find((n) => n.id === a)
    const bNode = get().nodes.find((n) => n.id === b)
    // 父子之间已经有层级实线，再叠一条关系线不可见；直接说明，避免“点了没反应”。
    if (aNode?.parentId === b || bNode?.parentId === a) {
      get().showToast('两者已有层级连线（实线），无需重复连接')
      return
    }
    // 先乐观更新：连线要在点击那一刻就出现，不能等一个网络往返。
    const before = get().nodes
    const optimistic = before.map((n) => {
      if (n.id !== a && n.id !== b) return n
      const peer = n.id === a ? b : a
      return {
        ...n,
        relations: n.relations.includes(peer) ? n.relations : [...n.relations, peer],
        linkStyles: { ...(n.linkStyles || {}), [peer]: 'solid' },
      }
    })
    set({ nodes: optimistic })
    try {
      const res = await api.setRelation({ sourceId: a, targetId: b, linked: true, style: 'solid' })
      set({
        nodes: get().nodes.map((n) => (n.id === res.a.id ? res.a : n.id === res.b.id ? res.b : n)),
      })
      get().showToast(`已用实线连接「${res.a.title}」↔「${res.b.title}」`)
    } catch (e) {
      set({ nodes: before })
      throw e
    }
  },
  unlinkNodes: async (a, b) => {
    const res = await api.setRelation({ sourceId: a, targetId: b, linked: false })
    set({
      nodes: get().nodes.map((n) => (n.id === res.a.id ? res.a : n.id === res.b.id ? res.b : n)),
    })
    get().showToast('已删除这条关联连线')
  },
  setEdgeStyle: async (sourceId, targetId, kind, style) => {
    if (kind === 'relation') {
      const res = await api.setRelation({ sourceId, targetId, linked: true, style })
      set({
        nodes: get().nodes.map((n) => (n.id === res.a.id ? res.a : n.id === res.b.id ? res.b : n)),
      })
      get().showToast(style === 'solid' ? '已改为实线' : '已改为虚线')
      return
    }
    // 层级边（父 → 子）：线型覆盖记在子节点上
    const child = get().nodes.find((n) => n.id === targetId)
    if (!child) return
    const next = { ...(child.linkStyles || {}) }
    if (style === 'solid') delete next[sourceId]
    else next[sourceId] = style
    await get().updateNode(targetId, { linkStyles: next })
    get().showToast(style === 'solid' ? '已改为实线' : '已改为虚线')
  },
  removeParentLink: async (childId) => {
    await get().updateNode(childId, { parentId: null })
    get().showToast('已删除层级连线，子节点提升为根节点')
  },
  toggleTheme: () => {
    const theme = get().theme === 'dark' ? 'light' : 'dark'
    applyTheme(theme)
    localStorage.setItem(LS.theme, theme)
    set({ theme })
  },
  toggleLanguage: () => set({ language: get().language === 'zh' ? 'en' : 'zh' }),
  toggleFavorite: (id) => {
    const next = new Set(get().favorites)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    saveSet(LS.favorites, next)
    set({ favorites: next })
  },
  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer)
    set({ toast: msg })
    toastTimer = setTimeout(() => set({ toast: null }), 2600)
  },

  // If the selected node is hidden (collapse/search/tag/domain), fall back to
  // the nearest visible ancestor, else clear the selection. Never force-show
  // a hidden/collapsed node back into the graph.
  reconcileSelection: () => {
    const s = get()
    if (!s.selectedId) return
    const st = {
      domain: s.domain,
      mode: s.mode,
      networkDepth: s.networkDepth,
      collapsed: s.collapsed,
      selectedId: s.selectedId,
      tag: s.tag,
      query: s.query,
      showCrossDomain: s.showCrossDomain,
    }
    const visible = getVisibleNodes(s.nodes, st)
    if (visible.some((n) => n.id === s.selectedId)) return
    let cur = s.nodes.find((n) => n.id === s.selectedId) ?? null
    while (cur && cur.parentId) {
      const parent = s.nodes.find((n) => n.id === cur!.parentId) ?? null
      if (parent && visible.some((n) => n.id === parent.id)) {
        set({ selectedId: parent.id, drawerOpen: false })
        return
      }
      cur = parent
    }
    set({ selectedId: null, drawerOpen: false })
  },

  handleEdgeClick: (sourceId, targetId, kind) => {
    const { nodes } = get()
    const s = nodes.find((n) => n.id === sourceId)
    const t = nodes.find((n) => n.id === targetId)
    const sl = s?.title ?? sourceId
    const tl = t?.title ?? targetId
    set({ selectedId: sourceId, drawerOpen: true, queueOpen: false })
    get().showToast(kind === 'relation' ? `关联：${sl} ↔ ${tl}` : `层级：${sl} → ${tl}`)
  },

  // Re-fetch nodes + queue from the backend (used after import/restore).
  refresh: async () => {
    const [nodes, queue] = await Promise.all([api.nodes(), api.queue()])
    set({ nodes, queue })
    get().reconcileSelection()
  },

  createNode: async (data, opts) => {
    const fromOnboarding = get().onboardingCapture
    const node = await api.createNode(data)
    let nodes = [...get().nodes, node]
    // 新增父级 / 插入中间父级：新节点先创建，再把原节点挂到它下面。
    // 第二步失败则回滚新节点，避免留下一个孤立的空父级。
    if (opts?.reparentId) {
      try {
        const moved = await api.updateNode(opts.reparentId, { parentId: node.id })
        nodes = nodes.map((n) => (n.id === moved.id ? moved : n))
      } catch (e) {
        try {
          await api.deleteNode(node.id)
        } catch {
          /* 回滚失败时后端刷新会纠正 */
        }
        throw e
      }
    }
    set({
      nodes,
      selectedId: node.id,
      // 引导创建时先不给抽屉，让成功页背后的图谱直接看到新节点
      drawerOpen: !fromOnboarding,
      // 引导创建：回到所属领域的分类树，让用户看到新节点与既有知识并存；
      // 普通新增仍进入以它为中心的局部网络。
      mode: fromOnboarding ? 'tree' : 'local',
      networkDepth: 1,
      focusMode: false,
      view: 'graph',
      query: '',
      tag: '',
      domain: node.domainId,
      ...(fromOnboarding
        ? {
            onboardingOpen: true,
            onboardingStep: 'created' as const,
            onboardingCreatedId: node.id,
            onboardingCreatedCount: get().onboardingCreatedCount + 1,
            onboardingCapture: false,
            onboardingAutoFill: false,
          }
        : {}),
    })
    if (fromOnboarding) saveOnboarding('completed')
    get().showToast(`已保存「${node.title}」至知识花园`)
  },
  updateNode: async (id, data) => {
    const node = await api.updateNode(id, data)
    set({ nodes: get().nodes.map((n) => (n.id === id ? node : n)) })
    get().showToast(`已更新「${node.title}」`)
  },
  deleteNode: async (id) => {
    const deleted = get().nodes.find((n) => n.id === id)
    const fallback = deleted?.parentId ?? null
    await api.deleteNode(id)
    const nodes = get()
      .nodes.filter((n) => n.id !== id)
      .map((n) => {
        const nextStyles = { ...(n.linkStyles || {}) }
        delete nextStyles[id]
        return {
          ...n,
          parentId: n.parentId === id ? fallback : n.parentId,
          relations: n.relations.filter((r) => r !== id),
          linkStyles: nextStyles,
        }
      })
    set({
      nodes,
      selectedId: get().selectedId === id ? fallback : get().selectedId,
      drawerOpen: false,
      expandSeedId: get().expandSeedId === id ? null : get().expandSeedId,
    })
    get().showToast('已移除词条')
  },
  addQueueItem: async (data) => {
    const item = await api.addQueue(data)
    set({ queue: [item, ...get().queue], queueOpen: true, drawerOpen: false })
    get().showToast(`已暂存「${item.title}」至收集箱`)
  },
  approveQueueItem: async (id) => {
    const node = await api.approveQueue(id)
    set({
      nodes: [...get().nodes, node],
      queue: get().queue.filter((q) => q.id !== id),
      selectedId: node.id,
      drawerOpen: true,
      queueOpen: false,
      mode: 'local',
      networkDepth: 1,
      focusMode: false,
      view: 'graph',
      domain: node.domainId,
    })
    get().showToast(`「${node.title}」已通过审核并写入图谱`)
  },
  rejectQueueItem: async (id) => {
    await api.rejectQueue(id)
    set({ queue: get().queue.filter((q) => q.id !== id) })
    get().showToast('已驳回，未写入正式知识库')
  },
  resetDemo: async () => {
    await api.reset()
    const [nodes, queue] = await Promise.all([api.nodes(), api.queue()])
    set({
      nodes,
      queue,
      domain: 'all',
      mode: 'tree',
      view: 'graph',
      collapsed: new Set(),
      tag: '',
      query: '',
      selectedId: null,
      drawerOpen: false,
      queueOpen: false,
    })
    get().showToast('已恢复初始示例知识花园')
  },
}))
