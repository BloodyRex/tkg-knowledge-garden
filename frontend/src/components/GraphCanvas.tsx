import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { buildGraphSpec } from '../graph/graphEngine'
import { GraphAdapter } from '../graph/GraphAdapter'
import GraphContextMenu, { type GraphMenuTarget } from './GraphContextMenu'
import { t } from '../i18n' 

export default function GraphCanvas() {
  const containerRef = useRef<HTMLDivElement>(null)
  const adapterRef = useRef<GraphAdapter | null>(null)
  const [menu, setMenu] = useState<GraphMenuTarget | null>(null)
  const [zoom, setZoom] = useState(1)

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
  const focusMode = useStore((s) => s.focusMode)
  const theme = useStore((s) => s.theme)
  const language = useStore((s) => s.language)

  const select = useStore((s) => s.select)
  const deselect = useStore((s) => s.deselect)
  const setDomain = useStore((s) => s.setDomain)
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const handleEdgeClick = useStore((s) => s.handleEdgeClick)
  const linkNodes = useStore((s) => s.linkNodes)

  // Init adapter once.
  useEffect(() => {
    if (!containerRef.current) return
    const adapter = new GraphAdapter(containerRef.current, {
      onNodeClick: (id, additive) => {
        const selected = useStore.getState().selectedId
        // Ctrl/⌘ + 点击第二个节点：直接把两个节点用实线连起来
        if (additive && selected && selected !== id) {
          void linkNodes(selected, id).catch((e) =>
            useStore.getState().showToast((e as Error)?.message || '连线失败'),
          )
          return
        }
        select(id)
      },
      onHubClick: (domainId) => setDomain(domainId),
      onControlClick: (id) => toggleCollapse(id),
      onBackgroundClick: () => deselect(),
      onEdgeClick: (sourceId, targetId, kind) => handleEdgeClick(sourceId, targetId, kind),
      onNodeContextMenu: (id, x, y) => setMenu({ type: 'node', id, x, y }),
      onEdgeContextMenu: (sourceId, targetId, kind, lineStyle, x, y) =>
        setMenu({ type: 'edge', source: sourceId, target: targetId, kind, lineStyle, x, y }),
      onZoom: (z) => setZoom(z),
    })
    adapterRef.current = adapter
    return () => {
      adapter.destroy()
      adapterRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const spec = useMemo(
    () =>
      buildGraphSpec(
        nodes,
        domains,
        {
          domain,
          mode,
          networkDepth,
          collapsed,
          selectedId,
          tag,
          query,
          showCrossDomain,
        },
        language,
      ),
    [nodes, domains, domain, mode, networkDepth, collapsed, selectedId, tag, query, showCrossDomain, language],
  )

  useEffect(() => {
    adapterRef.current?.setGraph(spec, { domain, focusMode, dark: theme === 'dark', language })
  }, [spec, domain, focusMode, theme, language])

  // 数据或视图变化后，旧的右键目标可能已不存在
  useEffect(() => {
    setMenu(null)
  }, [nodes, domain, mode, language, theme])

  const handleResetLayout = () => {
    if (
      window.confirm(
        t('重置会清除共享图谱的全部手动位置调整（知识宇宙与分类树同时生效），确定继续吗', language),
      )
    ) {
      adapterRef.current?.resetLayout()
    }
  }

  return (
    <div className="relative h-full min-h-[560px] overflow-hidden select-none rounded border kg-canvas">
      {/* Cytoscape container: must be normal-flow with explicit size — cytoscape
          forces `position: relative` inline, which breaks `absolute inset-0`. */}
      <div ref={containerRef} className="w-full h-full" />

      {/* hint */}
      <div className="absolute bottom-4 left-4 flex items-center gap-2 px-3 py-1.5 bg-white/90 dark:bg-zinc-950/90 border border-zinc-200/80 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400 z-10 rounded-sm pointer-events-none">
        <span className="w-2 h-2 rounded-full bg-emerald-500" />
        <span>
          {t('点击节点查看详情 · 右键管理节点/连线 · Ctrl+点击两个节点可连线', language)}
        </span>
      </div>

      {/* zoom controls */}
      <div className="absolute bottom-4 right-4 flex items-center gap-1 p-1 bg-white/90 dark:bg-zinc-950/90 border border-zinc-200/80 dark:border-zinc-800 z-10 rounded-sm">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => adapterRef.current?.zoomOut()}
          className="w-7 h-7 flex items-center justify-center text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          −
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => adapterRef.current?.zoomReset()}
          className="px-2 h-7 flex items-center justify-center text-[11px] text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer tabular-nums"
          title={t('恢复 100% 缩放', language)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => adapterRef.current?.zoomIn()}
          className="w-7 h-7 flex items-center justify-center text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          +
        </button>
      </div>

      {/* layout restore / reset controls */}
      <div className="absolute bottom-16 right-4 flex items-center gap-1 p-1 bg-white/90 dark:bg-zinc-950/90 border border-zinc-200/80 dark:border-zinc-800 z-10 rounded-sm">
        <button
          type="button"
          onClick={() => adapterRef.current?.restoreLayout()}
          className="px-2 h-7 flex items-center justify-center text-[11px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          {t('恢复布局', language)}
        </button>
        <button
          type="button"
          onClick={handleResetLayout}
          className="px-2 h-7 flex items-center justify-center text-[11px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          {t('重置布局', language)}
        </button>
      </div>

      {menu && <GraphContextMenu target={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
