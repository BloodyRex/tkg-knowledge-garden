import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'
import MarkdownLite from './MarkdownLite'
import type { KnowledgeNode } from '../types'

/** 按词条名生成维基百科条目链接（与后端 store.wiki_url 保持一致）。 */
function wikiUrl(title: string, lang: 'zh' | 'en' = 'zh') {
  const slug = (title || '').trim().replace(/ /g, '_')
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(slug)}`
}

function defaultNotes(node: KnowledgeNode) {
  const lines = [`1. 维基百科：[${node.title}](${wikiUrl(node.title)})`]
  if (node.englishName) {
    lines.push(`2. English Wikipedia：[${node.englishName}](${wikiUrl(node.englishName, 'en')})`)
  }
  lines.push(`${lines.length + 1}. 关键问题：`)
  lines.push(`${lines.length + 1}. `)
  return lines.join('\n')
}

export default function DetailCard() {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const selectedId = useStore((s) => s.selectedId)
  const drawerOpen = useStore((s) => s.drawerOpen)
  const language = useStore((s) => s.language)
  const favorites = useStore((s) => s.favorites)

  const select = useStore((s) => s.select)
  const setDrawerOpen = useStore((s) => s.setDrawerOpen)
  const focusNode = useStore((s) => s.focusNode)
  const toggleFavorite = useStore((s) => s.toggleFavorite)
  const openCapture = useStore((s) => s.openCapture)
  const openExpand = useStore((s) => s.openExpand)
  const updateNode = useStore((s) => s.updateNode)
  const deleteNode = useStore((s) => s.deleteNode)

  const node = nodes.find((n) => n.id === selectedId)
  const dom = domains.find((d) => d.id === node?.domainId)
  const open = drawerOpen && !!node

  // --- 研究笔记（本地编辑 → 显式保存，避免每敲一个字就写盘） --------------
  const [editingNotes, setEditingNotes] = useState(false)
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState(false)
  const [savingNotes, setSavingNotes] = useState(false)
  const [notesError, setNotesError] = useState('')
  const [showAllRelated, setShowAllRelated] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setEditingNotes(false)
    setDraft(node?.notes ?? '')
    setPreview(false)
    setNotesError('')
    setShowAllRelated(false)
  }, [selectedId, node?.notes])

  if (!node) return null

  const relatedIds = new Set<string>([...(node.relations || [])])
  nodes.forEach((n) => {
    if ((n.relations || []).includes(node.id) || n.parentId === node.id || node.parentId === n.id) {
      relatedIds.add(n.id)
    }
  })
  relatedIds.delete(node.id)
  const related = nodes.filter((n) => relatedIds.has(n.id))
  const visibleRelated = showAllRelated ? related : related.slice(0, 10)

  const title =
    language === 'en' && node.englishName
      ? `${node.englishName} (${node.title})`
      : node.englishName
        ? `${node.title} (${node.englishName})`
        : node.title

  const dirty = draft !== (node.notes ?? '')

  const startEditing = () => {
    setDraft(node.notes?.trim() ? node.notes : defaultNotes(node))
    setEditingNotes(true)
    setPreview(false)
    setNotesError('')
    window.setTimeout(() => taRef.current?.focus(), 30)
  }

  const cancelEditing = () => {
    setDraft(node.notes ?? '')
    setEditingNotes(false)
    setPreview(false)
    setNotesError('')
  }

  const saveNotes = async () => {
    if (!node || savingNotes) return
    setSavingNotes(true)
    setNotesError('')
    try {
      await updateNode(node.id, { notes: draft })
      setEditingNotes(false)
      setPreview(false)
    } catch (e) {
      setNotesError((e as Error)?.message || '笔记保存失败，请重试')
    } finally {
      setSavingNotes(false)
    }
  }

  const insertAtCursor = (snippet: string, selectOffset?: { from: number; to: number }) => {
    const ta = taRef.current
    if (!ta) {
      setDraft((d) => d + snippet)
      return
    }
    const start = ta.selectionStart ?? draft.length
    const end = ta.selectionEnd ?? start
    const next = draft.slice(0, start) + snippet + draft.slice(end)
    setDraft(next)
    window.requestAnimationFrame(() => {
      ta.focus()
      if (selectOffset) ta.setSelectionRange(start + selectOffset.from, start + selectOffset.to)
      else ta.setSelectionRange(start + snippet.length, start + snippet.length)
    })
  }

  const insertNumbered = () => {
    const nums = draft
      .split('\n')
      .map((line) => Number(line.match(/^\s*(\d+)[.)]\s/)?.[1] ?? 0))
      .filter((n) => n > 0)
    const next = (nums.length ? Math.max(...nums) : 0) + 1
    const needsBreak = draft.length > 0 && !draft.endsWith('\n')
    insertAtCursor(`${needsBreak ? '\n' : ''}${next}. `)
  }

  const insertLink = () => {
    const ta = taRef.current
    const start = ta?.selectionStart ?? draft.length
    const end = ta?.selectionEnd ?? start
    const label = draft.slice(start, end).trim() || '链接文字'
    const snippet = `[${label}](https://)`
    insertAtCursor(snippet, { from: label.length + 3, to: label.length + 11 })
  }

  const insertWikiLink = () => {
    insertAtCursor(`[${node.title}](${wikiUrl(node.title)})`)
  }

  const insertDefault = () => {
    if (draft.trim() && !window.confirm('用默认模板替换当前笔记内容？')) return
    setDraft(defaultNotes(node))
    setEditingNotes(true)
    setPreview(false)
  }

  const onNotesKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void saveNotes()
    }
  }

  const onDelete = () => {
    if (window.confirm(`确定移除「${node.title}」？其子节点会提升一级，关联连线同步解除。`)) {
      void deleteNode(node.id)
    }
  }

  const toolBtn =
    'px-2 py-1 text-[10px] border border-zinc-300 dark:border-zinc-700 rounded-sm text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed'

  return (
    <aside
      className={`fixed top-16 right-3 bottom-3 w-[calc(100vw-1.5rem)] sm:w-96 p-5 z-30 flex flex-col rounded border bg-[#fbfaf6] dark:bg-[#202521] border-zinc-300 dark:border-zinc-700 shadow-xl transition-all duration-200 ${
        open ? 'translate-x-0 opacity-100' : 'translate-x-[115%] opacity-0 pointer-events-none'
      }`}
    >
      <div className="space-y-4 overflow-y-auto pr-1 kg-scroll">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-sm">
                {t(dom?.label ?? '领域', language)}
              </span>
              <span className="text-[11px] text-zinc-400">{t(node.stage, language)}</span>
            </div>
            <h2 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-white break-words pt-1">{title}</h2>
          </div>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            className="p-1.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm cursor-pointer"
            aria-label={language === 'zh' ? '关闭详情' : 'Close details'}
          >
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>

        {node.englishName && (
          <p className="text-[11px] tracking-wider text-zinc-400 uppercase -mt-2">{node.englishName}</p>
        )}

        {/* 维基百科：按词条名固定匹配，随时可去查原始条目 */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] -mt-1">
          <span className="inline-flex items-center gap-1 text-zinc-400">
            <Icon name="book" className="w-3 h-3" />
            {t('维基百科', language)}
          </span>
          <a
            href={wikiUrl(node.title)}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 border border-zinc-300 dark:border-zinc-700 rounded-sm text-zinc-600 dark:text-zinc-300 hover:border-emerald-500/60 hover:text-emerald-700 dark:hover:text-emerald-300"
            title={
              language === 'zh'
                ? `在中文维基百科查看「${node.title}」`
                : `Open “${node.title}” on Chinese Wikipedia`
            }
          >
            {t('中文条目', language)}
            <Icon name="arrowUpRight" className="w-2.5 h-2.5" />
          </a>
          {node.englishName && (
            <a
              href={wikiUrl(node.englishName, 'en')}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 border border-zinc-300 dark:border-zinc-700 rounded-sm text-zinc-600 dark:text-zinc-300 hover:border-emerald-500/60 hover:text-emerald-700 dark:hover:text-emerald-300"
            >
              EN
              <Icon name="arrowUpRight" className="w-2.5 h-2.5" />
            </a>
          )}
        </div>

        {/* AI 知识扩展：显著位置、可反复点击 */}
        <button
          type="button"
          onClick={() => openExpand(node.id)}
          className="w-full text-left px-3 py-2.5 rounded-sm border border-emerald-500/40 dark:border-emerald-700/70 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 transition flex items-center gap-2.5 cursor-pointer"
        >
          <span className="w-7 h-7 shrink-0 rounded-sm bg-emerald-600 text-white flex items-center justify-center">
            <Icon name="sparkle" className="w-3.5 h-3.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-emerald-900 dark:text-emerald-100">{t('AI 知识扩展', language)}</span>
            <span className="block text-[10px] text-emerald-800/70 dark:text-emerald-300/80">
              {t('从这个词条发散图中没有的概念 · 确认后入图 · 可反复使用', language)}
            </span>
          </span>
          <Icon name="chevronRight" className="w-3.5 h-3.5 text-emerald-700/60 dark:text-emerald-300/60 shrink-0" />
        </button>

        <p
          className="text-sm text-zinc-700 dark:text-zinc-200 leading-relaxed whitespace-pre-line border-l-4 pl-3"
          style={{ borderColor: dom?.color ?? '#087f5b' }}
        >
          {node.content || t('（暂无简介）', language)}
        </p>

        {(node.tags?.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {node.tags.map((tg) => (
              <span key={tg} className="px-2.5 py-0.5 text-[11px] bg-zinc-200/60 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-sm">
                #{tg}
              </span>
            ))}
          </div>
        )}

        <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{t('关联节点', language)}</span>
            <button
              type="button"
              onClick={() => focusNode(node.id)}
              className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
            >
              {t('在分类树中定位 →', language)}
            </button>
          </div>
          {related.length === 0 ? (
            <p className="text-xs text-zinc-400">{t('暂无直接关联词条', language)}</p>
          ) : (
            <div className="space-y-1.5">
              {visibleRelated.map((rn) => (
                <button
                  key={rn.id}
                  type="button"
                  onClick={() => select(rn.id)}
                  className="w-full flex items-center justify-between px-3 py-2 text-xs bg-zinc-100/80 dark:bg-zinc-800/70 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-zinc-700 dark:text-zinc-200 rounded-sm transition cursor-pointer"
                >
                  <span className="truncate font-medium">{language === 'en' ? rn.englishName || rn.title : rn.title}</span>
                  <span className="text-[11px] text-zinc-400 shrink-0 ml-2">{t('查看', language)}</span>
                </button>
              ))}
              {related.length > 10 && (
                <button
                  type="button"
                  onClick={() => setShowAllRelated((v) => !v)}
                  className="w-full py-1 text-[11px] text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                >
                  {showAllRelated
                    ? t('收起', language)
                    : language === 'zh'
                      ? `展开全部 ${related.length} 个`
                      : `Show all ${related.length}`}
                </button>
              )}
            </div>
          )}
        </div>

        {/* --- 研究笔记 -------------------------------------------------- */}
        <div className="pt-3 border-t border-zinc-200/70 dark:border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              <Icon name="book" className="w-3 h-3" />
              {t('研究笔记', language)}
            </span>
            {!editingNotes ? (
              <button type="button" onClick={startEditing} className={toolBtn}>
                {node.notes?.trim() ? t('编辑笔记', language) : t('开始记录', language)}
              </button>
            ) : (
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setPreview((v) => !v)} className={toolBtn}>
                  {preview ? t('继续写', language) : t('预览', language)}
                </button>
                <button type="button" onClick={cancelEditing} disabled={savingNotes} className={toolBtn}>
                  {t('取消', language)}
                </button>
                <button
                  type="button"
                  onClick={() => void saveNotes()}
                  disabled={savingNotes || !dirty}
                  className="px-2.5 py-1 text-[10px] font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {savingNotes ? t('保存中…', language) : t('保存', language)}
                </button>
              </div>
            )}
          </div>

          {!editingNotes ? (
            node.notes?.trim() ? (
              <div className="rounded-sm border border-zinc-200/80 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/40 p-3">
                <MarkdownLite text={node.notes} />
              </div>
            ) : (
              <div className="rounded-sm border border-dashed border-zinc-300 dark:border-zinc-700 p-3 space-y-2">
                <p className="text-[10px] text-zinc-400">{t('默认模板已按词条名匹配维基百科条目，点「开始记录」即可编辑。', language)}</p>
                <div className="opacity-70">
                  <MarkdownLite text={defaultNotes(node)} />
                </div>
              </div>
            )
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={insertNumbered}
                  disabled={preview}
                  className={toolBtn}
                >
                  {t('① 编号', language)}
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={insertLink}
                  disabled={preview}
                  className={toolBtn}
                >
                  <Icon name="link" className="w-3 h-3 inline mr-0.5" />
                  {t('超链接', language)}
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={insertWikiLink}
                  disabled={preview}
                  className={toolBtn}
                >
                  {t('维基链接', language)}
                </button>
                <button type="button" onClick={insertDefault} disabled={preview} className={toolBtn}>
                  {t('默认模板', language)}
                </button>
                <span className="ml-auto text-[10px] text-zinc-400">Ctrl/⌘ + Enter 保存</span>
              </div>
              {preview ? (
                <div className="min-h-[9rem] rounded-sm border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-3">
                  <MarkdownLite text={draft} />
                </div>
              ) : (
                <textarea
                  ref={taRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onNotesKeyDown}
                  rows={9}
                  placeholder={'1. 维基百科：…\n2. 我的问题：…\n3. '}
                  className="w-full px-3 py-2 text-xs leading-relaxed font-mono bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30 resize-y"
                />
              )}
              {notesError && (
                <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
                  {notesError}
                </p>
              )}
              {dirty && <p className="text-[10px] text-amber-700 dark:text-amber-300">有未保存的修改</p>}
            </div>
          )}
        </div>
      </div>

      <div className="pt-4 mt-3 border-t border-zinc-200/70 dark:border-zinc-800 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => toggleFavorite(node.id)}
          className="py-2 px-3 text-xs font-medium border border-amber-400/70 text-amber-700 dark:text-amber-300 rounded-sm cursor-pointer"
        >
          {favorites.has(node.id) ? '★' : '☆'}
        </button>
        <button
          type="button"
          onClick={() => openCapture(node.id)}
          className="flex-1 py-2 px-3 text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm cursor-pointer"
        >
          {t('编辑', language)}
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="py-2 px-2.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-sm cursor-pointer"
        >
          {t('移除', language)}
        </button>
      </div>
    </aside>
  )
}
