import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AIModelInfo, AISettingsView } from '../api'
import { useStore } from '../store'

/**
 * AI 模型配置面板：直接在页面里填 API 信息 → 测试连接 → 保存 → 立即生效。
 *
 * 安全：密钥只在保存时单向发给本机后端；读回来永远是掩码（••••后四位）。
 * 保存后不需要重启后端：后端每次请求都重新读配置。
 */
export default function AISettingsDialog() {
  const open = useStore((s) => s.aiOpen)
  const setAiOpen = useStore((s) => s.setAiOpen)
  const bumpAiConfig = useStore((s) => s.bumpAiConfig)

  const [view, setView] = useState<AISettingsView | null>(null)
  const [provider, setProvider] = useState('openai')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [timeoutS, setTimeoutS] = useState('30')
  const [maxOut, setMaxOut] = useState('2400')
  const [enabled, setEnabled] = useState(true)
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null)
  const [models, setModels] = useState<AIModelInfo[]>([])
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsError, setModelsError] = useState('')
  const [freeOnly, setFreeOnly] = useState(false)

  const apply = (v: AISettingsView) => {
    setView(v)
    setProvider(v.provider)
    setBaseUrl(v.base_url)
    setModel(v.model)
    setTimeoutS(String(v.timeout_s))
    setMaxOut(String(v.max_output_tokens))
    setEnabled(v.enabled)
    setApiKey('')
    setModels([])
    setModelsError('')
  }

  const loadModels = async () => {
    setModelsBusy(true)
    setModelsError('')
    try {
      const r = await api.aiModels()
      setModels(r.models)
      if (r.models.length === 0) setModelsError('该服务商没有返回模型列表，请手动填写模型名')
    } catch (e) {
      setModelsError((e as Error).message)
    } finally {
      setModelsBusy(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setMsg(null)
    api
      .aiSettings()
      .then(apply)
      .catch((e) => setMsg({ kind: 'err', text: (e as Error).message }))
  }, [open])

  if (!open) return null

  const visibleModels = freeOnly ? models.filter((m) => m.free) : models
  const presets = view?.providers ?? []
  const currentPreset = presets.find((p) => p.id === provider)

  const onProviderChange = (id: string) => {
    setProvider(id)
    const p = presets.find((x) => x.id === id)
    // 换厂商时把预设地址/模型填进表单，用户仍可手改；留空则由后端取预设
    if (p) {
      if (p.base_url) setBaseUrl(p.base_url)
      if (p.model) setModel(p.model)
    }
  }

  const save = async () => {
    setBusy('save')
    setMsg(null)
    try {
      const v = await api.aiSaveSettings({
        enabled,
        provider,
        base_url: baseUrl.trim(),
        model: model.trim(),
        // 留空 = 不修改已有密钥
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        timeout_s: Number(timeoutS) || 30,
        max_output_tokens: Number(maxOut) || 2400,
      })
      apply(v)
      bumpAiConfig()
      setMsg({ kind: 'ok', text: '已保存，配置立即生效（无需重启后端）' })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const formPayload = () => ({
    enabled,
    provider,
    base_url: baseUrl.trim(),
    model: model.trim(),
    ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
    timeout_s: Number(timeoutS) || 30,
    max_output_tokens: Number(maxOut) || 2400,
  })

  const test = async () => {
    setBusy('test')
    setMsg({ kind: 'info', text: '正在请求模型…' })
    try {
      const r = await api.aiTest(formPayload())
      setMsg(r.ok ? { kind: 'ok', text: r.message } : { kind: 'err', text: `[${r.code}] ${r.message}` })
      // 连通成功 → 自动拉取可用模型，直接变成可点选的候选
      if (r.ok && models.length === 0) void loadModels()
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const clearKey = async () => {
    if (!window.confirm('清除已保存的 API Key？清除后 AI 功能会停止工作，手动录入不受影响。')) return
    setBusy('save')
    try {
      const v = await api.aiSaveSettings({ clear_api_key: true })
      apply(v)
      bumpAiConfig()
      setMsg({ kind: 'info', text: '已清除 API Key' })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  const field =
    'w-full px-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/35'
  const label = 'text-[11px] font-medium text-zinc-500 dark:text-zinc-400'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={() => setAiOpen(false)}>
      <div
        role="dialog"
        aria-label="AI 模型配置"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-[#f6f4ec] dark:bg-[#1b1f1d] border border-zinc-300 dark:border-zinc-700 rounded-sm shadow-xl"
      >
        <header className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">AI 模型配置</h2>
            <span
              className={`px-1.5 py-0.5 text-[10px] rounded-sm ${
                view?.configured
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'
              }`}
            >
              {view?.configured ? '已就绪' : '未配置'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAiOpen(false)}
            className="px-2 py-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            关闭
          </button>
        </header>

        <div className="px-4 py-3 space-y-3 max-h-[70vh] overflow-y-auto">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span className="text-xs text-zinc-700 dark:text-zinc-300">启用 AI 辅助（关闭后手动录入不受影响）</span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className={label}>服务商</span>
              <select value={provider} onChange={(e) => onProviderChange(e.target.value)} className={field}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}（{p.id}）
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className={label}>模型名</span>
                <button
                  type="button"
                  onClick={loadModels}
                  disabled={modelsBusy}
                  className="text-[10px] text-emerald-700 dark:text-emerald-400 underline cursor-pointer disabled:opacity-50"
                >
                  {modelsBusy ? '获取中…' : models.length ? `刷新列表（${visibleModels.length}）` : '获取可用模型'}
                </button>
              </div>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={currentPreset?.model || '例如 deepseek-chat'}
                list={models.length ? 'ai-model-options' : undefined}
                autoComplete="off"
                className={field}
              />
              {models.length > 0 && (
                <datalist id="ai-model-options">
                  {visibleModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.free ? '免费 · ' : ''}
                      {m.name}
                      {m.context ? ` · ${Math.round(m.context / 1000)}k` : ''}
                    </option>
                  ))}
                </datalist>
              )}
              {models.length > 0 && (
                <label className="flex items-center gap-1.5 text-[10px] text-zinc-500 cursor-pointer">
                  <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} />
                  只看免费模型（共 {models.filter((m) => m.free).length} 个）
                </label>
              )}
              {models.length > 0 && (
                <p className="text-[10px] text-zinc-500">
                  点输入框可见候选，输入关键字可筛选；共 {visibleModels.length} 个可选。
                </p>
              )}
              {modelsError && <p className="text-[10px] text-rose-600 dark:text-rose-400">{modelsError}</p>}
            </div>
          </div>

          <div className="space-y-1">
            <span className={label}>Base URL（OpenAI 兼容端点）</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={currentPreset?.base_url || 'https://api.openai.com/v1'}
              className={field}
            />
          </div>

          <div className="space-y-1">
            <span className={label}>API Key</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
              placeholder={view?.has_api_key ? `已保存 ${view.api_key_hint}，留空表示不修改` : 'sk-...'}
              className={field}
            />
            <p className="text-[10px] text-zinc-500">
              只保存在本机{' '}
              <code className="px-1 bg-zinc-200/60 dark:bg-zinc-800 rounded-sm">data/config/ai.json</code>
              ，不会写进前端 bundle，也不会出现在日志里。
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 items-end">
            <div className="space-y-1">
              <span className={label}>请求超时（秒）</span>
              <input value={timeoutS} onChange={(e) => setTimeoutS(e.target.value)} inputMode="numeric" className={field} />
            </div>
            <div className="space-y-1">
              <span className={label}>最大输出</span>
              <input
                value={maxOut}
                onChange={(e) => setMaxOut(e.target.value)}
                inputMode="numeric"
                title="推理型模型会先花掉一部分额度在思考上，填太小会导致结果为空"
                className={field}
              />
            </div>
            <div className="flex items-center gap-2 col-span-1">
              <button
                type="button"
                onClick={test}
                disabled={!!busy}
                className="px-3 py-1.5 text-xs font-medium border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 rounded-sm cursor-pointer disabled:opacity-50"
              >
                {busy === 'test' ? '测试中…' : '测试连接'}
              </button>
              {view?.has_api_key && (
                <button
                  type="button"
                  onClick={clearKey}
                  disabled={!!busy}
                  className="px-2 py-1.5 text-[11px] text-rose-600 dark:text-rose-400 underline cursor-pointer disabled:opacity-50"
                >
                  清除密钥
                </button>
              )}
            </div>
          </div>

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

          <p className="text-[10px] text-zinc-500">
            保存后立即生效：AI 分析归属、描述生成等按钮不需要重启后端就能用。若提示模型不存在，把「模型名」改成该厂商当前可用的型号再测试。
          </p>
        </div>

        <footer className="flex items-center justify-between px-4 py-3 border-t border-zinc-200 dark:border-zinc-800">
          <span className="text-[10px] text-zinc-400">来源：{view?.source === 'file' ? '本页面配置' : view?.source === 'env' ? '环境变量' : '默认预设'}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAiOpen(false)}
              className="px-3 py-1.5 text-xs border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 rounded-sm cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={save}
              disabled={!!busy}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#171916] dark:bg-[#087f5b] rounded-sm hover:opacity-90 cursor-pointer disabled:opacity-50"
            >
              {busy === 'save' ? '保存中…' : '保存并生效'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
