import { useEffect, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import type { AIStatusInfo, DescriptionDraft, PlacementSuggestion } from '../api'

interface Props {
  name: string
  englishName: string
  domainId: string
  content: string
  tags: string
  /** 应用建议：只改表单 state，不落库 */
  onApplyDomain: (id: string) => void
  onApplyParent: (id: string | null) => void
  onApplyRelations: (ids: string[]) => void
  onApplyContent: (text: string) => void
}

/**
 * AI 辅助面板（Phase 4）。
 *
 * 硬边界：这里只写「表单 state」，绝不直接保存。用户仍然要点原来的保存按钮。
 * AI 未配置 / 关闭 / 失败时，面板只显示提示，不影响手动录入。
 */
export default function AIAssistPanel(props: Props) {
  const [status, setStatus] = useState<AIStatusInfo | null>(null)
  const [placement, setPlacement] = useState<PlacementSuggestion | null>(null)
  const [placementBusy, setPlacementBusy] = useState(false)
  const [placementError, setPlacementError] = useState<string | null>(null)
  const [draft, setDraft] = useState<DescriptionDraft | null>(null)
  const [draftText, setDraftText] = useState('')
  const [describeBusy, setDescribeBusy] = useState<false | 'generate' | 'expand' | 'refine'>(false)
  const [describeError, setDescribeError] = useState<string | null>(null)
  const [appliedRelations, setAppliedRelations] = useState<string[]>([])
  const aiVersion = useStore((s) => s.aiVersion)

  useEffect(() => {
    let alive = true
    api
      .aiStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null))
    return () => {
      alive = false
    }
  }, [aiVersion])

  const ready = !!status?.configured
  const canAnalyse = ready && !placementBusy && props.name.trim().length > 0

  const analyse = async () => {
    if (!canAnalyse) return
    setPlacementBusy(true)
    setPlacementError(null)
    try {
      const res = await api.aiPlacement({
        name: props.name.trim(),
        englishName: props.englishName.trim(),
        description: props.content.trim().slice(0, 1500),
        domainId: props.domainId,
      })
      setPlacement(res)
      setAppliedRelations([])
    } catch (e) {
      setPlacementError((e as Error)?.message || 'AI 请求失败')
    } finally {
      setPlacementBusy(false)
    }
  }

  const runDescribe = async (operation: 'generate' | 'expand' | 'refine') => {
    if (!ready || describeBusy) return
    if (!props.name.trim()) {
      setDescribeError('请先填写词条名称')
      return
    }
    setDescribeBusy(operation)
    setDescribeError(null)
    try {
      const res = await api.aiDescribe({
        operation,
        name: props.name.trim(),
        englishName: props.englishName.trim(),
        domainId: props.domainId,
        existingContent: props.content.trim().slice(0, 1500),
        tags: props.tags
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean)
          .slice(0, 8),
      })
      setDraft(res)
      setDraftText(res.content || res.summary)
    } catch (e) {
      setDescribeError((e as Error)?.message || 'AI 请求失败')
    } finally {
      setDescribeBusy(false)
    }
  }

  const applyDraft = () => {
    const text = draftText.trim()
    if (!text) return
    // 替换已有正文必须明确确认（AI 不得静默覆盖）
    if (props.content.trim() && props.content.trim() !== text) {
      if (!window.confirm('AI 草稿会替换当前简介内容，确定填入吗？（仍可继续编辑，不会自动保存）')) return
    }
    props.onApplyContent(text)
    setDraft(null)
    setDraftText('')
  }

  const toggleRelation = (id: string) => {
    const next = appliedRelations.includes(id)
      ? appliedRelations.filter((x) => x !== id)
      : [...appliedRelations, id]
    setAppliedRelations(next)
    const base = props.content // 仅用于避免未使用告警
    void base
  }

  return (
    <section className="border border-sky-200 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/30 rounded-sm p-3 space-y-2.5">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
            AI 辅助
          </span>
          <span
            className={`px-1.5 py-0.5 text-[10px] rounded-sm ${
              ready
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'
            }`}
          >
            {ready ? `${status?.provider} · ${status?.model}` : '未配置'}
          </span>
        </div>
        <button
          type="button"
          onClick={analyse}
          disabled={!canAnalyse}
          title={ready ? '让 AI 建议领域、父节点与横向关联' : status?.message || 'AI 未配置'}
          className="px-2.5 py-1 text-[11px] font-medium bg-sky-700 text-white rounded-sm hover:bg-sky-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {placementBusy ? '分析中…' : 'AI 分析归属'}
        </button>
      </header>

      {!ready && (
        <p className="text-[11px] text-zinc-500">
          未配置 AI：在 <code className="px-1 bg-zinc-200/70 dark:bg-zinc-800 rounded-sm">.env</code> 设置{' '}
          <code className="px-1 bg-zinc-200/70 dark:bg-zinc-800 rounded-sm">KG_AI_API_KEY</code> 与{' '}
          <code className="px-1 bg-zinc-200/70 dark:bg-zinc-800 rounded-sm">KG_AI_MODEL</code> 后重启后端。
          手动录入不受影响。
          <button
            type="button"
            onClick={() => useStore.getState().setAiOpen(true)}
            className="ml-1.5 underline text-sky-700 dark:text-sky-300 cursor-pointer"
          >
            打开 AI 配置
          </button>
        </p>
      )}

      {(placementError || describeError) && (
        <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
          {placementError || describeError}
        </p>
      )}

      {placement && (
        <div className="space-y-2 text-[11px] text-zinc-700 dark:text-zinc-200">
          <div className="space-y-1">
            <span className="text-zinc-400">领域建议</span>
            {placement.domainId ? (
              <div className="flex items-center justify-between gap-2 bg-white/70 dark:bg-zinc-900/60 px-2 py-1.5 rounded-sm">
                <span>
                  <b>{placement.domainLabel}</b>
                  {placement.domainReason ? <span className="text-zinc-500"> · {placement.domainReason}</span> : null}
                </span>
                <button
                  type="button"
                  onClick={() => placement.domainId && props.onApplyDomain(placement.domainId)}
                  className="px-2 py-0.5 text-[10px] border border-sky-300 dark:border-sky-800 rounded-sm cursor-pointer shrink-0"
                >
                  采用
                </button>
              </div>
            ) : (
              <p className="text-zinc-500">没有可靠建议</p>
            )}
          </div>

          <div className="space-y-1">
            <span className="text-zinc-400">父节点建议</span>
            {placement.parentId ? (
              <div className="flex items-center justify-between gap-2 bg-white/70 dark:bg-zinc-900/60 px-2 py-1.5 rounded-sm">
                <span>
                  <b>{placement.parentTitle}</b>
                  {placement.parentReason ? <span className="text-zinc-500"> · {placement.parentReason}</span> : null}
                </span>
                <button
                  type="button"
                  onClick={() => placement.parentId && props.onApplyParent(placement.parentId)}
                  className="px-2 py-0.5 text-[10px] border border-sky-300 dark:border-sky-800 rounded-sm cursor-pointer shrink-0"
                >
                  采用
                </button>
              </div>
            ) : (
              <p className="text-zinc-500">
                {placement.parentReason || '不建议设置父节点'}
                <button
                  type="button"
                  onClick={() => props.onApplyParent(null)}
                  className="ml-2 underline cursor-pointer"
                >
                  设为无父级
                </button>
              </p>
            )}
            {placement.alternatives.length > 0 && (
              <ul className="pl-4 list-disc text-zinc-500 space-y-0.5">
                {placement.alternatives.map((a) => (
                  <li key={a.id}>
                    备选：{a.title}
                    <button
                      type="button"
                      onClick={() => props.onApplyParent(a.id)}
                      className="ml-1.5 underline cursor-pointer"
                    >
                      采用
                    </button>
                    {a.reason ? ` · ${a.reason}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-1">
            <span className="text-zinc-400">横向关联建议（不是父子）</span>
            {placement.relations.length === 0 ? (
              <p className="text-zinc-500">暂无</p>
            ) : (
              <ul className="space-y-1">
                {placement.relations.map((r) => (
                  <li
                    key={r.id}
                    className="flex items-center justify-between gap-2 bg-white/70 dark:bg-zinc-900/60 px-2 py-1.5 rounded-sm"
                  >
                    <label className="flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={appliedRelations.includes(r.id)}
                        onChange={() => toggleRelation(r.id)}
                      />
                      <span className="truncate">
                        {r.title}
                        {r.reason ? <span className="text-zinc-500"> · {r.reason}</span> : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {placement.relations.length > 0 && (
              <button
                type="button"
                onClick={() => props.onApplyRelations(appliedRelations)}
                disabled={appliedRelations.length === 0}
                className="px-2 py-1 text-[10px] border border-sky-300 dark:border-sky-800 rounded-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                采用勾选的 {appliedRelations.length} 条关联
              </button>
            )}
          </div>

          {placement.directions.length > 0 && (
            <div>
              <span className="text-zinc-400">可补充的子节点方向（仅供参考，不会自动创建）</span>
              <ul className="pl-4 list-disc text-zinc-500">
                {placement.directions.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          )}
          {(placement.uncertainty.length > 0 || placement.warnings.length > 0) && (
            <div className="text-amber-700 dark:text-amber-300">
              {[...placement.uncertainty, ...placement.warnings].map((w) => (
                <p key={w}>⚠ {w}</p>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="pt-2 border-t border-sky-200/70 dark:border-sky-900/50 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-400 mr-1">描述辅助</span>
          {(
            [
              ['generate', '生成初稿'],
              ['expand', '补充'],
              ['refine', '优化'],
            ] as const
          ).map(([op, label]) => (
            <button
              key={op}
              type="button"
              onClick={() => runDescribe(op)}
              disabled={!ready || !!describeBusy}
              className="px-2 py-0.5 text-[10px] border border-sky-300 dark:border-sky-800 rounded-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {describeBusy === op ? '请求中…' : label}
            </button>
          ))}
        </div>

        {draft && (
          <div className="space-y-1.5">
            {draft.summary && (
              <p className="text-[11px] text-zinc-600 dark:text-zinc-300">
                <span className="text-zinc-400">摘要：</span>
                {draft.summary}
              </p>
            )}
            <textarea
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              rows={5}
              className="w-full px-2.5 py-2 text-[11px] leading-relaxed bg-white dark:bg-zinc-900 border border-sky-200 dark:border-sky-900/60 rounded-sm focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
            {draft.notes.length > 0 && (
              <ul className="pl-4 list-disc text-[10px] text-amber-700 dark:text-amber-300">
                {draft.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={applyDraft}
                className="px-2.5 py-1 text-[10px] bg-sky-700 text-white rounded-sm cursor-pointer hover:bg-sky-600"
              >
                填入「核心简介」
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(null)
                  setDraftText('')
                }}
                className="px-2.5 py-1 text-[10px] border border-zinc-300 dark:border-zinc-700 rounded-sm cursor-pointer"
              >
                放弃
              </button>
              <span className="text-[10px] text-zinc-400">填入后仍可编辑，保存由你决定</span>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
