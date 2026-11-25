import type { Language } from './types'

// Flat zh → en dictionary, ported from the 0.1 prototype's I18N table.
const I18N: Record<string, string> = {
  知识宇宙: 'Universe',
  分类树: 'Tree',
  局部网络: 'Local network',
  关联深度: 'Link depth',
  跨领域关联: 'Cross-domain links',
  聚焦当前节点: 'Focus current node',
  '1 阶': '1 hop',
  '2 阶': '2 hops',
  局部关联网络: 'Local network',
  全部领域: 'All domains',
  自然科学: 'Natural science',
  '技术与 AI': 'Technology & AI',
  '历史与文化': 'History & culture',
  '经济与金融': 'Economics & finance',
  '人文与社会': 'Humanities & society',
  // 0.5 九大领域
  数学与逻辑: 'Mathematics & logic',
  技术与工程: 'Technology & engineering',
  医学与健康: 'Medicine & health',
  历史与文明: 'History & civilization',
  人文与艺术: 'Humanities & arts',
  社会与政治: 'Society & politics',
  经济与商业: 'Economics & business',
  生活与实践: 'Life & practice',
  动态图谱: 'Graph',
  精简列表: 'List',
  添加词条: 'Add note',
  待整理: 'Inbox',
  编辑: 'Edit',
  移除: 'Delete',
  关联节点: 'Connections',
  '聚焦局部网络 →': 'Explore local graph →',
  暂无匹配的知识词条: 'No matching notes',
  暂无直接关联词条: 'No direct connections',
  收藏: 'Starred',
  常青: 'Evergreen',
  成长: 'Growing',
  萌芽: 'Seed',
  '点击节点查看详情 · 拖动画布平移 · 滚轮缩放':
    'Select a node · Drag to pan · Scroll to zoom',
  'Agent 整理关联': 'Agent: analyze links',
  'AI 辅助（下一阶段接入）': 'AI assist (next phase)',
  先送入待审核队列: 'Send to review queue',
  确认保存入库: 'Save to garden',
  '词条名称 *': 'Title *',
  '英文名（可选）': 'English name (optional)',
  所属领域: 'Domain',
  '标签（逗号分隔）': 'Tags (comma separated)',
  '核心简介 *': 'Summary *',
  '待整理与人工审核（Review）': 'Inbox & review',
  'AI 建议需经人工确认后方可写入正式知识库':
    'AI suggestions require human approval before entering the garden',
  按标签过滤: 'Filter by tag',
  工作台工具: 'Workspace tools',
  恢复默认示例图谱: 'Restore demo graph',
  '快速记录灵感词条...': 'Capture a quick idea...',
  暂存: 'Save to inbox',
  '确认移除知识词条？': 'Delete this note?',
  取消: 'Cancel',
  确认移除: 'Confirm delete',
  查看: 'Open',
  中: 'EN',
  个节点: 'nodes',
  个知识节点: 'knowledge notes',
  恢复布局: 'Restore layout',
  重置布局: 'Reset layout',
  确定重置当前布局: 'Reset current layout',
  '确定要清除当前布局的手动位置偏移，恢复默认布局吗': 'Clear manual offsets for this layout and restore the default?',
  '重置会清除共享图谱的全部手动位置调整（知识宇宙与分类树同时生效），确定继续吗':
    'Reset clears every manual position in the shared graph (universe and tree both change). Continue?',
}

export function t(zh: string, lang: Language): string {
  if (lang === 'zh') return zh
  return I18N[zh] ?? zh
}

// Translate a domain label or other known string.
export function translate(zh: string, lang: Language): string {
  return t(zh, lang)
}
