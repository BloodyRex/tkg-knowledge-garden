import { useRef, useState } from 'react'
import { useStore } from '../store'
import { api } from '../api'
import { t } from '../i18n'
import { Icon } from './icons'

export default function Header() {
  const domains = useStore((s) => s.domains)
  const nodes = useStore((s) => s.nodes)
  const domain = useStore((s) => s.domain)
  const mode = useStore((s) => s.mode)
  const language = useStore((s) => s.language)
  const queue = useStore((s) => s.queue)
  const query = useStore((s) => s.query)
  const tag = useStore((s) => s.tag)
  const theme = useStore((s) => s.theme)
  const setDomain = useStore((s) => s.setDomain)
  const setQuery = useStore((s) => s.setQuery)
  const setTag = useStore((s) => s.setTag)
  const toggleTheme = useStore((s) => s.toggleTheme)
  const toggleLanguage = useStore((s) => s.toggleLanguage)
  const openCapture = useStore((s) => s.openCapture)
  const setQueueOpen = useStore((s) => s.setQueueOpen)
  const resetDemo = useStore((s) => s.resetDemo)
  const showToast = useStore((s) => s.showToast)
  const refresh = useStore((s) => s.refresh)

  const [moreOpen, setMoreOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const tags = Array.from(new Set(nodes.flatMap((n) => n.tags || []))).sort()

  const isActive = (id: string) => domain === id && mode === 'tree'

  const handleExport = async () => {
    try {
      const data = await api.exportData()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `knowledge-garden-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      showToast('已导出 JSON 数据')
    } catch (e) {
      showToast(`导出失败：${(e as Error).message}`)
    }
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      const res = await api.importData(data)
      await refresh()
      showToast(`已导入 ${res.imported} 个词条`)
    } catch (err) {
      showToast(`导入失败：${(err as Error).message}`)
    } finally {
      e.target.value = ''
    }
  }

  const handleBackup = async () => {
    try {
      const res = await api.backup()
      showToast(`已创建备份：${res.name}`)
    } catch (e) {
      showToast(`备份失败：${(e as Error).message}`)
    }
  }

  const handleRestore = async () => {
    try {
      const { backups } = await api.backups()
      if (backups.length === 0) {
        showToast('暂无可用备份')
        return
      }
      const name = backups[0] // latest
      const ok = window.confirm(
        `确定要从备份「${name}」恢复吗？\n\n当前数据将被替换为备份内容（恢复前会自动备份当前数据，可从备份列表找回）。`,
      )
      if (!ok) return
      await api.restore(name)
      await refresh()
      showToast(`已从备份 ${name} 恢复`)
    } catch (e) {
      showToast(`恢复失败：${(e as Error).message}`)
    }
  }

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/70 dark:border-zinc-800/70 bg-[#f6f5f0] dark:bg-[#171a18]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
        {/* brand */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 bg-[#171916] dark:bg-[#087f5b] text-white flex items-center justify-center border-r-[5px] border-[#e23d28]">
            <Icon name="logo" className="w-4 h-4" />
          </div>
          <span className="font-semibold text-sm sm:text-base tracking-tight">TKG 万物知识图谱</span>
        </div>

        {/* actions */}
        <div className="flex items-center gap-2">
          <div className="relative hidden sm:block">
            <Icon name="search" className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜索词条或别名 ( / )', language)}
              className="w-44 lg:w-60 pl-8 pr-3 py-1.5 text-xs border rounded-sm bg-[#e8e6dc] dark:bg-[#232824] border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/35 transition"
            />
          </div>

          <button
            type="button"
            onClick={() => setQueueOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm cursor-pointer"
          >
            <span>{t('待整理', language)}</span>
            <span className="px-1.5 py-0.2 rounded-full text-[11px] bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
              {queue.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openCapture()}
            className="inline-flex items-center gap-1.5 text-white text-xs font-medium bg-[#171916] dark:bg-[#087f5b] px-3.5 py-1.5 rounded-sm hover:opacity-90 cursor-pointer"
          >
            <Icon name="plus" className="w-3.5 h-3.5" />
            <span>{t('添加词条', language)}</span>
          </button>

          <button
            type="button"
            onClick={() => useStore.getState().setAiOpen(true)}
            title="AI 模型配置（填 API Key 并测试连接）"
            className="px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-semibold rounded-sm cursor-pointer"
          >
            AI 配置
          </button>

          <button
            type="button"
            onClick={toggleLanguage}
            className="px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-semibold rounded-sm cursor-pointer"
          >
            {language === 'zh' ? '中 / EN' : 'EN / 中'}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label="切换深浅色"
            className="p-2 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 rounded-sm cursor-pointer"
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="w-3.5 h-3.5" />
          </button>

          {/* more menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen(!moreOpen)}
              className="p-2 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 rounded-sm cursor-pointer"
            >
              <Icon name="more" className="w-3.5 h-3.5" />
            </button>
            {moreOpen && (
              <div
                className="absolute right-0 mt-2 w-72 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4 space-y-4 z-40 rounded-sm shadow-xl"
                onMouseLeave={() => setMoreOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false)
                    useStore.getState().setSettingsOpen(true)
                  }}
                  className="w-full text-left px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  知识库设置（位置 / 导入 / 导出）
                </button>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      {t('按标签过滤', language)}
                    </span>
                    {tag && (
                      <button
                        type="button"
                        onClick={() => setTag('')}
                        className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        清除
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {tags.map((tg) => (
                      <button
                        key={tg}
                        type="button"
                        onClick={() => setTag(tag === tg ? '' : tg)}
                        className={`px-2 py-1 text-[11px] rounded-sm cursor-pointer transition ${
                          tag === tg
                            ? 'bg-emerald-600 text-white'
                            : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                        }`}
                      >
                        #{tg}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800 space-y-1">
                  <span className="block px-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    数据管理
                  </span>
                  <button
                    type="button"
                    onClick={handleExport}
                    className="w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer"
                  >
                    导出 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer"
                  >
                    导入 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBackup()}
                    className="w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer"
                  >
                    立即备份
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRestore()}
                    className="w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer"
                  >
                    从最近备份恢复
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                </div>
                <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false)
                      void resetDemo()
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer"
                  >
                    {t('恢复默认示例图谱', language)}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        </div>

        {/* domain nav — its own row: ten tabs (全部领域 + nine domains) never fit
            beside the search box, and a squeezed flex row hid them entirely. */}
        <nav className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {domains.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setDomain(d.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-sm border transition cursor-pointer whitespace-nowrap ${
                isActive(d.id)
                  ? 'bg-[#087f5b] text-white border-[#087f5b]'
                  : 'bg-[#f1f0e8] dark:bg-[#252c27] text-zinc-600 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-800'
              }`}
              style={isActive(d.id) ? undefined : { borderLeftColor: d.color, borderLeftWidth: 3 }}
            >
              {t(d.label, language)}
            </button>
          ))}
        </nav>
      </div>
    </header>
  )
}
