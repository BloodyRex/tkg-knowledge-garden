import { create } from 'zustand'
import { api } from './api'
import { getVisibleNodes } from './graph/graphEngine'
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
  editingId: string | null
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
  bumpAiConfig: () => void
  openCapture: (nodeId?: string) => void
  closeCapture: () => void
  toggleTheme: () => void
  toggleLanguage: () => void
  toggleFavorite: (id: string) => void
  showToast: (msg: string) => void
  reconcileSelection: () => void
  handleEdgeClick: (sourceId: string, targetId: string, kind: 'relation' | 'hierarchy') => void
  refresh: () => Promise<void>
  createNode: (data: Partial<KnowledgeNode>) => Promise<void>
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
  editingId: null,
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
  select: (id) => set({ selectedId: id, drawerOpen: true, queueOpen: false }),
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
  bumpAiConfig: () => set((s) => ({ aiVersion: s.aiVersion + 1 })),
  openCapture: (nodeId) => set({ captureOpen: true, editingId: nodeId ?? null }),
  closeCapture: () => set({ captureOpen: false, editingId: null }),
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

  createNode: async (data) => {
    const node = await api.createNode(data)
    set({ nodes: [...get().nodes, node], selectedId: node.id, drawerOpen: true })
    get().showToast(`已保存「${node.title}」至知识花园`)
  },
  updateNode: async (id, data) => {
    const node = await api.updateNode(id, data)
    set({ nodes: get().nodes.map((n) => (n.id === id ? node : n)) })
    get().showToast(`已更新「${node.title}」`)
  },
  deleteNode: async (id) => {
    await api.deleteNode(id)
    const nodes = get()
      .nodes.filter((n) => n.id !== id)
      .map((n) => ({
        ...n,
        parentId: n.parentId === id ? null : n.parentId,
        relations: n.relations.filter((r) => r !== id),
      }))
    set({ nodes, drawerOpen: false })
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
