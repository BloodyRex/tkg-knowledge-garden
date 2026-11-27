import { useEffect } from 'react'
import { useStore } from './store'
import Header from './components/Header'
import ViewControls from './components/ViewControls'
import DomainNav from './components/DomainNav'
import TopActions from './components/TopActions'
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
      <main className="flex-1 min-h-0 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-2 flex flex-col gap-2">
        {/* 第二行：左侧视图/搜索/待整理/添加词条，右侧设置组 */}
        <div className="flex flex-nowrap items-center justify-between gap-2 min-w-0">
          <ViewControls />
          <TopActions />
        </div>

        {/* 显示区域：领域导航浮在画布左上角，画布本身占满剩余空间 */}
        <div className="relative flex-1 min-h-0">
          {view === 'graph' && (
            <div className="absolute left-0 right-0 top-0 z-20 pointer-events-none [&_button]:pointer-events-auto">
              <DomainNav />
            </div>
          )}
          <div className="h-full min-h-0">
            {view === 'graph' ? <GraphCanvas /> : <ListView />}
          </div>
        </div>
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
