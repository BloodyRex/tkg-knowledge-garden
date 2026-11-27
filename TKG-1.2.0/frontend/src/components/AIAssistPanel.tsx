import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { AIStatusInfo, FillResult } from '../api'
import { useStore } from '../store'
import { t } from '../i18n'

export interface AIFieldPatch {
  domainId?: string | null
  parentId?: string | null
  relations?: string[]
  tags?: string[]
  englishName?: string
  content?: string
}

interface Props {
  name: string
  englishName: string
  domainId: string
  parentId: string
  tags: string
  relations: string[]
  content: string
  /** 只写表单 state，不落库；relations 为「替换」语义，便于撤销 */
  onApply: (patch: AIFieldPatch) => void
}

type Field = 'domain' | 'parent' | 'relations' | 'tags' | 'englishName' | 'summary'
type Busy = '' | 'all' | 'own' | 'en' | 'tags' | 'gen' | 'expand' | 'refine'

const ALL_FIELDS: Field[] = ['domain', 'parent', 'relations', 'tags', 'englishName', 'summary']
const OWN_FIELDS: Field[] = ['domain', 'parent', 'relations']

/**
 * AI 辅助面板：每个按钮固定做一件事，点完直接把结果写进表单（可撤销）。
 *
 * 硬边界：只改表单 state，绝不保存；AI 未配置/失败时手动录入照常可用。
 */
