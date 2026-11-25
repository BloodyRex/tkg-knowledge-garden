import { useStore } from '../store'

export default function Toast() {
  const toast = useStore((s) => s.toast)
  if (!toast) return null
  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50">
      <div className="px-4 py-2 text-xs font-medium shadow-lg border bg-zinc-900 text-white border-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-200 flex items-center gap-2">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 dark:bg-emerald-600" />
        <span>{toast}</span>
      </div>
    </div>
  )
}
