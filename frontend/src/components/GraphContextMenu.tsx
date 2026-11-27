import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import { t } from '../i18n'
import { Icon } from './icons'

export type GraphMenuTarget =
  | { type: 'node'; id: string; x: number; y: number }
  | {
      type: 'edge'
      source: string
      target: string
      kind: 'relation' | 'hierarchy'
      lineStyle: 'solid' | 'dashed'
      x: number
      y: number
    }

interface Props {
  target: GraphMenuTarget
  onClose: () => void
}

/**
 * 图谱右键菜单：节点管理（新增子/父/同级、删除、聚焦）与连线管理
 * （虚实切换、删除连线）。菜单只做交互编排，真正的写库走 store actions。
 */
export default function GraphContextMenu({ target, onClose }: Props) {
  const nodes = useStore((s) => s.nodes)
  const language = useStore((s) => s.language)
  const openCapture = useStore((s) => s.openCapture)
  const deleteNode = useStore((s) => s.deleteNode)
  const focusNode = useStore((s) => s.focusNode)
  const unlinkNodes = useStore((s) => s.unlinkNodes)
  const setEdgeStyle = useStore((s) => s.setEdgeStyle)
  const removeParentLink = useStore((s) => s.removeParentLink)
  const showToast = useStore((s) => s.showToast)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const node = target.type === 'node' ? nodes.find((n) => n.id === target.id) : undefined
  const source = target.type === 'edge' ? nodes.find((n) => n.id === target.source) : undefined
  const targetNode = target.type === 'edge' ? nodes.find((n) => n.id === target.target) : undefined

  const item =
    'w-full flex items-start gap-2 px-2.5 py-2 text-left rounded-sm cursor-pointer transition hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
  const title = 'text-xs font-medium text-zinc-800 dark:text-zinc-100'
  const desc = 'text-[10px] text-zinc-400 mt-0.5 leading-snug'

  const newChild = () => {
    if (!node) return
    openCapture(undefined, {
      domainId: node.domainId,
      parentId: node.id,
      relations: [node.id],
      hint: `新节点将作为「${node.title}」的子节点，并预填与它的关联。`,
    })
    onClose()
  }
  const newSibling = () => {
    if (!node) return
    openCapture(undefined, {
      domainId: node.domainId,
      parentId: node.parentId,
      relations: [node.id],
      hint: node.parentId
        ? `新节点与「${node.title}」同级，共用同一个父级，并预填与它的关联。`
        : `「${node.title}」没有父级，新节点会成为同领域的另一个根节点，并预填与它的关联。`,
    })
    onClose()
  }
  const newParent = () => {
    if (!node) return
    openCapture(undefined, {
      domainId: node.domainId,
      parentId: null,
      reparentId: node.id,
      relations: [node.id],
      hint: `新节点将成为「${node.title}」的独立父级${node.parentId ? '，原来的父级关系会解除' : ''}，并预填与它的关联。`,
    })
    onClose()
  }
  const newMiddle = () => {
    if (!node || !node.parentId) return
    openCapture(undefined, {
      domainId: node.domainId,
      parentId: node.parentId,
      reparentId: node.id,
      relations: [node.id],
      hint: `新节点会插入「${node.title}」与原父级之间，原父级变成新节点的父级，并预填与「${node.title}」的关联。`,
    })
    onClose()
  }
  const onDelete = () => {
    if (!node) return
    if (
      !window.confirm(
        `确定删除「${node.title}」？\n\n它的子节点不会被删除，会提升为上一级；所有关联连线也会同步解除。`,
      )
    )
      return
    onClose()
    void deleteNode(node.id).catch((e) => showToast((e as Error)?.message || '删除失败'))
  }
  const onFocus = () => {
    if (!node) return
    onClose()
    focusNode(node.id)
  }

  const toggleLine = () => {
    if (!target || target.type !== 'edge') return
    const next = target.lineStyle === 'solid' ? 'dashed' : 'solid'
    onClose()
    void setEdgeStyle(target.source, target.target, target.kind, next).catch((e) =>
      showToast((e as Error)?.message || '切换连线样式失败'),
    )
  }
  const removeEdge = () => {
    if (target.type !== 'edge' || !source || !targetNode) return
    if (target.kind === 'relation') {
      if (!window.confirm(`确定删除「${source.title}」↔「${targetNode.title}」这条关联连线？\n\n只会删除连线，不会删除词条。`))
        return
      onClose()
      void unlinkNodes(source.id, targetNode.id).catch((e) =>
        showToast((e as Error)?.message || '删除连线失败'),
      )
    } else {
      if (
        !window.confirm(
          `确定删除「${source.title}」→「${targetNode.title}」这条层级连线？\n\n「${targetNode.title}」会变成根节点，不会被删除。`,
        )
      )
        return
      onClose()
      void removeParentLink(targetNode.id).catch((e) =>
        showToast((e as Error)?.message || '删除层级连线失败'),
      )
    }
  }

  const left = Math.max(8, Math.min(target.x, window.innerWidth - 268))
  const top = Math.max(8, Math.min(target.y, window.innerHeight - 340))

  return (
    <div
      ref={boxRef}
      className="fixed z-[60] w-64 rounded-md border border-zinc-300 dark:border-zinc-700 bg-[#fbfaf6] dark:bg-zinc-900 shadow-2xl overflow-hidden"
      style={{ left, top, maxHeight: 'calc(100vh - 16px)' }}
      role="menu"
    >
      {target.type === 'node' && node ? (
        <>
          <div className="px-3 py-2 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-zinc-400">{t('节点操作', language)}</span>
              <span className="ml-auto text-[10px] text-zinc-400 truncate max-w-[9rem]">{node.title}</span>
            </div>
          </div>
          <div className="p-1 space-y-0.5">
            <button type="button" onClick={onFocus} className={item}>
              <Icon name="crosshair" className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0" />
              <span>
                <span className={title}>{t('聚焦当前节点', language)}</span>
                <span className={desc}>{t('以它为中心展示周边节点', language)}</span>
              </span>
            </button>
            <button type="button" onClick={newChild} className={item}>
              <Icon name="child" className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0" />
              <span>
                <span className={title}>{t('新增子节点', language)}</span>
                <span className={desc}>{t('以此节点作为父节点', language)}</span>
              </span>
            </button>
            <button type="button" onClick={newSibling} className={item}>
              <Icon name="plus" className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0" />
              <span>
                <span className={title}>{t('新增同级节点', language)}</span>
                <span className={desc}>{t('和此节点共用同一个父级', language)}</span>
              </span>
            </button>
            <button type="button" onClick={newParent} className={item}>
              <Icon name="parent" className="w-3.5 h-3.5 mt-0.5 text-sky-600 shrink-0" />
              <span>
                <span className={title}>{t('新增父节点（独立支系）', language)}</span>
                <span className={desc}>{t('新建一个父级此节点移到它下面', language)}</span>
              </span>
            </button>
            {node.parentId && (
              <button type="button" onClick={newMiddle} className={item}>
                <Icon name="insert" className="w-3.5 h-3.5 mt-0.5 text-sky-600 shrink-0" />
                <span>
                  <span className={title}>{t('新增中间父节点', language)}</span>
                  <span className={desc}>{t('插在此节点与原父级之间保留原层级', language)}</span>
                </span>
              </button>
            )}
          </div>
          <div className="p-1 border-t border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={onDelete}
              className="w-full flex items-start gap-2 px-2.5 py-2 text-left rounded-sm cursor-pointer text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Icon name="trash" className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                <span className="text-xs font-medium">{t('删除此节点', language)}</span>
                <span className="text-[10px] text-rose-400/80 mt-0.5 block">{t('子节点提升一级操作前会再次确认', language)}</span>
              </span>
            </button>
          </div>
        </>
      ) : target.type === 'edge' ? (
        <>
          <div className="px-3 py-2 border-b border-zinc-200 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">
              {target.kind === 'relation' ? t('关联连线', language) : t('层级连线', language)}
            </div>
            <div className="text-[11px] text-zinc-700 dark:text-zinc-200 truncate mt-0.5">
              {source?.title ?? target.source}
              <span className="text-zinc-400 mx-1">{target.kind === 'relation' ? '↔' : '→'}</span>
              {targetNode?.title ?? target.target}
            </div>
          </div>
          <div className="p-1 space-y-0.5">
            <button type="button" onClick={toggleLine} className={item}>
              <Icon
                name={target.lineStyle === 'solid' ? 'dashed' : 'line'}
                className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0"
              />
              <span>
                <span className={title}>
                  {target.lineStyle === 'solid' ? t('改为虚线', language) : t('改为实线', language)}
                </span>
                <span className={desc}>{target.lineStyle === 'solid' ? t('当前为实线', language) : t('当前为虚线', language)}</span>
              </span>
            </button>
            <button
              type="button"
              onClick={removeEdge}
              className="w-full flex items-start gap-2 px-2.5 py-2 text-left rounded-sm cursor-pointer text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Icon name="unlink" className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                <span className="text-xs font-medium">{t('删除此连线', language)}</span>
                <span className="text-[10px] text-rose-400/80 mt-0.5 block">
                  {target.kind === 'relation'
                    ? t('只删连线不删词条', language)
                    : language === 'zh'
                      ? '子节点会变成根节点'
                      : 'The child becomes a root node'}
                </span>
              </span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
