import { useMemo } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { getVisibleNodes } from '../graph/graphEngine'
import type { KnowledgeNode } from '../types'

export default function ListView() {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const mode = useStore((s) => s.mode)
  const networkDepth = useStore((s) => s.networkDepth)
  const collapsed = useStore((s) => s.collapsed)
  const selectedId = useStore((s) => s.selectedId)
  const tag = useStore((s) => s.tag)
  const query = useStore((s) => s.query)
  const showCrossDomain = useStore((s) => s.showCrossDomain)
  const view = useStore((s) => s.view)
  const favorites = useStore((s) => s.favorites)
  const language = useStore((s) => s.language)

  const select = useStore((s) => s.select)
  const toggleFavorite = useStore((s) => s.toggleFavorite)

  const visible = useMemo(() => {
    if (view === 'favorites') return nodes.filter((n) => favorites.has(n.id))
    return getVisibleNodes(nodes, { domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain })
  }, [nodes, view, favorites, domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain])

  const isFav = view === 'favorites'

  if (visible.length === 0) {
    return (
      <div className="h-full grid place-items-center">
        <div className="border border-dashed border-zinc-300 dark:border-zinc-800 p-12 text-center text-sm text-zinc-400 rounded">
          {t('暂无匹配的知识词条', language)}
        </div>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto kg-scroll">
      {isFav && (
        <div className="col-span-full border-b-2 border-zinc-900 dark:border-zinc-100 pb-3 mb-4">
          <div className="text-[10px] tracking-[.2em] text-zinc-400">RESEARCH SHELF</div>
          <h2 className="text-xl font-bold">{t('收藏词条', language)}</h2>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {visible.map((node) => (
          <Card key={node.id} node={node} domains={domains} language={language} selected={node.id === selectedId} fav={favorites.has(node.id)} onOpen={select} onFav={toggleFavorite} />
        ))}
      </div>
    </div>
  )
}

function Card({
  node,
  domains,
  language,
  selected,
  fav,
  onOpen,
  onFav,
}: {
  node: KnowledgeNode
  domains: ReturnType<typeof useStore.getState>['domains']
  language: 'zh' | 'en'
  selected: boolean
  fav: boolean
  onOpen: (id: string) => void
  onFav: (id: string) => void
}) {
  const dom = domains.find((d) => d.id === node.domainId)
  return (
    <article
      onClick={() => onOpen(node.id)}
      className={`group border p-4 rounded-sm transition-all duration-200 hover:-translate-y-0.5 cursor-pointer ${
        selected ? 'border-emerald-600 ring-1 ring-emerald-500/20' : 'border-zinc-200/90 dark:border-zinc-800'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
          <span className="w-2 h-2 rounded-full" style={{ background: dom?.color ?? '#555b60' }} />
          {t(dom?.label ?? '', language)}
        </span>
        <span className="text-[11px] text-zinc-400">{t(node.stage, language)}</span>
      </div>
      <h3 className="text-sm font-semibold text-zinc-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition">
        {language === 'en' ? node.englishName || node.title : node.title}
      </h3>
      <p className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 mt-1.5 leading-relaxed">{node.content}</p>
      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onFav(node.id)
          }}
          className="text-xs text-amber-700 dark:text-amber-300 cursor-pointer"
        >
          {fav ? '★' : '☆'} {language === 'en' ? 'Star' : '收藏'}
        </button>
      </div>
    </article>
  )
}
