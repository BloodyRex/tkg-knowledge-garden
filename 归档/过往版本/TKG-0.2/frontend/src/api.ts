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
}
