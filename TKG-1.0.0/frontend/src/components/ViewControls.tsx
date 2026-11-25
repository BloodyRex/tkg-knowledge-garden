import { useMemo } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { getVisibleNodes } from '../graph/graphEngine'

export default function ViewControls() {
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
  const focusMode = useStore((s) => s.focusMode)
  const favorites = useStore((s) => s.favorites)
  const language = useStore((s) => s.language)

  const setDomain = useStore((s) => s.setDomain)
  const setMode = useStore((s) => s.setMode)
  const setView = useStore((s) => s.setView)
  const setNetworkDepth = useStore((s) => s.setNetworkDepth)
  const toggleCrossDomain = useStore((s) => s.toggleCrossDomain)
  const toggleFocus = useStore((s) => s.toggleFocus)

  const isLocal = mode === 'local'
  const isUniverse = domain === 'all' && mode === 'tree'

  const visibleCount = useMemo(
    () =>
      getVisibleNodes(nodes, { domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain })
        .length,
    [nodes, domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain],
  )

  const activeLabel = isLocal
    ? `${t('局部关联网络', language)} · ${networkDepth} ${t('阶', language)}`
    : isUniverse
      ? t('知识宇宙', language)
      : `${t(domains.find((d) => d.id === domain)?.label ?? '全部领域', language)} · ${t('分类树', language)}`

  const seg = (active: boolean, extra = '') =>
    `px-3 py-1 text-xs font-medium rounded-sm border cursor-pointer transition ${extra} ${
      active
        ? 'bg-[#087f5b] text-white border-[#087f5b]'
        : 'bg-[#f1f2ed] dark:bg-[#303832] text-[#303630] dark:text-[#f3f5ef] border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-700'
    }`

  const goUniverse = () => {
    setDomain('all')
    setMode('tree')
    setView('graph')
  }
  const goTree = () => {
    const target =
      domain === 'all'
        ? (nodes.find((n) => n.id === selectedId)?.domainId ?? nodes[0]?.domainId ?? 'natural-science')
        : domain
    setDomain(target)
    setMode('tree')
    setView('graph')
  }
  const goLocal = () => {
    setMode('local')
    setNetworkDepth(1)
    setView('graph')
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {/* view: graph / list / favorites */}
        <div className="inline-flex p-1 bg-white/90 dark:bg-zinc-900/90 border border-zinc-200/80 dark:border-zinc-800 rounded-sm gap-1">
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

        {/* mode: universe / tree / local */}
        <div className="inline-flex p-1 bg-white/90 dark:bg-zinc-900/90 border border-zinc-200/80 dark:border-zinc-800 rounded-sm gap-1">
          <button type="button" aria-pressed={isUniverse} onClick={goUniverse} className={seg(isUniverse)}>
            {t('知识宇宙', language)}
          </button>
          <button type="button" aria-pressed={!isLocal && !isUniverse} onClick={goTree} className={seg(!isLocal && !isUniverse)}>
            {t('分类树', language)}
          </button>
          <button type="button" aria-pressed={isLocal} onClick={goLocal} className={seg(isLocal)}>
            {t('局部网络', language)}
          </button>
        </div>

        {/* depth selector */}
        {isLocal && (
          <div className="inline-flex items-center gap-1 p-1 bg-white/90 dark:bg-zinc-900/90 border border-zinc-200/80 dark:border-zinc-800 rounded-sm">
            <span className="text-[10px] text-zinc-500 mr-1">{t('关联深度', language)}</span>
            {([1, 2] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={networkDepth === d}
                onClick={() => setNetworkDepth(d)}
                className={seg(networkDepth === d, 'px-2.5 py-0.5 text-[11px]')}
              >
                {d} {t('阶', language)}
              </button>
            ))}
          </div>
        )}

        {isUniverse && (
          <button
            type="button"
            aria-pressed={showCrossDomain}
            onClick={toggleCrossDomain}
            className={seg(showCrossDomain, 'px-2.5 py-1 text-[11px]')}
          >
            {t('跨领域关联', language)}
          </button>
        )}

        <button
          type="button"
          aria-pressed={focusMode}
          onClick={toggleFocus}
          className={seg(focusMode, 'px-2.5 py-1 text-[11px]')}
        >
          {t('聚焦当前节点', language)}
        </button>
      </div>

      <div className="flex items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
        <span className="hidden sm:inline">{activeLabel}{tag ? ` · #${tag}` : ''}</span>
        <span className="hidden sm:inline text-zinc-300 dark:text-zinc-700">•</span>
        <span>{visibleCount} {t('个知识节点', language)}</span>
      </div>
    </div>
  )
}
