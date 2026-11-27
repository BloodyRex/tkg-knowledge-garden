import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { t as tr } from '../i18n'
import { Icon } from './icons'
import type { KnowledgeNode } from '../types'

/**
 * 逐级浏览的词条选择器。
 *
 * 节点会持续增长，平铺下拉在几百个词条时无法使用。这里按层级下钻：
 * 领域根节点 → 子节点 → …，支持搜索直达、面包屑回跳。
 * 多选时已选词条以标签形式显示在选框内，点 × 移除。
 */
interface Props {
  nodes: KnowledgeNode[]
  /** single: 只保留一个 id；multi: 多选，值为 id 数组 */
  mode?: 'single' | 'multi'
  value: string[]
  onChange: (ids: string[]) => void
  /** 不可选（如自身与其后代） */
  excludeIds?: Set<string>
  /** 限定领域；不给则可在选择器里按领域筛选 */
  domainId?: string | null
  placeholder?: string
  disabled?: boolean
}

export default function NodePicker({
  nodes,
  mode = 'multi',
  value,
  onChange,
  excludeIds,
  domainId,
  placeholder = '',
  disabled = false,
}: Props) {
  const domains = useStore((s) => s.domains)
  const language = useStore((s) => s.language)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [domainFilter, setDomainFilter] = useState<string>('all')
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const childrenMap = useMemo(() => {
    const map = new Map<string, KnowledgeNode[]>()
    for (const n of nodes) {
      if (!n.parentId || !nodes.some((p) => p.id === n.parentId)) {
        const key = '__root__'
        map.set(key, [...(map.get(key) ?? []), n])
      } else {
        map.set(n.parentId, [...(map.get(n.parentId) ?? []), n])
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
    return map
  }, [nodes])

  const excluded = excludeIds ?? EMPTY
  const scope = useMemo(
    () =>
      nodes.filter(
        (n) =>
          !excluded.has(n.id) &&
          (!domainId || n.domainId === domainId) &&
          (domainId || domainFilter === 'all' || n.domainId === domainFilter),
      ),
    [nodes, excluded, domainId, domainFilter],
  )
  const scopeIds = useMemo(() => new Set(scope.map((n) => n.id)), [scope])

  const selected = value
    .map((id) => byId.get(id))
    .filter((n): n is KnowledgeNode => Boolean(n))

  const path = useMemo(() => {
    const chain: KnowledgeNode[] = []
    let cur = cursor ? byId.get(cursor) : undefined
    let guard = 0
    while (cur && guard < 100) {
      chain.unshift(cur)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
      guard += 1
    }
    return chain
  }, [cursor, byId])

  const roots = useMemo(() => {
    const raw = domainId
      ? scope.filter((n) => !n.parentId || !byId.has(n.parentId))
      : scope.filter(
          (n) =>
            !n.parentId ||
            !byId.has(n.parentId) ||
            (!scopeIds.has(n.parentId) && !domainId),
        )
    return raw.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }, [scope, scopeIds, byId, domainId])

  const levelNodes = cursor ? (childrenMap.get(cursor) ?? []).filter((n) => scopeIds.has(n.id)) : roots

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hit = scope.filter((n) =>
      [n.title, n.englishName, ...(n.tags ?? [])]
        .filter(Boolean)
        .some((t) => t.toLowerCase().includes(q)),
    )
    hit.sort((a, b) => {
      const at = a.title.toLowerCase()
      const bt = b.title.toLowerCase()
      const as = at === q ? 0 : at.startsWith(q) ? 1 : 2
      const bs = bt === q ? 0 : bt.startsWith(q) ? 1 : 2
      return as - bs || a.title.localeCompare(b.title, 'zh')
    })
    return hit.slice(0, 50)
  }, [query, scope])

  // 当前下钻位置失效（节点被删/被排除/换了领域）时回到根层
  useEffect(() => {
    if (cursor && (!byId.has(cursor) || !scopeIds.has(cursor))) setCursor(null)
  }, [cursor, byId, scopeIds])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (open) window.setTimeout(() => inputRef.current?.focus(), 20)
    else {
      setQuery('')
      setDomainFilter('all')
    }
  }, [open])

  const openPicker = () => {
    if (disabled) return
    if (!open) {
      const first = mode === 'single' && value[0] ? byId.get(value[0]) : undefined
      setCursor(first?.parentId ?? null)
    }
    setOpen((v) => !v)
  }

  const pick = (id: string) => {
    if (mode === 'single') {
      onChange([id])
      setOpen(false)
      return
    }
    if (value.includes(id)) onChange(value.filter((v) => v !== id))
    else onChange([...value, id])
  }

  const remove = (id: string) => {
    if (disabled) return
    onChange(value.filter((v) => v !== id))
  }

  const domainLabel = (id: string) => {
    const d = domains.find((x) => x.id === id)
    return d ? tLabel(d.label, language) : id
  }

  const pathLabel = (node: KnowledgeNode) => {
    const names: string[] = []
    let cur: KnowledgeNode | undefined = node
    let guard = 0
    while (cur && guard < 20) {
      names.unshift(cur.title)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
      guard += 1
    }
    return `${domainLabel(node.domainId)} / ${names.join(' / ')}`
  }

  const countChildren = (id: string) =>
    nodes.filter((n) => n.parentId === id && scopeIds.has(n.id)).length

  const row = (n: KnowledgeNode, showPath = false) => {
    const hasKids = countChildren(n.id) > 0
    const isSelected = value.includes(n.id)
    return (
      <div
        key={n.id}
        className="flex items-center gap-1 px-1.5 py-1 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/30 rounded-sm"
      >
        <button
          type="button"
          onClick={() => (hasKids && !showPath ? setCursor(n.id) : pick(n.id))}
          className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
          title={showPath ? pathLabel(n) : hasKids ? `进入「${n.title}」的下一级` : `选择「${n.title}」`}
        >
          {hasKids && !showPath ? (
            <Icon name="chevronRight" className="w-3 h-3 text-zinc-400 shrink-0" />
          ) : (
            <span className="w-3 shrink-0" />
          )}
          <span className="truncate text-xs text-zinc-800 dark:text-zinc-100">{n.title}</span>
          {hasKids && !showPath && (
            <span className="text-[10px] text-zinc-400 shrink-0">{countChildren(n.id)}</span>
          )}
          {showPath && (
            <span className="text-[10px] text-zinc-400 truncate">{domainLabel(n.domainId)}</span>
          )}
          {n.domainId === domainId && mode === 'single' && !showPath && (
            <span className="ml-auto text-[10px] text-zinc-400 shrink-0">{domainLabel(n.domainId)}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => pick(n.id)}
          aria-label={isSelected ? '取消选择' : '选择'}
          className={`shrink-0 p-1 rounded-sm cursor-pointer ${
            isSelected
              ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10'
              : 'text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-500/10'
          }`}
        >
          <Icon name={isSelected ? 'check' : 'plus'} className="w-3 h-3" />
        </button>
      </div>
    )
  }

  return (
    <div className="relative" ref={boxRef}>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openPicker()
          }
        }}
        className={`w-full min-h-[38px] px-2 py-1.5 text-sm bg-white dark:bg-zinc-800 border rounded-sm flex items-center gap-1.5 flex-wrap cursor-pointer transition ${
          open
            ? 'border-emerald-500 ring-2 ring-emerald-500/25'
            : 'border-zinc-300 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-600'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
      >
        {selected.length === 0 && (
          <span className="text-xs text-zinc-400 px-1 py-0.5">
            {placeholder || tr('选择词条', language)}
          </span>
        )}
        {selected.map((n) => (
          <span
            key={n.id}
            className="inline-flex items-center gap-1 max-w-full pl-1.5 pr-1 py-0.5 text-[11px] bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 border border-emerald-500/25 rounded-sm"
          >
            <span className="truncate">{n.title}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                remove(n.id)
              }}
              aria-label={`移除 ${n.title}`}
              className="p-0.5 text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-white cursor-pointer"
            >
              <Icon name="x" className="w-2.5 h-2.5" />
            </button>
          </span>
        ))}
        <Icon
          name="chevronRight"
          className={`w-3.5 h-3.5 ml-auto shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-90' : ''}`}
        />
      </div>

      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1 rounded-sm border border-zinc-300 dark:border-zinc-700 bg-[#fbfaf6] dark:bg-zinc-900 shadow-2xl">
          <div className="p-2 border-b border-zinc-200 dark:border-zinc-800">
            <div className="relative">
              <Icon
                name="search"
                className="w-3.5 h-3.5 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr('搜索词条（标题 / 英文 / 标签）', language)}
                className="w-full pl-7 pr-2 py-1.5 text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
            </div>
          </div>

          <div className="flex items-center gap-1 px-2 py-1.5 border-b border-zinc-200 dark:border-zinc-800 min-w-0">
            <button
              type="button"
              disabled={!cursor || !!query}
              onClick={() => setCursor(cursor ? byId.get(cursor)?.parentId ?? null : null)}
              className="p-0.5 rounded-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
              aria-label="返回上一级"
            >
              <Icon name="chevronLeft" className="w-3.5 h-3.5" />
            </button>
            <div className="flex items-center gap-0.5 min-w-0 text-[11px] text-zinc-500 dark:text-zinc-400 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setCursor(null)
                }}
                className={`px-0.5 whitespace-nowrap cursor-pointer hover:text-emerald-700 dark:hover:text-emerald-300 ${
                  !cursor && !query ? 'text-zinc-800 dark:text-zinc-100 font-medium' : ''
                }`}
              >
                {domainId ? domainLabel(domainId) : tr('全部词条', language)}
              </button>
              {!query &&
                path.map((p) => (
                  <span key={p.id} className="flex items-center gap-0.5 min-w-0">
                    <span className="text-zinc-300 dark:text-zinc-600">/</span>
                    <button
                      type="button"
                      onClick={() => setCursor(p.id)}
                      className={`px-0.5 truncate max-w-[7rem] cursor-pointer hover:text-emerald-700 dark:hover:text-emerald-300 ${
                        p.id === cursor ? 'text-zinc-800 dark:text-zinc-100 font-medium' : ''
                      }`}
                    >
                      {p.title}
                    </button>
                  </span>
                ))}
              {query && <span className="text-zinc-400">{tr('搜索结果', language)}</span>}
            </div>
            <span className="ml-auto shrink-0 text-[10px] text-zinc-400">
              {query
                ? `${searchResults.length} ${tr('条', language)}`
                : `${levelNodes.length} ${tr('个', language)}`}
            </span>
          </div>

          {!query && !domainId && (
            <div className="flex items-center gap-1 px-2 py-1.5 border-b border-zinc-200 dark:border-zinc-800 overflow-x-auto no-scrollbar">
              {[{ id: 'all', label: '全部领域' }, ...domains.filter((d) => d.id !== 'all')].map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setDomainFilter(d.id)
                    setCursor(null)
                  }}
                  className={`px-1.5 py-0.5 text-[10px] rounded-sm border whitespace-nowrap cursor-pointer ${
                    domainFilter === d.id
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  {tLabel(d.label, language)}
                </button>
              ))}
            </div>
          )}

          <div className="max-h-60 overflow-y-auto kg-scroll p-1">
            {(query ? searchResults : levelNodes).length === 0 ? (
              <div className="px-3 py-6 text-center text-[11px] text-zinc-400">
                {query ? tr('没有匹配的词条', language) : tr('这一层没有可选节点', language)}
                {!query && cursor && (
                  <button
                    type="button"
                    onClick={() => setCursor(byId.get(cursor)?.parentId ?? null)}
                    className="block mx-auto mt-1 underline text-emerald-700 dark:text-emerald-300 cursor-pointer"
                  >
                    {tr('返回上一级', language)}
                  </button>
                )}
              </div>
            ) : (
              (query ? searchResults : levelNodes).map((n) => row(n, !!query))
            )}
          </div>

          <div className="px-2 py-1.5 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-[10px] text-zinc-400">
            <span>
              {mode === 'multi'
                ? tr('点名称下钻点加号选择', language)
                : tr('点名称下钻点加号选定父级', language)}
            </span>
            {value.length > 0 ? (
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 underline cursor-pointer"
              >
                {mode === 'multi' ? `清空已选 ${value.length} 项` : '清除选择（无父级）'}
              </button>
            ) : (
              mode === 'multi' && <span className="text-emerald-700 dark:text-emerald-300">已选 0</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const EMPTY = new Set<string>()

function tLabel(label: string, lang: 'zh' | 'en') {
  return tr(label, lang)
}
