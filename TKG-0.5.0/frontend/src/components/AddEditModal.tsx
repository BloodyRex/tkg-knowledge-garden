import { useState } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'
import type { KnowledgeNode } from '../types'
import AIAssistPanel from './AIAssistPanel'

function ModalForm({ editingId }: { editingId: string | null }) {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const language = useStore((s) => s.language)
  const closeCapture = useStore((s) => s.closeCapture)
  const createNode = useStore((s) => s.createNode)
  const updateNode = useStore((s) => s.updateNode)
  const addQueueItem = useStore((s) => s.addQueueItem)

  const editing: KnowledgeNode | undefined = editingId ? nodes.find((n) => n.id === editingId) : undefined

  const [title, setTitle] = useState(editing?.title ?? '')
  const [englishName, setEnglishName] = useState(editing?.englishName ?? '')
  const [domainId, setDomainId] = useState(editing?.domainId ?? (domain !== 'all' ? domain : 'natural-science'))
  const [parentId, setParentId] = useState(editing?.parentId ?? '')
  const [relations, setRelations] = useState<string[]>(editing?.relations ?? [])
  const [tags, setTags] = useState((editing?.tags ?? []).join(', '))
  const [content, setContent] = useState(editing?.content ?? '')
  // Phase 3：提交中状态 + 错误反馈。失败时保留输入、不关闭弹窗。
  const [pending, setPending] = useState<'save' | 'review' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const parseTags = (s: string) =>
    s
      .split(/[,，]/)
      .map((x) => x.trim())
      .filter(Boolean)

  // Descendants of the node being edited (must not be offered as a parent —
  // that would create a cycle).
  const descendantIds = new Set<string>()
  if (editingId) {
    const stack = nodes.filter((n) => n.parentId === editingId).map((n) => n.id)
    while (stack.length) {
      const id = stack.pop()!
      if (descendantIds.has(id)) continue
      descendantIds.add(id)
      nodes.forEach((n) => {
        if (n.parentId === id) stack.push(n.id)
      })
    }
  }
  // Parent candidates: same-domain nodes, excluding self and descendants.
  const parentCandidates = nodes.filter(
    (n) => n.id !== editingId && !descendantIds.has(n.id) && n.domainId === domainId,
  )
  // Relation candidates: all nodes except self.
  const relationCandidates = nodes.filter((n) => n.id !== editingId)

  const buildPayload = () => ({
    title: title.trim(),
    englishName: englishName.trim(),
    domainId,
    parentId: parentId || null,
    relations,
    tags: parseTags(tags),
    content: content.trim(),
  })

  // 唯一的提交入口：防重复点击、失败保留输入、成功后关闭。
  const submit = async (action: 'save' | 'review') => {
    if (pending) return
    setError(null)
    if (!title.trim()) {
      setError('词条名称不能为空')
      return
    }
    if (action === 'save' && !content.trim()) {
      setError('核心简介不能为空')
      return
    }
    setPending(action)
    try {
      if (action === 'save') {
        const payload = buildPayload()
        if (editingId) await updateNode(editingId, payload)
        else await createNode(payload)
      } else {
        const payload = buildPayload()
        await addQueueItem({
          kind: 'proposal',
          title: payload.title,
          englishName: payload.englishName,
          domainId: payload.domainId,
          tags: payload.tags,
          content: payload.content || '待审核补充内容',
          reason: '手动提交至 Pending Review 队列等待复核。',
        })
      }
      closeCapture()
    } catch (e) {
      // 保留表单内容，弹窗不关闭，让用户可以修改后重试。
      setError((e as Error)?.message || '操作失败，请重试')
    } finally {
      setPending(null)
    }
  }

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void submit('save')
  }

  const sendToReview = () => {
    void submit('review')
  }
  const busy = pending !== null

  return (
    <div className="fixed inset-0 z-40 bg-black/45 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-md bg-[#fbfaf6] dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-800 shadow-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">{editingId ? t('编辑知识词条', language) : t('添加知识词条', language)}</h2>
          <button type="button" onClick={closeCapture} disabled={busy} className="p-1.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('词条名称 *', language)}</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                placeholder="例如：光合作用"
                className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('英文名（可选）', language)}</label>
              <input
                value={englishName}
                onChange={(e) => setEnglishName(e.target.value)}
                placeholder="Photosynthesis"
                className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('所属领域', language)}</label>
              <select
                value={domainId}
                onChange={(e) => setDomainId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                {domains
                  .filter((d) => d.id !== 'all')
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {t(d.label, language)}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('标签（逗号分隔）', language)}</label>
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="生物学, 能量代谢"
                className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">父级节点（可选）</label>
              <select
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                <option value="">（无父级）</option>
                {parentCandidates.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">关联节点（Ctrl 多选）</label>
              <select
                multiple
                value={relations}
                size={4}
                onChange={(e) => setRelations(Array.from(e.target.selectedOptions).map((o) => o.value))}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                {relationCandidates.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">{t('核心简介 *', language)}</label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={3}
              required
              placeholder="输入词条核心概念、定义或来源备注..."
              className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="px-3 py-2 text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-sm"
            >
              {error}
            </div>
          )}

          {/* AI 辅助：只改表单 state，保存仍由下面的按钮决定 */}
          <AIAssistPanel
            name={title}
            englishName={englishName}
            domainId={domainId}
            parentId={parentId}
            tags={tags}
            relations={relations}
            content={content}
            onApply={(p) => {
              if (p.domainId !== undefined && p.domainId !== null) {
                setDomainId(p.domainId)
                // 换领域后原父级可能跨领域：没有同时给出新父级就先清空
                if (p.parentId === undefined) setParentId('')
              }
              if (p.parentId !== undefined) setParentId(p.parentId ?? '')
              if (p.relations !== undefined) setRelations(p.relations)
              if (p.tags !== undefined) setTags(p.tags.join(', '))
              if (p.englishName !== undefined) setEnglishName(p.englishName)
              if (p.content !== undefined) setContent(p.content)
            }}
          />

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={sendToReview}
              disabled={busy}
              className="px-3.5 py-2 text-xs font-medium border border-amber-400 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 rounded-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {pending === 'review' ? '提交中…' : t('先送入待审核队列', language)}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {pending === 'save' ? '保存中…' : t('确认保存入库', language)}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default function AddEditModal() {
  const captureOpen = useStore((s) => s.captureOpen)
  const editingId = useStore((s) => s.editingId)
  if (!captureOpen) return null
  return <ModalForm key={editingId ?? 'new'} editingId={editingId} />
}