export default function AIAssistPanel(props: Props) {
  const [status, setStatus] = useState<AIStatusInfo | null>(null)
  const [busy, setBusy] = useState<Busy>('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [undo, setUndo] = useState<AIFieldPatch | null>(null)
  const [undoLabel, setUndoLabel] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const aiVersion = useStore((s) => s.aiVersion)
  const language = useStore((s) => s.language)

  useEffect(() => {
    let alive = true
    api
      .aiStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus(null))
    return () => {
      alive = false
    }
  }, [aiVersion])

  useEffect(() => {
    if (!busy) {
      setElapsed(0)
      return
    }
    const t0 = Date.now()
    const id = window.setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000)
    return () => window.clearInterval(id)
  }, [busy])

  const ready = !!status?.configured
  const hasName = props.name.trim().length > 0
  const canRun = ready && hasName && !busy

  const snapshot = useMemo(
    () => ({
      domainId: props.domainId,
      parentId: props.parentId,
      relations: props.relations,
      tags: props.tags
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean),
      englishName: props.englishName,
      content: props.content,
    }),
    [props.domainId, props.parentId, props.relations, props.tags, props.englishName, props.content],
  )

  const run = async (fields: Field[], key: Busy, label: string) => {
    if (!canRun) return
    setBusy(key)
    setError('')
    setNote('')
    setWarnings([])
    const before = snapshot
    try {
      const r: FillResult = await api.aiFill({
        name: props.name.trim(),
        englishName: props.englishName.trim(),
        description: props.content.trim().slice(0, 1500),
        domainId: props.domainId || null,
        parentId: props.parentId || null,
        tags: before.tags.slice(0, 8),
        fields,
      })
      const patch: AIFieldPatch = {}
      if (r.filled.includes('domain') && r.domainId) patch.domainId = r.domainId
      if (r.filled.includes('parent')) patch.parentId = r.parentId ?? null
      if (r.filled.includes('relations')) {
        const merged: string[] = [...props.relations]
        for (const rel of r.relations) if (!merged.includes(rel.id)) merged.push(rel.id)
        patch.relations = merged
      }
      if (r.filled.includes('tags') && r.tags.length) patch.tags = r.tags
      if (r.filled.includes('englishName') && r.englishName) patch.englishName = r.englishName
      if (r.filled.includes('summary') && r.summary) patch.content = r.summary

      props.onApply(patch)
      setUndo(before)
      setUndoLabel(label)
      setWarnings(r.warnings || [])

      const bits: string[] = []
      if (r.domainLabel) bits.push(`领域 → ${r.domainLabel}`)
      if (r.parentTitle) bits.push(`父级 → ${r.parentTitle}`)
      if (r.relations.length) bits.push(`关联 +${r.relations.length}`)
      if (r.tags.length) bits.push(`标签 ${r.tags.length} 个`)
      if (r.englishName) bits.push(`英文名 → ${r.englishName}`)
      if (r.summary) bits.push(`简介 ${r.summary.length} 字`)
      setNote(bits.length ? `已填入：${bits.join('、')}${r.why ? `（${r.why}）` : ''}` : 'AI 没有给出可填的内容')
    } catch (e) {
      setError((e as Error)?.message || 'AI 请求失败')
    } finally {
      setBusy('')
    }
  }

  const hasAnything =
    !!props.englishName.trim() || !!props.content.trim() || snapshot.tags.length > 0 || props.relations.length > 0 || !!props.parentId

  const clearAll = () => {
    if (!window.confirm('清空填写的内容（英文名、标签、关联、父级、简介）？名称与领域会保留，清空后可以撤销。')) return
    const before = snapshot
    props.onApply({ englishName: '', tags: [], relations: [], content: '', parentId: null })
    setUndo(before)
    setUndoLabel('一键清空')
    setNote('已清空：英文名、标签、关联、父级、简介')
    setWarnings([])
    setError('')
  }

  const row = 'flex items-start gap-2 py-1.5 border-b border-sky-200/50 dark:border-sky-900/40 last:border-0'
  const btn =
    'px-2 py-0.5 text-[10px] border border-sky-300 dark:border-sky-800 rounded-sm cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed'
  const val = 'text-[11px] text-zinc-700 dark:text-zinc-200 min-w-0 flex-1 break-words'
  const key = 'text-[10px] text-zinc-400 w-14 shrink-0 pt-0.5'
  const empty = <em className="text-zinc-400">{t('空', language)}</em>
  const tagList = snapshot.tags

  return (
    <section className="border border-sky-200 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/30 rounded-sm p-3 space-y-2">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">{t('AI 辅助', language)}</span>
          <span
            className={`px-1.5 py-0.5 text-[10px] rounded-sm ${
              ready
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'
            }`}
          >
            {ready ? `${status?.provider} · ${status?.model}` : t('未配置', language)}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={clearAll}
            disabled={!hasAnything || !!busy}
            title="清空 AI 可填的字段（名称与领域保留），可撤销"
            className="px-2 py-1 text-[11px] border border-zinc-300 dark:border-zinc-600 text-zinc-600 dark:text-zinc-300 rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('一键清空', language)}
          </button>
          <button
            type="button"
            onClick={() => void run(ALL_FIELDS, 'all', '一键补全')}
            disabled={!canRun}
            title={!hasName ? '请先填写词条名称' : '依据名称一次补齐领域/父级/关联/标签/英文名/简介'}
            className="px-2.5 py-1 text-[11px] font-medium bg-sky-700 text-white rounded-sm hover:bg-sky-600 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy === 'all' ? `AI 处理中… ${elapsed}s` : `⚡ ${t('一键补全', language)}`}
          </button>
        </div>
      </header>

      {!ready && (
        <p className="text-[11px] text-zinc-500">
          {language === 'zh' ? '未配置 AI：手动录入不受影响。' : 'AI not configured; manual entry still works.'}
          <button
            type="button"
            onClick={() => useStore.getState().setAiOpen(true)}
            className="ml-1 underline text-sky-700 dark:text-sky-300 cursor-pointer"
          >
            {t('打开 AI 配置', language)}
          </button>
        </p>
      )}
      {ready && !hasName && <p className="text-[11px] text-zinc-500">AI 完全依据「名称」判断领域与内容，先填名称再点按钮。</p>}

      <div className="pt-1">
        <div className={row}>
          <span className={key}>{t('英文名', language)}</span>
          <span className={val}>{props.englishName || empty}</span>
          <button type="button" onClick={() => void run(['englishName'], 'en', '英文名')} disabled={!canRun} className={btn}>
            {busy === 'en' ? '…' : t('生成', language)}
          </button>
        </div>

        <div className={row}>
          <span className={key}>{t('标签', language)}</span>
          <span className={val}>{tagList.length ? tagList.join(' · ') : empty}</span>
          <button type="button" onClick={() => void run(['tags'], 'tags', '标签')} disabled={!canRun} className={btn}>
            {busy === 'tags' ? '…' : t('推荐', language)}
          </button>
        </div>

        <div className={row}>
          <span className={key}>{t('归属', language)}</span>
          <span className={val}>
            {props.domainId || t('未选择', language)}
            {props.parentId ? ` · ${language === 'zh' ? '父级' : 'parent'} ${props.parentId}` : ` · ${t('无父级', language)}`}
            {props.relations.length ? ` · ${language === 'zh' ? '关联' : 'links'} ${props.relations.length}` : ''}
          </span>
          <button type="button" onClick={() => void run(OWN_FIELDS, 'own', '归属')} disabled={!canRun} className={btn}>
            {busy === 'own' ? `${elapsed}s` : t('定归属', language)}
          </button>
        </div>

        <div className={row}>
          <span className={key}>{t('简介', language)}</span>
          <span className={val}>
            {props.content
              ? `${props.content.slice(0, 40)}${props.content.length > 40 ? '…' : ''}（${props.content.length} 字）`
              : empty}
          </span>
          <span className="flex gap-1 shrink-0">
            <button type="button" onClick={() => void run(['summary'], 'gen', '生成简介')} disabled={!canRun} className={btn}>
              {busy === 'gen' ? '…' : t('生成', language)}
            </button>
            <button
              type="button"
              onClick={() => void run(['summary'], 'expand', '补充简介')}
              disabled={!canRun || !props.content.trim()}
              title={props.content.trim() ? '在现有简介上补充' : '先有内容再补充'}
              className={btn}
            >
              {busy === 'expand' ? '…' : t('补充', language)}
            </button>
            <button
              type="button"
              onClick={() => void run(['summary'], 'refine', '优化简介')}
              disabled={!canRun || !props.content.trim()}
              className={btn}
            >
              {busy === 'refine' ? '…' : t('优化', language)}
            </button>
          </span>
        </div>
      </div>

      {note && (
        <p className="text-[10px] text-emerald-700 dark:text-emerald-300">
          {note}
          {undo && (
            <button
              type="button"
              onClick={() => {
                props.onApply(undo)
                setUndo(null)
                setNote('')
                setUndoLabel('')
              }}
              className="ml-1.5 underline cursor-pointer"
            >
              撤销「{undoLabel}」
            </button>
          )}
        </p>
      )}
      {warnings.length > 0 && (
        <div className="text-[10px] text-amber-700 dark:text-amber-300">
          {warnings.map((w) => (
            <p key={w}>⚠ {w}</p>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
    </section>
  )
}
