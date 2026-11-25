import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'

export default function DetailCard() {
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const selectedId = useStore((s) => s.selectedId)
  const drawerOpen = useStore((s) => s.drawerOpen)
  const language = useStore((s) => s.language)
  const favorites = useStore((s) => s.favorites)

  const select = useStore((s) => s.select)
  const setDrawerOpen = useStore((s) => s.setDrawerOpen)
  const setMode = useStore((s) => s.setMode)
  const setView = useStore((s) => s.setView)
  const toggleFavorite = useStore((s) => s.toggleFavorite)
  const openCapture = useStore((s) => s.openCapture)
  const deleteNode = useStore((s) => s.deleteNode)
  const showToast = useStore((s) => s.showToast)

  const node = nodes.find((n) => n.id === selectedId)
  const dom = domains.find((d) => d.id === node?.domainId)
  const open = drawerOpen && !!node

  if (!node) return null

  const relatedIds = new Set<string>([...(node.relations || [])])
  nodes.forEach((n) => {
    if ((n.relations || []).includes(node.id) || n.parentId === node.id || node.parentId === n.id) {
      relatedIds.add(n.id)
    }
  })
  relatedIds.delete(node.id)
  const related = nodes.filter((n) => relatedIds.has(n.id))

  const title =
    language === 'en' && node.englishName
      ? `${node.englishName} (${node.title})`
      : node.englishName
        ? `${node.title} (${node.englishName})`
        : node.title

  const onDelete = () => {
    if (window.confirm(`确定移除「${node.title}」？其子节点将提升为根节点，关联连线也会同步解除。`)) {
      void deleteNode(node.id)
    }
  }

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
            aria-label="关闭详情"
          >
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>

        {node.englishName && (
          <p className="text-[11px] tracking-wider text-zinc-400 uppercase -mt-2">{node.englishName}</p>
        )}

        <p className="text-sm text-zinc-700 dark:text-zinc-200 leading-relaxed whitespace-pre-line border-l-4 pl-3" style={{ borderColor: dom?.color ?? '#087f5b' }}>
          {node.content || '（暂无简介）'}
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
              onClick={() => {
                setMode('local')
                setView('graph')
              }}
              className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
            >
              {t('聚焦局部网络 →', language)}
            </button>
          </div>
          {related.length === 0 ? (
            <p className="text-xs text-zinc-400">{t('暂无直接关联词条', language)}</p>
          ) : (
            <div className="space-y-1.5">
              {related.map((rn) => (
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
            </div>
          )}
        </div>
      </div>

      <div className="pt-4 mt-3 border-t border-zinc-200/70 dark:border-zinc-800 flex items-center justify-between gap-2">
        {/* Phase 3：真实 AI 尚未接入，这里是明确禁用的占位，不再假装执行成功。 */}
        <button
          type="button"
          disabled
          title="AI 辅助将在下一阶段接入"
          className="flex-1 py-2 px-3 text-xs font-medium bg-zinc-200 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500 rounded-sm cursor-not-allowed"
        >
          {t('AI 辅助（下一阶段接入）', language)}
        </button>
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
          className="py-2 px-3 text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm cursor-pointer"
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
