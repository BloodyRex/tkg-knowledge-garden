import { useEffect } from 'react'
import { useStore } from './store'
import Header from './components/Header'
import ViewControls from './components/ViewControls'
import GraphCanvas from './components/GraphCanvas'
import ListView from './components/ListView'
import DetailCard from './components/DetailCard'
import QueueDrawer from './components/QueueDrawer'
import AddEditModal from './components/AddEditModal'
import AISettingsDialog from './components/AISettingsDialog'
import ExpandDialog from './components/ExpandDialog'
import SettingsDialog from './components/SettingsDialog'
import Toast from './components/Toast'
import Onboarding from './onboarding/Onboarding'

export default function App() {
  const loaded = useStore((s) => s.loaded)
  const error = useStore((s) => s.error)
  const view = useStore((s) => s.view)
  const init = useStore((s) => s.init)

  useEffect(() => {
    void init()
  }, [init])

  if (error) {
    return (
      <div className="h-full flex items-center justify-center p-8">
        <div className="max-w-md text-sm text-rose-600 dark:text-rose-400 leading-relaxed">
          无法连接后端：{error}
          <div className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            请确认 FastAPI 已启动（cd backend &amp;&amp; uv run uvicorn app.main:app --port 8000）。
          </div>
        </div>
      </div>
    )
  }

  if (!loaded) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
        正在加载知识花园…
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col">
      <Header />
      <main className="flex-1 min-h-0 flex flex-col w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-3 gap-3">
        <ViewControls />
        <div className="flex-1 min-h-0">{view === 'graph' ? <GraphCanvas /> : <ListView />}</div>
      </main>
      <DetailCard />
      <QueueDrawer />
      <AddEditModal />
      <AISettingsDialog />
      <ExpandDialog />
      <SettingsDialog />
      <Toast />
      <Onboarding />
    </div>
  )
}
