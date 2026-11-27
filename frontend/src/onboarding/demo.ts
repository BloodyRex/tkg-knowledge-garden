/**
 * 首次引导专用的示例图谱。
 *
 * 这些数据只存在于前端内存中，不经过 Repository，也不会写入 Markdown 知识库。
 * 退出引导时整个组件卸载，示例节点与选中状态一起消失。
 */

export type DemoTone = 'green' | 'red' | 'ochre' | 'violet'

export interface DemoNode {
  id: string
  label: string
  labelEn: string
  kind: string
  kindEn: string
  description: string
  descriptionEn: string
  x: number
  y: number
  tone: DemoTone
}

export interface DemoEdge {
  source: string
  target: string
  label: string
  labelEn: string
  /** 用户在示例图里用 Ctrl 手动连出的线 */
  extra?: boolean
  /** 手动线的线型；默认实线 */
  style?: 'solid' | 'dashed'
}

export const DEMO_NODES: DemoNode[] = [
  {
    id: 'water',
    label: '水',
    labelEn: 'Water',
    kind: '物质',
    kindEn: 'Matter',
    description: '一切生命都离不开的分子。它在海洋、天空和陆地之间不断变换形态，把地球上的生命连成一张网。',
    descriptionEn:
      'The molecule every living thing depends on. It changes form between ocean, sky and land, linking life on Earth into one network.',
    x: 142,
    y: 266,
    tone: 'green',
  },
  {
    id: 'water-cycle',
    label: '水循环',
    labelEn: 'Water cycle',
    kind: '过程',
    kindEn: 'Process',
    description: '水在海洋、大气和陆地之间持续循环。蒸发、凝结、降水与径流共同维持着这套系统。',
    descriptionEn:
      'Water circulates between ocean, atmosphere and land. Evaporation, condensation, precipitation and runoff keep the system running.',
    x: 386,
    y: 142,
    tone: 'red',
  },
  {
    id: 'evaporation',
    label: '蒸发',
    labelEn: 'Evaporation',
    kind: '相变',
    kindEn: 'Phase change',
    description: '液态水获得足够能量后变成水蒸气，升入大气。它是水循环里最基础的“向上”动作。',
    descriptionEn:
      'Liquid water gains enough energy to become vapour and rises into the atmosphere — the basic upward move of the water cycle.',
    x: 636,
    y: 266,
    tone: 'ochre',
  },
  {
    id: 'heat',
    label: '热量',
    labelEn: 'Heat',
    kind: '能量',
    kindEn: 'Energy',
    description: '能量从高温处流向低温处。太阳带来的热量，是驱动蒸发与水循环的根本动力。',
    descriptionEn:
      'Energy flows from hotter to cooler places. Heat from the sun is the underlying force that drives evaporation and the water cycle.',
    x: 386,
    y: 402,
    tone: 'violet',
  },
]

export const DEMO_EDGES: DemoEdge[] = [
  { source: 'water', target: 'water-cycle', label: '参与', labelEn: 'joins' },
  { source: 'water-cycle', target: 'evaporation', label: '包含', labelEn: 'includes' },
  { source: 'evaporation', target: 'heat', label: '需要', labelEn: 'needs' },
]

export const DEMO_NEIGHBORS: Record<string, string[]> = DEMO_NODES.reduce(
  (acc, node) => {
    acc[node.id] = DEMO_EDGES.filter((e) => e.source === node.id || e.target === node.id).map(
      (e) => (e.source === node.id ? e.target : e.source),
    )
    return acc
  },
  {} as Record<string, string[]>,
)

export const DEMO_TONE: Record<DemoTone, string> = {
  green: '#087f5b',
  red: '#e23d28',
  ochre: '#e0a000',
  violet: '#7441a6',
}
