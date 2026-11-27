// Shared data & graph DTO types (backend contract + rendering contract).

export interface Domain {
  id: string
  label: string
  color: string
}

export interface KnowledgeNode {
  id: string
  title: string
  englishName: string
  domainId: string
  parentId: string | null
  stage: string
  tags: string[]
  relations: string[]
  content: string
  /** 用户自己的研究笔记（Markdown：编号列表、链接、引用等） */
  notes: string
  /** 手动指定的连线样式：{ 对端节点 id: 'solid' | 'dashed' } */
  linkStyles: Record<string, string>
}

export type QueueKind = 'proposal' | 'inbox'

export interface QueueItem {
  id: string
  kind: QueueKind
  title: string
  englishName: string
  domainId: string
  tags: string[]
  relations: string[]
  content: string
  reason: string
}

export type ViewMode = 'tree' | 'local' // universe = domain==='all' && mode==='tree'
export type ViewKind = 'graph' | 'list' | 'favorites'
export type Language = 'zh' | 'en'
export type Theme = 'light' | 'dark'

// --- Graph DTOs (business layer output; Cytoscape never leaks here) ---

export interface GraphNodeDTO {
  id: string
  label: string
  domainId: string
  color: string
  isRoot: boolean
  hasChildren: boolean
  stage: string
  x: number
  y: number
  size: number // diameter in px
  depth: number // distance from the hierarchy root (0 = no parent); drives tier + spacing
  hop?: number // local-network depth: 0 = focus, 1 = first ring, 2 = second ring
  selected?: boolean
  focused?: boolean // true when in the selected node's immediate neighborhood (for focus mode)
  labelSide?: 'top' | 'bottom' | 'left' | 'right' // outward side of the dot the label is anchored
}

export interface HubDTO {
  id: string // 'hub:{domainId}'
  domainId: string
  label: string
  color: string
  x: number
  y: number
  count: number
}

export interface CollapseControlDTO {
  id: string // 'ctl:{nodeId}'
  nodeId: string
  collapsed: boolean
  x: number
  y: number
}

export interface GraphEdgeDTO {
  id: string
  source: string
  target: string
  kind: 'hierarchy' | 'relation' | 'spoke'
  color: string
  crossDomain: boolean
  incidentToSelected?: boolean
  level: number // distance from the cluster centre (0 = hub ring); drives line weight
  lineStyle?: 'solid' | 'dashed' // manual override; default follows the edge kind
  /** 用户手动建立的连接：不参与自动降噪与缩放淡出 */
  manual?: boolean
}

export interface GraphSpec {
  view: 'universe' | 'tree' | 'local'
  layoutKey: string // unique layout identity (universe:all / tree:{domain} / local:{domain}:{selectedId}:{depth})
  hubs: HubDTO[]
  nodes: GraphNodeDTO[]
  controls: CollapseControlDTO[]
  edges: GraphEdgeDTO[]
}
