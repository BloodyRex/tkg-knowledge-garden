import { useState } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'

export default function QueueDrawer() {
  const queueOpen = useStore((s) => s.queueOpen)
  const queue = useStore((s) => s.queue)
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const language = useStore((s) => s.language)

  const setQueueOpen = useStore((s) => s.setQueueOpen)
  const addQueueItem = useStore((s) => s.addQueueItem)
  const approveQueueItem = useStore((s) => s.approveQueueItem)
  const rejectQueueItem = useStore((s) => s.rejectQueueItem)

  const [term, setTerm] = useState('')
  // Phase 3：快速收集与单条审核各自的 pending 锁 + 错误反馈。
  const [adding, setAdding] = useState(false)
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)

  const quickAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (adding) return
    const title = term.trim()
    if (!title) {
      setError('请输入词条名称')
      return
    }
    setError(null)
    setAdding(true)
    try {
      await addQueueItem({
        kind: 'inbox',
        title,
        domainId: domain === 'all' ? 'natural-science' : domain,
        tags: ['Inbox'],
        content: '通过快速收集箱暂存，待补充定义后审核入库。',
        reason: 'Inbox 快速收集词条',
      })
      setTerm('') // 只有成功才清空输入
    } catch (err) {
      setError((err as Error)?.message || '暂存失败，请重试')
    } finally {
      setAdding(false)
    }
  }

  const act = async (id: string, action: 'approve' | 'reject') => {
    if (pendingIds.has(id)) return
    setError(null)
    setPendingIds((prev) => new Set(prev).add(id))
    try {
      if (action === 'approve') await approveQueueItem(id)
      else await rejectQueueItem(id)
    } catch (err) {
      setError((err as Error)?.message || '操作失败，请重试')
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  return (
    <aside
      className={`fixed top-16 right-3 bottom-3 w-[calc(100vw-1.5rem)] sm:w-96 p-5 z-30 flex flex-col rounded border bg-[#fbfaf6] dark:bg-[#202521] border-zinc-300 dark:border-zinc-700 shadow-xl transition-all duration-200 ${
        queueOpen ? 'translate-x-0 opacity-100' : 'translate-x-[115%] opacity-0 pointer-events-none'
      }`}
    >
      <div className="flex items-center justify-between pb-3 border-b border-zinc-200/70 dark:border-zinc-800">
        <div>
          <h2 className="text-sm font-semibold">{t('待整理与人工审核（Review）', language)}</h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">{t('AI 建议需经人工确认后方可写入正式知识库', language)}</p>
        </div>
        <button type="button" onClick={() => setQueueOpen(false)} className="p-1.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-white cursor-pointer">
          <Icon name="x" className="w-4 h-4" />
        </button>
      </div>

      <form onSubmit={quickAdd} className="flex gap-2 mt-4">
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          disabled={adding}
          placeholder={t('快速记录灵感词条...', language)}
          className="flex-1 px-3 py-2 text-xs bg-zinc-100 dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-60"
        />
        <button type="submit" disabled={adding} className="px-3 py-2 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-medium rounded-sm cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed">
          {adding ? t('暂存中…', language) : t('暂存', language)}
        </button>
      </form>

      {error && (
        <div role="alert" className="mt-3 px-3 py-2 text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-sm">
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto mt-4 space-y-3 pr-1 kg-scroll">
        {queue.length === 0 ? (
          <p className="text-xs text-zinc-400 text-center py-8">{t('当前没有待审核提案或收集箱词条', language)}</p>
        ) : (
          queue.map((item) => {
            const dom = domains.find((d) => d.id === item.domainId)
            return (
              <div key={item.id} className="border border-zinc-200/90 dark:border-zinc-800 bg-zinc-100/60 dark:bg-zinc-950/60 p-3.5 space-y-2 rounded-sm">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-2 py-0.5 text-[10px] font-semibold rounded-sm ${
                      item.kind === 'proposal'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                    }`}
                  >
                    {item.kind === 'proposal' ? t('AI Proposal 待审', language) : t('Inbox 收集', language)}
                  </span>
                  <span className="text-[11px] text-zinc-400">{t(dom?.label ?? '', language)}</span>
                </div>
                <h4 className="text-xs font-semibold text-zinc-900 dark:text-white">{item.title}</h4>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed">{item.reason || item.content}</p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void act(item.id, 'reject')}
                    disabled={pendingIds.has(item.id)}
                    className="px-2.5 py-1 text-[11px] text-zinc-500 hover:text-rose-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {pendingIds.has(item.id) ? t('处理中', language) : t('驳回', language)}
                  </button>
                  <button
                    type="button"
                    onClick={() => void act(item.id, 'approve')}
                    disabled={pendingIds.has(item.id)}
                    className="px-3 py-1 text-[11px] font-medium bg-emerald-600 text-white hover:bg-emerald-500 rounded-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {pendingIds.has(item.id) ? t('处理中', language) : t('审核入库', language)}
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
