// 图谱工具条 —— 直接浮在「显示区域内」的一行：视图切换 + 搜索 + 待整理 + 添加词条。
//
// 为什么放在画布里：这几个操作和图谱是「同一件事」（看什么 / 找什么 / 加什么），
// 放到顶部第三行会让人眼睛在页面上下移动；贴在画布上边缘可以一眼扫到。
// 顶部因此只剩两行：① 身份 + 设置 ② 九域导航。
import { useMemo } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'
import { getVisibleNodes } from '../graph/graphEngine'

export default function ViewControls({ overlay = false }: { overlay?: boolean }) {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const mode = useStore((s) => s.mode)
  const view = useStore((s) => s.view)
  const networkDepth = useStore((s) => s.networkDepth)
  const collapsed = useStore((s) => s.collapsed)
  const selectedId = useStore((s) => s.selectedId)
  const tag = useStore((s) => s.tag)
  const query = useStore((s) => s.query)
  const showCrossDomain = useStore((s) => s.showCrossDomain)
  const favorites = useStore((s) => s.favorites)
  const language = useStore((s) => s.language)
  const queue = useStore((s) => s.queue)

  const setDomain = useStore((s) => s.setDomain)
  const setView = useStore((s) => s.setView)
  const setQuery = useStore((s) => s.setQuery)
  const openCapture = useStore((s) => s.openCapture)
  const setQueueOpen = useStore((s) => s.setQueueOpen)

  const isUniverse = domain === 'all'

  const visibleCount = useMemo(
    () =>
      getVisibleNodes(nodes, { domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain })
        .length,
    [nodes, domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain],
  )

  const activeLabel = isUniverse
    ? t('知识宇宙', language)
    : `${t(domains.find((d) => d.id === domain)?.label ?? '全部领域', language)} · ${t('分类树', language)}`

  const seg = (active: boolean, extra = '') =>
    `px-2.5 py-1 text-xs font-medium rounded-sm border cursor-pointer transition ${extra} ${
      active
        ? 'bg-[#087f5b] text-white border-[#087f5b]'
        : 'bg-[#f1f2ed] dark:bg-[#303832] text-[#303630] dark:text-[#f3f5ef] border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-700'
    }`

  return (
    <div
      className={`flex flex-wrap items-center gap-2 ${
        overlay
          ? 'px-2 py-1.5 bg-[#f6f5f0]/95 dark:bg-[#171a18]/95 backdrop-blur-sm border border-zinc-200/80 dark:border-zinc-800 rounded-sm shadow-sm'
          : ''
      }`}
    >
      {/* 导航 + 视图：知识宇宙 / 动态图谱 / 精简列表 / 收藏 归为同一类 */}
      <div className="inline-flex p-1 bg-white/90 dark:bg-zinc-900/90 border border-zinc-200/80 dark:border-zinc-800 rounded-sm gap-1">
        <button
          type="button"
          onClick={() => setDomain('all')}
          aria-pressed={isUniverse}
          className={seg(isUniverse)}
        >
          {t('知识宇宙', language)}
        </button>
        <span className="w-px my-0.5 bg-zinc-300/70 dark:bg-zinc-700" aria-hidden="true" />
        <button type="button" onClick={() => setView('graph')} className={seg(view === 'graph')}>
          {t('动态图谱', language)}
        </button>
        <button type="button" onClick={() => setView('list')} className={seg(view === 'list')}>
          {t('精简列表', language)}
        </button>
        <button type="button" onClick={() => setView('favorites')} className={seg(view === 'favorites')}>
          ★ {t('收藏', language)} <span className="opacity-70">{favorites.size}</span>
        </button>
      </div>

      <span className="w-px h-5 bg-zinc-300/70 dark:bg-zinc-700" aria-hidden="true" />

      {/* 搜索 */}
      <div className="relative">
        <Icon name="search" className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('搜索词条或别名 ( / )', language)}
          className="w-40 lg:w-56 pl-8 pr-2 py-1 text-xs border rounded-sm bg-white/95 dark:bg-[#232824] border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/35 transition"
        />
      </div>

      {/* 待整理 */}
      <button
        type="button"
        onClick={() => setQueueOpen(true)}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border border-zinc-300 dark:border-zinc-700 bg-white/95 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm cursor-pointer"
      >
        <span>{t('待整理', language)}</span>
        <span className="px-1.5 rounded-full text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
          {queue.length}
        </span>
      </button>

      {/* 添加词条 */}
      <button
        type="button"
        onClick={() => openCapture()}
        className="inline-flex items-center gap-1.5 text-white text-xs font-medium bg-[#171916] dark:bg-[#087f5b] px-2.5 py-1 rounded-sm hover:opacity-90 cursor-pointer"
      >
        <Icon name="plus" className="w-3.5 h-3.5" />
        <span>{t('添加词条', language)}</span>
      </button>

      {/* 当前语境 + 规模（窄屏隐藏，避免把第二行挤成两行） */}
      <div className="ml-1 hidden xl:flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
        <span className="hidden lg:inline">{activeLabel}{tag ? ` · #${tag}` : ''}</span>
        <span className="hidden lg:inline text-zinc-300 dark:text-zinc-700">•</span>
        <span>{visibleCount} {t('个知识节点', language)}</span>
      </div>
    </div>
  )
}
