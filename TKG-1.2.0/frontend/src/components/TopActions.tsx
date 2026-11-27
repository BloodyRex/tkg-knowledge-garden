// 右上角设置组（AI 配置 / 语言 / 主题 / 更多）—— 移到第二行右侧，第一行只留品牌。
import { useRef, useState } from 'react'
import { useStore } from '../store'
import { api } from '../api'
import { t } from '../i18n'
import { Icon } from './icons'

export default function TopActions() {
  const language = useStore((s) => s.language)
  const theme = useStore((s) => s.theme)
  const toggleTheme = useStore((s) => s.toggleTheme)
  const toggleLanguage = useStore((s) => s.toggleLanguage)
  const openOnboarding = useStore((s) => s.openOnboarding)
  const resetDemo = useStore((s) => s.resetDemo)
  const showToast = useStore((s) => s.showToast)
  const refresh = useStore((s) => s.refresh)

  const [moreOpen, setMoreOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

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
      const name = backups[0]
      const ok = window.confirm(`确定要从备份「${name}」恢复吗？\n\n当前数据将被替换，恢复前会自动备份当前数据。`)
      if (!ok) return
      await api.restore(name)
      await refresh()
      showToast(`已从备份 ${name} 恢复`)
    } catch (e) {
      showToast(`恢复失败：${(e as Error).message}`)
    }
  }

  const item =
    'w-full text-left px-3 py-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-sm transition cursor-pointer'
  const box =
    'px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-semibold rounded-sm cursor-pointer'

  return (
    <div className="flex items-center gap-2 shrink-0">
      <button type="button" onClick={() => useStore.getState().setAiOpen(true)} title={t('AI 模型配置（填 API Key 并测试连接）', language)} className={box}>
        {t('AI 配置', language)}
      </button>
      <button type="button" onClick={toggleLanguage} title={t('切换界面语言', language)} className={box}>
        {language === 'zh' ? '中 / EN' : 'EN / 中'}
      </button>
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={t('切换深浅色', language)}
        className="p-1.5 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 rounded-sm cursor-pointer"
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="w-3.5 h-3.5" />
      </button>

      <div className="relative">
        <button
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          className="p-1.5 border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 rounded-sm cursor-pointer"
        >
          <Icon name="more" className="w-3.5 h-3.5" />
        </button>
        {moreOpen && (
          <div
            className="absolute right-0 mt-2 w-64 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-3 space-y-2 z-40 rounded-sm shadow-xl"
            onMouseLeave={() => setMoreOpen(false)}
          >
            <button type="button" onClick={() => { setMoreOpen(false); openOnboarding() }} className={item}>
              {t('新手引导（重新查看）', language)}
            </button>
            <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 space-y-1">
              <button type="button" onClick={() => void handleExport()} className={item}>{t('导出 JSON', language)}</button>
              <button type="button" onClick={() => fileRef.current?.click()} className={item}>{t('导入 JSON', language)}</button>
              <button type="button" onClick={() => void handleBackup()} className={item}>{t('立即备份', language)}</button>
              <button type="button" onClick={() => void handleRestore()} className={item}>{t('从备份恢复', language)}</button>
              <input ref={fileRef} type="file" accept="application/json,.json" onChange={handleImportFile} className="hidden" />
            </div>
            <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800">
              <button type="button" onClick={() => { setMoreOpen(false); void resetDemo() }} className={item}>
                {t('恢复默认示例图谱', language)}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
