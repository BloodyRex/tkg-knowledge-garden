import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'
import type { KnowledgeNode } from '../types'
import AIAssistPanel from './AIAssistPanel'
import NodePicker from './NodePicker'

// 首次引导的演示内容：统一预填，逐字输入，用户只需要点“确认保存入库”。
const ONBOARDING_DRAFT = {
  title: '知识花园',
  englishName: 'Knowledge Garden',
  tags: '起点, 知识管理',
  content:
    '一个用来收集、连接和探索知识的可视化空间。每个词条都是花园里的一株植物，关系让它们彼此生长。',
}

function ModalForm({ editingId }: { editingId: string | null }) {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const language = useStore((s) => s.language)
  const closeCapture = useStore((s) => s.closeCapture)
  const createNode = useStore((s) => s.createNode)
  const preset = useStore((s) => s.capturePreset)
  const updateNode = useStore((s) => s.updateNode)
  const addQueueItem = useStore((s) => s.addQueueItem)
  const onboarding = useStore((s) => s.onboardingAutoFill)

  const editing: KnowledgeNode | undefined = editingId ? nodes.find((n) => n.id === editingId) : undefined

  const [title, setTitle] = useState(editing?.title ?? '')
  const [englishName, setEnglishName] = useState(editing?.englishName ?? '')
  const [domainId, setDomainId] = useState(
    editing?.domainId ?? preset?.domainId ?? (domain !== 'all' ? domain : 'natural-science'),
  )
  const [parentId, setParentId] = useState(editing?.parentId ?? preset?.parentId ?? '')
  const [relations, setRelations] = useState<string[]>(editing?.relations ?? preset?.relations ?? [])
  const [tags, setTags] = useState((editing?.tags ?? []).join(', '))
  const [content, setContent] = useState(editing?.content ?? '')
  // Phase 3：提交中状态 + 错误反馈。失败时保留输入、不关闭弹窗。
  const [pending, setPending] = useState<'save' | 'review' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [autoDone, setAutoDone] = useState(!onboarding)
  const saveRef = useRef<HTMLButtonElement>(null)

  // 引导演示：按 标题 → 英文名 → 标签 → 定义 的顺序逐字填写。
  // 用户不需要输入；填写完成后把焦点引导到「确认保存入库」。
  useEffect(() => {
    if (!onboarding) return
    const timers: number[] = []
    const typeTo = (start: number, text: string, setter: (v: string) => void, speed: number) => {
      for (let i = 1; i <= text.length; i++) {
        timers.push(window.setTimeout(() => setter(text.slice(0, i)), start + i * speed))
      }
    }
    typeTo(280, ONBOARDING_DRAFT.title, setTitle, 55)
    typeTo(820, ONBOARDING_DRAFT.englishName, setEnglishName, 34)
    typeTo(1320, ONBOARDING_DRAFT.tags, setTags, 36)
    typeTo(1760, ONBOARDING_DRAFT.content, setContent, 16)
    const finishAt = 1760 + ONBOARDING_DRAFT.content.length * 16 + 220
    timers.push(
      window.setTimeout(() => {
        setAutoDone(true)
        window.requestAnimationFrame(() => saveRef.current?.scrollIntoView({ block: 'nearest' }))
      }, finishAt),
    )
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [onboarding])

  const autoProgress = (() => {
    const total =
      ONBOARDING_DRAFT.title.length +
      ONBOARDING_DRAFT.englishName.length +
      ONBOARDING_DRAFT.tags.length +
      ONBOARDING_DRAFT.content.length
    const current = title.length + englishName.length + tags.length + content.length
    return Math.min(100, Math.round((current / Math.max(1, total)) * 100))
  })()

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
  // Parent candidates exclude self + descendants（防环）；领域范围由选择器限定。
  const parentExcluded = new Set<string>(descendantIds)
  if (editingId) parentExcluded.add(editingId)
  // Relations only exclude self.
  const relationExcluded = new Set<string>(editingId ? [editingId] : [])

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
    if (onboarding && !autoDone) return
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
        else await createNode(payload, { reparentId: preset?.reparentId ?? null })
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
          <h2 className="text-base font-semibold">
            {editingId
              ? t('编辑知识词条', language)
              : onboarding
                ? t('添加第一个知识词条', language)
                : t('添加知识词条', language)}
          </h2>
          <button type="button" onClick={closeCapture} disabled={busy} className="p-1.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>

        {onboarding && !editingId && (
          <div className="rounded-sm border border-emerald-200/70 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
              <span>
                {autoDone
                  ? t('演示填写完成 · 请点击下方「确认保存入库」', language)
                  : t('正在演示填写：标题 → 英文名 → 标签 → 定义', language)}
              </span>
              <span className="font-mono text-[10px] opacity-70">{autoProgress}%</span>
            </div>
            <div className="mt-2 h-1 bg-emerald-200/60 dark:bg-emerald-900/60 overflow-hidden">
              <div
                className="h-full bg-[#087f5b] transition-[width] duration-200"
                style={{ width: `${autoProgress}%` }}
              />
            </div>
            {autoDone && (
              <div className="mt-2 text-[10px] leading-5 text-emerald-700/90 dark:text-emerald-400/90">
                {t('这是统一的演示内容，你可以直接保存；保存后会在正式图谱中看到它。', language)}
              </div>
            )}
          </div>
        )}

        {preset?.hint && !editingId && !onboarding && (
          <p className="text-[11px] text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-900/60 rounded-sm px-3 py-2">
            {preset.hint}
          </p>
        )}

        <form onSubmit={onSubmit} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('词条名称 *', language)}</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                readOnly={onboarding && !autoDone}
                required
                placeholder={language === 'zh' ? '例如：光合作用' : 'e.g. Photosynthesis'}
                className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">{t('英文名（可选）', language)}</label>
              <input
                value={englishName}
                onChange={(e) => setEnglishName(e.target.value)}
                readOnly={onboarding && !autoDone}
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
                disabled={onboarding && !autoDone}
                onChange={(e) => {
                  const next = e.target.value
                  setDomainId(next)
                  // 换领域后原父级可能跨领域：直接清空，避免保存时才报错
                  if (parentId) {
                    const p = nodes.find((n) => n.id === parentId)
                    if (!p || p.domainId !== next) setParentId('')
                  }
                }}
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
                readOnly={onboarding && !autoDone}
                placeholder={language === 'zh' ? '生物学, 能量代谢' : 'biology, metabolism'}
                className="w-full px-3.5 py-2 text-sm bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
          </div>

          {!onboarding && (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">
                {t('父级节点（可选，按层级逐级查阅）', language)}
              </label>
              <NodePicker
                nodes={nodes}
                mode="single"
                value={parentId ? [parentId] : []}
                onChange={(ids) => setParentId(ids[0] ?? '')}
                excludeIds={parentExcluded}
                domainId={domainId}
                placeholder={t('（无父级）', language)}
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-zinc-500">{t('关联节点（可多选）', language)}</label>
                <span className="text-[10px] text-zinc-400">{t('已选', language)} {relations.length}</span>
              </div>
              <NodePicker
                nodes={nodes}
                mode="multi"
                value={relations}
                onChange={setRelations}
                excludeIds={relationExcluded}
                placeholder={t('点开按领域 / 层级浏览，或直接搜索', language)}
              />
            </div>
          </div>
          )}

          {onboarding && (
            <p className="text-[10px] leading-5 text-zinc-500 dark:text-zinc-400">
              {t('父级与关联可以先留空；保存后可以在图谱里继续补充。', language)}
            </p>
          )}

          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">{t('核心简介 *', language)}</label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              readOnly={onboarding && !autoDone}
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

          {/* AI 辅助：只改表单 state，保存仍由下面的按钮决定；引导演示中隐藏 */}
          {!onboarding && <AIAssistPanel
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
          />}

          <div className="flex items-center justify-end gap-2 pt-2">
            {!onboarding && (
              <button
                type="button"
                onClick={sendToReview}
                disabled={busy}
                className="px-3.5 py-2 text-xs font-medium border border-amber-400 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 rounded-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {pending === 'review' ? '提交中…' : t('先送入待审核队列', language)}
              </button>
            )}
            <div className="relative">
              {onboarding && autoDone && (
                <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 whitespace-nowrap bg-[#171916] text-white text-[10px] px-2 py-1 border-r-2 border-[#e23d28] after:content-[''] after:absolute after:left-1/2 after:top-full after:-translate-x-1/2 after:border-[5px] after:border-transparent after:border-t-[#171916]">
                  {t('点击这里完成 →', language)}
                </span>
              )}
              <button
                ref={saveRef}
                type="submit"
                disabled={busy || (onboarding && !autoDone)}
                className={`px-4 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                  onboarding && autoDone ? 'ring-2 ring-[#e23d28] ring-offset-2 ring-offset-[#fbfaf6] dark:ring-offset-zinc-900' : ''
                }`}
              >
                {pending === 'save'
                  ? '保存中…'
                  : onboarding && !autoDone
                    ? t('自动填写中', language)
                    : onboarding
                      ? t('确认保存入库 · 完成', language)
                      : t('确认保存入库', language)}
              </button>
            </div>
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
