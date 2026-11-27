import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { ExpansionItem } from '../api'
import { useStore } from '../store'
import { Icon } from './icons'

/**
 * AI 知识扩展：以当前词条为种子，让模型提出图谱里没有的新概念。
 *
 * 流程是「提案 → 人工点选 → 确认入图」：弹窗只负责展示与勾选，真正的写入
 * 走 /api/knowledge/expand（服务端一次性校验 + 批量提交）。每次重新打开都
 * 会重新生成，因此同一个节点可以反复发散多个分支。
 */
export default function ExpandDialog() {
  const seedId = useStore((s) => s.expandSeedId)
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const closeExpand = useStore((s) => s.closeExpand)
  const applyExpansion = useStore((s) => s.applyExpansion)
  const setAiOpen = useStore((s) => s.setAiOpen)

  const seed = nodes.find((n) => n.id === seedId)
  const [loading, setLoading] = useState(false)
  const [items, setItems] = useState<ExpansionItem[]>([])
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [warnings, setWarnings] = useState<string[]>([])
  const [error, setError] = useState('')
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [rejected, setRejected] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [hint, setHint] = useState('')
  const alive = useRef(true)

  useEffect(() => () => {
    alive.current = false
  }, [])

  useEffect(() => {
    if (!loading) {
      setElapsed(0)
      return
    }
    const t0 = Date.now()
    const id = window.setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000)
    return () => window.clearInterval(id)
  }, [loading])

  const load = async (more = false, excludeOverride?: string[]) => {
    if (!seed || loading) return
    setLoading(true)
    setError('')
    setHint('')
    const exclude =
      excludeOverride ?? (more ? [...rejected, ...items.map((it) => it.title)] : rejected)
    if (more) setRejected(exclude)
    try {
      const res = await api.aiExpand({ nodeId: seed.id, count: 6, excludeTitles: exclude })
      if (!alive.current) return
      setItems(res.items)
      setPicked(new Set(res.items.map((_, idx) => idx)))
      setWarnings(res.warnings || [])
      setProvider(res.provider)
      setModel(res.model)
      setHint(
        res.items.length < 6
          ? '模型这次给出的新概念较少，可以再点「换一批」继续发散。'
          : '',
      )
    } catch (e) {
      if (alive.current) setError((e as Error)?.message || 'AI 请求失败')
    } finally {
      if (alive.current) setLoading(false)
    }
  }

  useEffect(() => {
    setItems([])
    setPicked(new Set())
    setWarnings([])
    setError('')
    setRejected([])
    setProvider('')
    setModel('')
    setHint('')
    if (seedId && seed) void load(false, [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) closeExpand()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [closeExpand, saving])

  const toggle = (idx: number) => {
    const next = new Set(picked)
    if (next.has(idx)) next.delete(idx)
    else next.add(idx)
    setPicked(next)
  }

  const chosen = useMemo(() => items.filter((_, idx) => picked.has(idx)), [items, picked])

  const confirm = async () => {
    if (!seed || chosen.length === 0 || saving) return
    setSaving(true)
    setError('')
    try {
      await applyExpansion(seed.id, chosen)
      closeExpand()
    } catch (e) {
      setError((e as Error)?.message || '入图失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  if (!seedId) return null

  if (!seed) {
    return (
      <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
        <div className="rounded-md bg-[#fbfaf6] dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 p-6 text-sm">
          词条已被删除，无法继续扩展。
          <button type="button" onClick={closeExpand} className="ml-3 underline cursor-pointer">
            关闭
          </button>
        </div>
      </div>
    )
  }

  const seedDomain = domains.find((d) => d.id === seed.domainId)
  const canRun = !loading && !saving && items.length > 0

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-md bg-[#fbfaf6] dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 shadow-2xl">
        <header className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-start gap-3">
          <div className="w-9 h-9 shrink-0 rounded-sm bg-emerald-600 text-white flex items-center justify-center">
            <Icon name="sparkle" className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">AI 知识扩展</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
              以「{seed.title}」为种子 · {seedDomain?.label ?? seed.domainId} · 确认后才会写入图谱
            </p>
          </div>
          <button
            type="button"
            onClick={closeExpand}
            disabled={saving}
            aria-label="关闭"
            className="ml-auto p-1.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-white cursor-pointer disabled:opacity-40"
          >
            <Icon name="x" className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2 text-[11px]">
          <span className="text-zinc-500">
            {loading
              ? `正在让 AI 发散新概念… ${elapsed}s`
              : items.length
                ? `AI 提出 ${items.length} 个图中没有的概念，已勾选 ${picked.size} 个`
                : '点「生成提案」从当前词条向外发散'}
          </span>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading || saving || items.length === 0}
              className="px-2.5 py-1 border border-zinc-300 dark:border-zinc-600 text-zinc-600 dark:text-zinc-300 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              换一批
            </button>
            <button
              type="button"
              onClick={() => void load(false)}
              disabled={loading || saving}
              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? '生成中…' : items.length ? '重新生成' : '生成提案'}
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto kg-scroll px-5 py-4 space-y-2.5">
          {loading && (
            <div className="py-10 text-center space-y-2">
              <div className="inline-flex gap-1">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="w-1.5 h-1.5 rounded-full bg-emerald-500/70 animate-pulse"
                    style={{ animationDelay: `${i * 160}ms` }}
                  />
                ))}
              </div>
              <p className="text-xs text-zinc-500">正在对照全库已有词条，避免重复…</p>
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="px-3 py-2.5 text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-sm space-y-1.5"
            >
              <p>{error}</p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void load(false)}
                  className="underline cursor-pointer"
                >
                  重试
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeExpand()
                    setAiOpen(true)
                  }}
                  className="underline cursor-pointer"
                >
                  检查 AI 配置
                </button>
              </div>
            </div>
          )}

          {!loading && items.length === 0 && !error && (
            <div className="py-10 text-center space-y-1">
              <p className="text-xs text-zinc-500">还没有提案。</p>
              <p className="text-[11px] text-zinc-400">
                生成后逐条勾选想入库的概念，理由与简介会一起带进节点。
              </p>
            </div>
          )}

          {!loading &&
            items.map((it, idx) => {
              const on = picked.has(idx)
              const dom = domains.find((d) => d.id === it.domainId)
              return (
                <label
                  key={`${it.title}-${idx}`}
                  className={`flex gap-3 p-3 rounded-sm border cursor-pointer transition ${
                    on
                      ? 'border-emerald-500/50 bg-emerald-50/50 dark:bg-emerald-950/20'
                      : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100/60 dark:hover:bg-zinc-800/40'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggle(idx)}
                    className="mt-1 w-3.5 h-3.5 shrink-0 accent-emerald-600 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-zinc-900 dark:text-white">{it.title}</span>
                      {it.englishName && (
                        <span className="text-[10px] text-zinc-400 uppercase tracking-wide">{it.englishName}</span>
                      )}
                      <span
                        className="px-1.5 py-0.5 text-[10px] rounded-sm border"
                        style={{
                          color: dom?.color ?? '#087f5b',
                          borderColor: `${dom?.color ?? '#087f5b'}55`,
                          backgroundColor: `${dom?.color ?? '#087f5b'}12`,
                        }}
                      >
                        {it.domainLabel}
                      </span>
                      <span className="text-[10px] text-zinc-400">
                        {it.parentTitle ? `父级：${it.parentTitle}` : '顶级概念'}
                      </span>
                    </div>
                    <p className="text-[11px] text-emerald-800 dark:text-emerald-300 leading-relaxed">
                      关联理由：{it.reason || '（AI 未给出理由）'}
                    </p>
                    {it.summary && (
                      <p className="text-[11px] text-zinc-600 dark:text-zinc-300 leading-relaxed">{it.summary}</p>
                    )}
                    {it.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {it.tags.map((tg) => (
                          <span
                            key={tg}
                            className="px-1.5 py-0.5 text-[10px] bg-zinc-200/60 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 rounded-sm"
                          >
                            #{tg}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </label>
              )
            })}

          {warnings.length > 0 && (
            <div className="text-[10px] text-amber-700 dark:text-amber-300 space-y-0.5 pt-1">
              {warnings.map((w) => (
                <p key={w}>⚠ {w}</p>
              ))}
            </div>
          )}
          {hint && <p className="text-[10px] text-zinc-500">{hint}</p>}
        </div>

        <footer className="px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center gap-3">
          <div className="min-w-0 text-[10px] text-zinc-400">
            {provider ? `${provider}${model ? ` · ${model}` : ''}` : 'AI 提案需人工确认'}
            <span className="block text-zinc-400/80">可重复使用：再次打开会重新发散新分支。</span>
          </div>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPicked(new Set(items.map((_, i) => i)))}
              disabled={!items.length || picked.size === items.length}
              className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white underline cursor-pointer disabled:opacity-40 disabled:no-underline"
            >
              全选
            </button>
            <button
              type="button"
              onClick={() => setPicked(new Set())}
              disabled={!picked.size}
              className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white underline cursor-pointer disabled:opacity-40 disabled:no-underline"
            >
              清空
            </button>
            <button
              type="button"
              onClick={closeExpand}
              disabled={saving}
              className="px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={!canRun || chosen.length === 0 || saving}
              className="px-4 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? '入图中…' : `确认入图（${chosen.length}）`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
