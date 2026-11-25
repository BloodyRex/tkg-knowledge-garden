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
}
