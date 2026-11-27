import type { Domain, KnowledgeNode, QueueItem } from './types'

const BASE = '/api'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    headers: options?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const data = await res.json()
      detail = data.detail ?? detail
    } catch {
      /* ignore */
    }
    throw new Error(detail)
  }
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

export interface ExportData {
  app: string
  version: number
  exported_at: string
  domains: Domain[]
  nodes: KnowledgeNode[]
  queue: QueueItem[]
}

// --- AI 辅助（Phase 4）：只返回建议与草稿，不写库 -------------------------
export interface AIStatusInfo {
  enabled: boolean
  configured: boolean
  provider: string
  model: string
  base_url_host: string
  message: string
}

export interface AISuggestionOption {
  id: string
  title: string
  domainId: string
  reason: string
}

export interface AISettingsView {
  enabled: boolean
  configured: boolean
  provider: string
  base_url: string
  model: string
  has_api_key: boolean
  api_key_hint: string
  timeout_s: number
  max_output_tokens: number
  max_context_chars: number
  source: 'file' | 'env' | 'none'
  providers: { id: string; label: string; base_url: string; model: string }[]
}

export interface FillRelation {
  id: string
  title: string
  domainId: string
  reason: string
}

export interface FillResult {
  filled: string[]
  domainId: string | null
  domainLabel: string | null
  parentId: string | null
  parentTitle: string | null
  relations: FillRelation[]
  tags: string[]
  englishName: string
  summary: string
  why: string
  warnings: string[]
  provider: string
  model: string
}

export interface PathsView {
  dataDir: string
  knowledgeDir: string
  backupDir: string
  nodes: number
  backups: number
  writable: boolean
  source: string
  userConfig: string
}

export interface TransferResult {
  ok: boolean
  target: string
  copied: number
  skipped: number
  backup: string
  message: string
}

export interface AIModelInfo {
  id: string
  name: string
  context: number | null
  free: boolean
}

export interface AIModelsView {
  provider: string
  current: string
  count: number
  models: AIModelInfo[]
}

export interface AITestResult {
  ok: boolean
  provider: string
  model: string
  latency_ms: number
  message: string
  code: string
}

export interface PlacementSuggestion {
  domainId: string | null
  domainLabel: string | null
  domainReason: string
  parentId: string | null
  parentTitle: string | null
  parentReason: string
  alternatives: AISuggestionOption[]
  relations: AISuggestionOption[]
  directions: string[]
  uncertainty: string[]
  warnings: string[]
  provider: string
  model: string
}

export interface ExpansionItem {
  title: string
  englishName: string
  domainId: string
  domainLabel: string
  parentId: string | null
  parentTitle: string | null
  reason: string
  summary: string
  tags: string[]
}

export interface ExpansionResult {
  seedId: string
  seedTitle: string
  items: ExpansionItem[]
  warnings: string[]
  provider: string
  model: string
}

export interface ExpansionApplyResult {
  seed: KnowledgeNode
  created: KnowledgeNode[]
}

export interface DescriptionDraft {
  operation: 'generate' | 'expand' | 'refine'
  summary: string
  content: string
  notes: string[]
  warnings: string[]
  provider: string
  model: string
}

export const api = {
  domains: () => request<Domain[]>('/domains'),
  nodes: () => request<KnowledgeNode[]>('/nodes'),
  queue: () => request<QueueItem[]>('/queue'),

  createNode: (data: Partial<KnowledgeNode>) =>
    request<KnowledgeNode>('/knowledge', { method: 'POST', body: JSON.stringify(data) }),
  updateNode: (id: string, data: Partial<KnowledgeNode>) =>
    request<KnowledgeNode>(`/knowledge/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteNode: (id: string) =>
    request<void>(`/knowledge/${id}`, { method: 'DELETE' }),

  addQueue: (data: Partial<QueueItem>) =>
    request<QueueItem>('/queue', { method: 'POST', body: JSON.stringify(data) }),
  approveQueue: (id: string) =>
    request<KnowledgeNode>(`/queue/${id}/approve`, { method: 'POST' }),
  rejectQueue: (id: string) =>
    request<void>(`/queue/${id}/reject`, { method: 'POST' }),

  reset: () => request<void>('/system/reset', { method: 'POST' }),

  exportData: () => request<ExportData>('/export'),
  importData: (data: ExportData) =>
    request<{ imported: number }>('/import', { method: 'POST', body: JSON.stringify(data) }),
  backup: () => request<{ name: string }>('/backup', { method: 'POST' }),
  backups: () => request<{ backups: string[] }>('/backups'),
  restore: (name: string) =>
    request<{ restored: boolean; nodes: number }>(
      `/backups/${encodeURIComponent(name)}/restore`,
      { method: 'POST' },
    ),

  // --- AI 辅助 --------------------------------------------------------------
  aiStatus: () => request<AIStatusInfo>('/ai/status'),
  aiSettings: () => request<AISettingsView>('/ai/settings'),
  aiSaveSettings: (data: {
    enabled?: boolean
    provider?: string
    base_url?: string
    model?: string
    api_key?: string
    clear_api_key?: boolean
    timeout_s?: number
    max_output_tokens?: number
  }) => request<AISettingsView>('/ai/settings', { method: 'PUT', body: JSON.stringify(data) }),
  paths: () => request<PathsView>('/system/paths'),
  setPaths: (dataDir: string) =>
    request<PathsView>('/system/paths', { method: 'PUT', body: JSON.stringify({ dataDir }) }),
  exportLibrary: (path: string) =>
    request<TransferResult>('/system/export', { method: 'POST', body: JSON.stringify({ path }) }),
  importLibrary: (path: string) =>
    request<TransferResult>('/system/import', { method: 'POST', body: JSON.stringify({ path }) }),
  aiModels: () => request<AIModelsView>('/ai/models'),
  aiFill: (data: {
    name: string
    englishName?: string
    description?: string
    domainId?: string | null
    parentId?: string | null
    tags?: string[]
    fields: string[]
  }) => request<FillResult>('/ai/fill', { method: 'POST', body: JSON.stringify(data) }),
  aiTest: (data?: {
    enabled?: boolean
    provider?: string
    base_url?: string
    model?: string
    api_key?: string
    timeout_s?: number
  }) => request<AITestResult>('/ai/test', { method: 'POST', body: JSON.stringify(data ?? {}) }),
  aiPlacement: (data: { name: string; englishName: string; description: string; domainId?: string | null }) =>
    request<PlacementSuggestion>('/ai/placement', { method: 'POST', body: JSON.stringify(data) }),
  aiDescribe: (data: {
    operation: 'generate' | 'expand' | 'refine'
    name: string
    englishName: string
    domainId?: string | null
    existingContent: string
    tags: string[]
  }) => request<DescriptionDraft>('/ai/describe', { method: 'POST', body: JSON.stringify(data) }),
  aiExpand: (data: { nodeId: string; count?: number; excludeTitles?: string[] }) =>
    request<ExpansionResult>('/ai/expand', { method: 'POST', body: JSON.stringify(data) }),
  setRelation: (data: {
    sourceId: string
    targetId: string
    linked: boolean
    style?: 'solid' | 'dashed'
  }) => request<{ a: KnowledgeNode; b: KnowledgeNode }>('/knowledge/relation', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  applyExpansion: (data: {
    seedId: string
    items: {
      title: string
      englishName: string
      domainId: string
      parentId: string | null
      reason: string
      summary: string
      tags: string[]
    }[]
  }) => request<ExpansionApplyResult>('/knowledge/expand', { method: 'POST', body: JSON.stringify(data) }),
}
