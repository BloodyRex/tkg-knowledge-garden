// 顶部第一行：只放品牌（logo + 名称）。所有操作按钮已下移到第二行右侧的 TopActions。
import { useStore } from '../store'

export default function Header() {
  const language = useStore((s) => s.language)

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/70 dark:border-zinc-800/70 bg-[#f6f5f0] dark:bg-[#171a18]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 shrink-0">
          <img
            src="/logo.png"
            alt="TKG 万物知识图谱"
            className="w-8 h-8 shrink-0 object-contain"
            draggable={false}
          />
          <div className="min-w-0">
            <div className="text-[11px] font-bold tracking-[0.22em] uppercase truncate">Knowledge Garden</div>
            <div className="text-[10px] text-zinc-500 dark:text-zinc-400 tracking-[0.12em] truncate">
              {language === 'zh' ? 'TKG · 万物知识图谱' : 'TKG · Knowledge Graph'}
            </div>
          </div>
        </div>
      </div>
    </header>
  )
}
