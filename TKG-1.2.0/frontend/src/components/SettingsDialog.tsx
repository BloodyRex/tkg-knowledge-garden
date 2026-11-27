import { useEffect, useState } from 'react'
import { api } from '../api'
import type { PathsView } from '../api'
import { useStore } from '../store'
import { t } from '../i18n'

/**
 * 知识库设置：查看/更改知识库位置，导入导出知识文件。
 *
 * 说明：浏览器里没有原生文件夹选择器，这里用「绝对路径」输入。
 * 改位置只写配置，重启程序后生效（后端运行时已经打开了旧的目录）。
 */
export default function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen)
  const setOpen = useStore((s) => s.setSettingsOpen)
  const openOnboarding = useStore((s) => s.openOnboarding)
  const language = useStore((s) => s.language)
  const setAiOpen = useStore((s) => s.setAiOpen)
  const refresh = useStore((s) => s.init)

  const [paths, setPaths] = useState<PathsView | null>(null)
  const [newDir, setNewDir] = useState('')
  const [exportDir, setExportDir] = useState('')
  const [importDir, setImportDir] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'export' | 'import'>('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setMsg(null)
    api
      .paths()
      .then((p) => {
        setPaths(p)
        setNewDir(p.dataDir)
        const parent = p.dataDir.replace(/[\\/][^\\/]+$/, '')
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
        setExportDir(`${parent}\\TKG-知识库-导出-${stamp}`)
      })
      .catch((e) => setMsg({ kind: 'err', text: (e as Error).message }))
  }, [open])

  if (!open) return null

  const save = async () => {
    setBusy('save')
    setMsg(null)
    try {
      const p = await api.setPaths(newDir.trim())
      setPaths(p)
      setMsg({ kind: 'ok', text: '已记录新位置，重启 TKG 后生效（当前运行仍使用原目录）' })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const doExport = async () => {
    setBusy('export')
    setMsg(null)
    try {
      const r = await api.exportLibrary(exportDir.trim())
      setMsg({ kind: 'ok', text: r.message })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const doImport = async () => {
    setBusy('import')
    setMsg(null)
    try {
      const r = await api.importLibrary(importDir.trim())
      setMsg({ kind: r.copied > 0 ? 'ok' : 'info', text: r.message + (r.backup ? `（备份 ${r.backup}）` : '') })
      if (r.copied > 0) void refresh()
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const field =
    'w-full px-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/35 font-mono'
  const label = 'text-[11px] font-medium text-zinc-500 dark:text-zinc-400'
  const btn =
    'px-3 py-1.5 text-xs font-medium border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0 whitespace-nowrap'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-label={t('知识库设置', language)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl bg-[#f6f4ec] dark:bg-[#1b1f1d] border border-zinc-300 dark:border-zinc-700 rounded-sm shadow-xl"
      >
        <header className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('知识库设置', language)}</h2>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                openOnboarding()
              }}
              className="px-2 py-1 text-xs text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
            >
              {t('新手引导', language)}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-2 py-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
            >
              {t('关闭', language)}
            </button>
          </div>
        </header>

        <div className="px-4 py-3 space-y-4 max-h-[70vh] overflow-y-auto">
          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className={label}>{t('当前知识库位置', language)}</span>
              <span className="text-[10px] text-zinc-400">
                {paths
                  ? `${paths.nodes} ${t('个节点', language)} · ${paths.backups} ${t('个备份', language)} · ${
                      paths.writable ? t('可写', language) : t('只读', language)
                    }`
                  : t('读取中', language)}
              </span>
            </div>
            <div className="px-2.5 py-1.5 text-[11px] font-mono bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-sm break-all">
              {paths?.dataDir || '…'}
            </div>
            {paths?.source && <p className="text-[10px] text-zinc-500">来源：{paths.source}</p>}
            <p className="text-[10px] text-zinc-500">
              知识文件就在这个目录下的 <code>knowledge\nodes\*.md</code>，程序目录里不含任何知识数据。
            </p>
          </section>

          <section className="space-y-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <span className={label}>{t('更改知识库位置（重启后生效）', language)}</span>
            <div className="flex gap-2">
              <input value={newDir} onChange={(e) => setNewDir(e.target.value)} className={field} placeholder="D:\知识\TKG-知识库" />
              <button type="button" onClick={save} disabled={!!busy || !newDir.trim()} className={btn}>
                {busy === 'save' ? t('保存中…', language) : t('保存位置', language)}
              </button>
            </div>
            <p className="text-[10px] text-zinc-500">
              只记录新位置，不会自动搬运已有知识；需要的话先用下面的「导出」，再切换位置后「导入」。
            </p>
          </section>

          <section className="space-y-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <span className={label}>{t('导出到文件夹（复制当前知识库，不动原件）', language)}</span>
            <div className="flex gap-2">
              <input value={exportDir} onChange={(e) => setExportDir(e.target.value)} className={field} />
              <button type="button" onClick={doExport} disabled={!!busy || !exportDir.trim()} className={btn}>
                {busy === 'export' ? t('导出中', language) : t('导出', language)}
              </button>
            </div>
          </section>

          <section className="space-y-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <span className={label}>{t('从文件夹导入（指向知识库根目录或 knowledge\\nodes）', language)}</span>
            <div className="flex gap-2">
              <input
                value={importDir}
                onChange={(e) => setImportDir(e.target.value)}
                className={field}
                placeholder="D:\知识\旧知识库"
              />
              <button type="button" onClick={doImport} disabled={!!busy || !importDir.trim()} className={btn}>
                {busy === 'import' ? t('导入中', language) : t('导入', language)}
              </button>
            </div>
            <p className="text-[10px] text-zinc-500">
              导入前会自动备份；已存在相同 ID 的节点不会被覆盖（计入「跳过」）。
            </p>
          </section>

          {msg && (
            <div
              role="status"
              className={`px-2.5 py-2 text-[11px] rounded-sm border ${
                msg.kind === 'ok'
                  ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                  : msg.kind === 'err'
                    ? 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/30'
                    : 'text-zinc-600 dark:text-zinc-300 bg-zinc-500/10 border-zinc-500/30'
              }`}
            >
              {msg.text}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between px-4 py-3 border-t border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              setAiOpen(true)
            }}
            className="text-[11px] underline text-sky-700 dark:text-sky-300 cursor-pointer"
          >
            打开 AI 模型配置
          </button>
          <button type="button" onClick={() => setOpen(false)} className={btn}>
            完成
          </button>
        </footer>
      </div>
    </div>
  )
}
