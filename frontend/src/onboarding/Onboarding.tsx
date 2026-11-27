import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import type { Language } from '../types'
import { Icon } from '../components/icons'
import { DEMO_EDGES, DEMO_NODES, DEMO_TONE, type DemoEdge, type DemoNode } from './demo' 

/**
 * 首次使用引导（Phase 1：Discover）。
 *
 * 设计约束：
 * - 只使用本地示例数据，不调用任何知识库写接口，不写入 Repository；
 * - 示例图谱是独立的轻量 SVG，不复用 Cytoscape 的全量数据流，避免污染正式图谱；
 * - 退出时组件卸载，示例节点、选中态、动画状态随组件一起消失；
 * - 视觉沿用项目的纸张底色、墨色、九域高对比色与几何线条。
 */
export default function Onboarding() {
  const open = useStore((s) => s.onboardingOpen)
  const step = useStore((s) => s.onboardingStep)
  const language = useStore((s) => s.language)
  const nodes = useStore((s) => s.nodes)
  const domains = useStore((s) => s.domains)
  const createdId = useStore((s) => s.onboardingCreatedId)
  const createdCount = useStore((s) => s.onboardingCreatedCount)
  const setStep = useStore((s) => s.setOnboardingStep)
  const finish = useStore((s) => s.finishOnboarding)
  const openCapture = useStore((s) => s.openOnboardingCapture)
  const rootRef = useRef<HTMLDivElement>(null)
  const created = createdId ? nodes.find((n) => n.id === createdId) : undefined

  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => rootRef.current?.focus(), 30)

    // 轻量焦点陷阱：Tab 只在引导内部循环，避免跑到后方的图谱控件上。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !rootRef.current) return
      const focusable = Array.from(
        rootRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.body.style.overflow = previous
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!open) return null

  const skip = () => finish('skipped')

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={language === 'zh' ? 'Knowledge Garden 首次使用引导' : 'Getting started with Knowledge Garden'}
      className="fixed inset-0 z-[100] overflow-y-auto bg-[#f2f0e8] text-[#202321] outline-none dark:bg-[#171a18] dark:text-[#f0f0e9]"
    >
      <div className="min-h-full w-full flex flex-col">
        <OnboardingHeader step={step} language={language} onSkip={skip} showSkip={step !== 'created'} />

        <main className="flex-1 w-full max-w-[1280px] mx-auto px-5 sm:px-8 flex flex-col">
          {step === 'welcome' ? (
            <Welcome language={language} onStart={() => setStep('discover')} />
          ) : step === 'discover' ? (
            <Discover
              language={language}
              onBack={() => setStep('welcome')}
              onContinue={() => setStep('edges')}
            />
          ) : step === 'edges' ? (
            <Edges
              language={language}
              onBack={() => setStep('discover')}
              onContinue={() => setStep('create')}
            />
          ) : step === 'create' ? (
            <Create
              language={language}
              nodeCount={nodes.length}
              onCreate={openCapture}
            />
          ) : (
            <Created
              language={language}
              first={createdCount <= 1}
              title={created?.title ?? ''}
              englishName={created?.englishName ?? ''}
              domainLabel={
                domains.find((d) => d.id === created?.domainId)?.label ?? created?.domainId ?? ''
              }
              onExplore={() => finish('completed')}
              onAddAnother={() => openCapture(false)}
            />
          )}
        </main>

        <footer className="w-full max-w-[1280px] mx-auto px-5 sm:px-8 pb-5 flex flex-wrap items-center justify-between gap-2 text-[10px] tracking-[0.16em] uppercase text-[#747a75] dark:text-[#9aa39c]">
          <span>Nodes · Connections · Domains</span>
          <div className="flex items-center gap-3">
            <span>Knowledge Garden · TKG 1.1</span>
            <span className="w-px h-3 bg-[#bfc2b8] dark:bg-[#3a403b]" />
            <span className="normal-case tracking-[0.08em] text-[#202321] dark:text-[#f0f0e9] font-semibold">
              Bloody Rex
            </span>
          </div>
        </footer>
      </div>
    </div>
  )
}

function OnboardingHeader({
  step,
  language,
  onSkip,
  showSkip,
}: {
  step: 'welcome' | 'discover' | 'edges' | 'create' | 'created'
  language: Language
  onSkip: () => void
  showSkip: boolean
}) {
  const stepNo =
    step === 'welcome' ? '01' : step === 'discover' ? '02' : step === 'edges' ? '03' : step === 'create' ? '04' : '✓' 
  return (
    <header className="w-full max-w-[1280px] mx-auto px-5 sm:px-8 pt-5 sm:pt-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <img
          src="/logo.png"
          alt="TKG 万物知识图谱"
          className="w-9 h-9 shrink-0 object-contain"
          draggable={false}
        />
        <div className="min-w-0">
          <div className="text-[11px] font-bold tracking-[0.22em] uppercase truncate">Knowledge Garden</div>
          <div className="text-[10px] text-[#747a75] dark:text-[#9aa39c] tracking-[0.12em]">
            {language === 'zh' ? 'TKG · 万物知识图谱' : 'TKG · Knowledge Graph'}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 sm:gap-5 shrink-0">
        <span className="hidden sm:inline text-[10px] font-semibold tracking-[0.2em] text-[#747a75] dark:text-[#9aa39c]">
          {step === 'created' ? 'ONBOARDING COMPLETE' : `ONBOARDING ${stepNo} / 04`}
        </span>
        {showSkip && (
          <button
            type="button"
            onClick={onSkip}
            className="px-3 py-1.5 text-[11px] font-medium border border-[#bfc2b8] dark:border-[#3a403b] bg-transparent hover:bg-[#e8e6dc] dark:hover:bg-[#232824] rounded-sm transition cursor-pointer"
          >
            {language === 'zh' ? '跳过 Skip' : 'Skip 跳过'}
          </button>
        )}
      </div>
    </header>
  )
}

function Welcome({
  language,
  onStart,
}: {
  language: Language
  onStart: () => void
}) {
  const concepts =
    language === 'zh'
      ? [
          { en: 'Nodes', label: '知识节点', desc: '一个可以被命名、解释和追问的概念。' },
          { en: 'Connections', label: '知识关联', desc: '节点之间的关系，让孤立的想法互相照亮。' },
          { en: 'Domains', label: '知识领域', desc: '九个领域，给不断生长的知识一个坐标系。' },
        ]
      : [
          { en: 'Nodes', label: 'Knowledge nodes', desc: 'A concept you can name, explain and question.' },
          { en: 'Connections', label: 'Knowledge links', desc: 'Relationships that let isolated ideas illuminate each other.' },
          { en: 'Domains', label: 'Knowledge domains', desc: 'Nine domains give a growing garden its coordinates.' },
        ]

  return (
    <section className="kg-onb-welcome kg-onb-enter flex-1 grid lg:grid-cols-[1.05fr_.95fr] gap-10 lg:gap-14 items-center py-7 lg:py-8">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5 text-[10px] font-bold tracking-[0.22em] uppercase text-[#747a75] dark:text-[#9aa39c]">
          <span className="w-7 h-px bg-[#171916] dark:bg-[#f0f0e9]" />
          A visual space for ideas
        </div>

        <h1 className="kg-onb-title mt-5 text-[clamp(3.15rem,7vw,6.3rem)] leading-[0.86] font-black tracking-[-0.06em]">
          One idea.
          <br />
          <span className="text-[#087f5b]">A thousand</span>
          <br />
          connections.
        </h1>

        <p className="kg-onb-lead mt-6 text-xl sm:text-2xl font-semibold tracking-tight">
          {language === 'zh' ? '从一个想法，生长出整个知识世界。' : 'From one idea, an entire world of knowledge grows.'}
        </p>
        <p className="kg-onb-desc mt-3 max-w-[48ch] text-sm sm:text-[15px] leading-7 text-[#5f665f] dark:text-[#b9c0b9]">
          {language === 'zh'
            ? '一个帮助你整理、连接和探索知识的可视化空间。先认识三个基本元素，再亲手点亮第一组连接。'
            : 'A visual space for collecting, connecting and exploring knowledge. Meet the three basic elements, then light up your first connection.'}
        </p>

        <div className="kg-onb-concepts mt-8 grid sm:grid-cols-3 border-y border-[#c9cbc2] dark:border-[#3a403b] divide-y sm:divide-y-0 sm:divide-x divide-[#c9cbc2] dark:divide-[#3a403b]">
          {concepts.map((concept, i) => (
            <div key={concept.en} className="py-3.5 sm:px-4 first:sm:pl-0 last:sm:pr-0">
              <div className="flex items-baseline gap-2">
                <span className="text-[10px] font-mono text-[#747a75]">0{i + 1}</span>
                <span className="text-[13px] font-bold tracking-tight">{concept.en}</span>
              </div>
              <div className="mt-1 text-[12px] font-medium">{concept.label}</div>
              <p className="kg-onb-concept-desc mt-1.5 text-[11px] leading-5 text-[#747a75] dark:text-[#9aa39c]">{concept.desc}</p>
            </div>
          ))}
        </div>

        <div className="kg-onb-actions mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
          <button
            type="button"
            onClick={onStart}
            className="group inline-flex items-center gap-3 bg-[#171916] dark:bg-[#087f5b] text-white pl-5 pr-4 py-3.5 text-sm font-semibold border-r-[6px] border-[#e23d28] hover:-translate-y-0.5 transition-transform cursor-pointer"
          >
            {language === 'zh' ? '开始探索' : 'Start exploring'}
            <span className="text-[10px] font-normal opacity-60">Start</span>
            <Icon name="arrowUpRight" className="w-4 h-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </button>
        </div>

        <p className="kg-onb-note mt-4 text-[10px] tracking-wide text-[#747a75] dark:text-[#9aa39c]">
          {language === 'zh' ? '约 1 分钟 · AI 是可选辅助，不配置也能完整使用' : 'About 1 minute · AI is optional; everything works without it'}
        </p>
      </div>

      <WelcomeArt />
    </section>
  )
}

function WelcomeArt() {
  return (
    <div aria-hidden="true" className="kg-onb-art relative w-full max-w-[520px] mx-auto hidden sm:block">
      <div className="absolute -right-3 -bottom-3 w-28 h-28 bg-[#f2c230] border border-[#171916] dark:border-[#f0f0e9]" />
      <div className="relative border border-[#171916] dark:border-[#3a403b] bg-[#f8f7f1] dark:bg-[#1d211e] overflow-hidden">
        <div className="kg-onb-grid absolute inset-0 opacity-70" />
        <svg viewBox="0 0 520 520" className="relative w-full h-auto block">
          <rect x="28" y="28" width="464" height="464" fill="none" stroke="currentColor" strokeOpacity="0.22" />
          <line x1="28" y1="428" x2="428" y2="28" stroke="#e23d28" strokeWidth="1.5" strokeOpacity="0.55" />
          <line x1="124" y1="28" x2="124" y2="492" stroke="currentColor" strokeOpacity="0.18" />

          <circle cx="172" cy="196" r="78" fill="#087f5b" />
          <text x="172" y="190" textAnchor="middle" fill="#ffffff" fontSize="26" fontWeight="800" letterSpacing="-0.04em">
            01
          </text>
          <text x="172" y="214" textAnchor="middle" fill="#ffffff" fontSize="9" fontWeight="700" letterSpacing="0.22em">
            NODE
          </text>

          <rect x="310" y="286" width="126" height="104" fill="#f2f0e8" stroke="#171916" strokeWidth="1.5" />
          <rect x="328" y="304" width="90" height="52" fill="#e0a000" />
          <text x="373" y="336" textAnchor="middle" fill="#171916" fontSize="10" fontWeight="800" letterSpacing="0.16em">
            LINK
          </text>

          <circle cx="364" cy="146" r="48" fill="none" stroke="#2457c5" strokeWidth="2" />
          <circle cx="364" cy="146" r="7" fill="#2457c5" />
          <line x1="250" y1="196" x2="316" y2="158" stroke="#171916" strokeWidth="1.2" strokeDasharray="4 5" strokeOpacity="0.65" />
          <line x1="250" y1="206" x2="310" y2="302" stroke="#171916" strokeWidth="1.2" strokeDasharray="4 5" strokeOpacity="0.65" />

          <rect x="74" y="360" width="58" height="58" fill="none" stroke="#7441a6" strokeWidth="2" />
          <line x1="132" y1="389" x2="310" y2="338" stroke="#7441a6" strokeWidth="1.2" strokeDasharray="3 5" strokeOpacity="0.7" />

          <text x="34" y="82" fill="currentColor" fontSize="9" fontWeight="700" letterSpacing="0.2em" opacity="0.55">
            KNOWLEDGE IS A NETWORK
          </text>
          <text x="34" y="480" fill="currentColor" fontSize="9" fontWeight="700" letterSpacing="0.2em" opacity="0.55">
            DRAW A LINE. MAKE A MEANING.
          </text>
          <text x="402" y="470" fill="currentColor" fontSize="9" fontWeight="700" letterSpacing="0.2em" opacity="0.55">
            DOMAIN 01—09
          </text>
        </svg>
      </div>
    </div>
  )
}

function Discover({
  language,
  onBack,
  onContinue,
}: {
  language: Language
  onBack: () => void
  onContinue: () => void
}) {
  const [selectedId, setSelectedId] = useState<string>('water')
  const [extraLinks, setExtraLinks] = useState<{ source: string; target: string }[]>([])
  const edges: DemoEdge[] = useMemo(
    () => [
      ...DEMO_EDGES,
      ...extraLinks.map((link) => ({
        source: link.source,
        target: link.target,
        label: '连接',
        labelEn: 'link',
        extra: true,
      })),
    ],
    [extraLinks],
  )
  const selected = useMemo(
    () => DEMO_NODES.find((n) => n.id === selectedId) ?? DEMO_NODES[0],
    [selectedId],
  )
  const neighborNodes = edges
    .filter((e) => e.source === selected.id || e.target === selected.id)
    .map((e) => (e.source === selected.id ? e.target : e.source))
    .map((id) => DEMO_NODES.find((n) => n.id === id))
    .filter((n): n is DemoNode => !!n)
  const neighbors = neighborNodes.map((n) => n.id)

  const selectNode = (id: string, additive: boolean) => {
    if (additive && selectedId !== id) {
      const linked = edges.some(
        (e) =>
          (e.source === selectedId && e.target === id) ||
          (e.source === id && e.target === selectedId),
      )
      if (!linked) setExtraLinks((prev) => [...prev, { source: selectedId, target: id }])
      return
    }
    setSelectedId(id)
  }

  return (
    <section className="kg-onb-discover kg-onb-enter flex-1 flex flex-col py-4 lg:py-5">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-2.5 text-[10px] font-bold tracking-[0.22em] uppercase text-[#747a75] dark:text-[#9aa39c]">
            <span className="w-7 h-px bg-[#171916] dark:bg-[#f0f0e9]" />
            02 · Discover the connections
          </div>
          <h2 className="kg-onb-discover-title mt-2 text-[clamp(2.1rem,4.6vw,4rem)] leading-[0.95] font-black tracking-[-0.045em]">
            Click a node.
            <br />
            <span className="text-[#087f5b]">Discover its connections.</span>
          </h2>
        </div>
        <p className="max-w-[36ch] text-sm leading-6 text-[#5f665f] dark:text-[#b9c0b9]">
          {language === 'zh'
            ? '点击任意节点，看看它与其他知识有什么联系。先选一个，再沿着连线继续走。'
            : 'Click any node to see what it is connected to. Start with one, then follow the lines.'}
        </p>
      </div>

      <div className="kg-onb-stage grid lg:grid-cols-[1.45fr_.85fr] border border-[#bfc2b8] dark:border-[#3a403b] bg-[#f8f7f1] dark:bg-[#1d211e] flex-1 min-h-[430px]">
        <div className="kg-onb-stage-graph relative min-h-[390px] lg:min-h-[430px] border-b lg:border-b-0 lg:border-r border-[#bfc2b8] dark:border-[#3a403b] overflow-hidden">
          <div className="kg-onb-grid absolute inset-0" />
          <div className="absolute top-3.5 left-3.5 z-10 inline-flex items-center gap-2 px-2.5 py-1 bg-[#f2f0e8]/90 dark:bg-[#171a18]/90 border border-[#c9cbc2] dark:border-[#3a403b] text-[9px] font-bold tracking-[0.18em] uppercase text-[#5f665f] dark:text-[#b9c0b9]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#087f5b]" />
            Demo graph · 示例图谱
          </div>

          <DemoGraph selectedId={selected.id} edges={edges} onSelect={selectNode} />

          <div className="absolute bottom-3.5 left-3.5 right-3.5 z-10 flex items-center justify-between gap-3 text-[10px] tracking-wide text-[#747a75] dark:text-[#9aa39c]">
            <span>{language === 'zh' ? '点击节点 · Ctrl 点击另一个 = 连线' : 'Click a node · Ctrl-click another to link'}</span>
            <span className="font-mono uppercase">04 nodes / {String(edges.length).padStart(2, '0')} links</span>
          </div>
        </div>

        <aside className="flex flex-col p-5 sm:p-6 min-w-0" aria-live="polite">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#087f5b] dark:text-[#3fbf8f]">
              Selected node · 当前节点
            </span>
            <span className="w-3 h-3 shrink-0" style={{ backgroundColor: DEMO_TONE[selected.tone] }} />
          </div>

          <div className="mt-4">
            <div className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#747a75] dark:text-[#9aa39c]">
              {selected.labelEn}
            </div>
            <h3 className="mt-1 text-3xl font-black tracking-[-0.035em]">
              {language === 'zh' ? selected.label : selected.labelEn}
            </h3>
            <div className="mt-2 inline-flex items-center gap-2 text-[10px] text-[#5f665f] dark:text-[#b9c0b9]">
              <span className="px-1.5 py-0.5 border border-[#c9cbc2] dark:border-[#3a403b]">
                {language === 'zh' ? selected.kind : selected.kindEn}
              </span>
              <span className="opacity-60">NODE {DEMO_NODES.findIndex((n) => n.id === selected.id) + 1} / 4</span>
            </div>
            <p className="kg-onb-node-desc mt-4 text-[13px] leading-6 text-[#3d443e] dark:text-[#d6ddd6]">
              {language === 'zh' ? selected.description : selected.descriptionEn}
            </p>
          </div>

          <div className="mt-6 pt-5 border-t border-[#d8d8cf] dark:border-[#3a403b]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#747a75] dark:text-[#9aa39c]">
                Direct connections · 直接关联
              </span>
              <span className="text-[10px] font-mono text-[#747a75]">{neighborNodes.length}</span>
            </div>

            {neighborNodes.length === 0 ? (
              <p className="mt-3 text-xs text-[#747a75]">
                {language === 'zh' ? '这个节点还没有直接关联。' : 'This node has no direct connections yet.'}
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {neighborNodes.map((node, index) => (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => setSelectedId(node.id)}
                    className="kg-onb-neighbor group w-full flex items-center gap-3 text-left px-3 py-2.5 border border-[#d8d8cf] dark:border-[#3a403b] bg-[#f2f0e8] dark:bg-[#171a18] hover:border-[#087f5b] hover:bg-white dark:hover:bg-[#232824] transition cursor-pointer"
                  >
                    <span className="text-[10px] font-mono text-[#747a75]">0{index + 1}</span>
                    <span className="w-2 h-2 shrink-0" style={{ backgroundColor: DEMO_TONE[node.tone] }} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-semibold truncate">
                        {language === 'zh' ? node.label : node.labelEn}
                      </span>
                      <span className="block text-[10px] text-[#747a75] dark:text-[#9aa39c] uppercase tracking-wide">
                        {node.labelEn}
                      </span>
                    </span>
                    <Icon name="arrowUpRight" className="w-3.5 h-3.5 text-[#747a75] group-hover:text-[#087f5b] shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="kg-onb-shortcut mt-4 pt-3 border-t border-[#d8d8cf] dark:border-[#3a403b]">
            <div className="text-[9px] font-bold tracking-[0.2em] uppercase text-[#747a75] dark:text-[#9aa39c]">
              Shortcut · 画一条关系
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <kbd className="px-1.5 py-0.5 bg-[#171916] text-white font-mono text-[9px] leading-none">Ctrl</kbd>
              <span className="text-[#747a75]">+</span>
              <span className="px-1.5 py-0.5 border border-[#bfc2b8] dark:border-[#3a403b] text-[10px] font-medium">
                {language === 'zh' ? '点击第二个节点' : 'click a second node'}
              </span>
            </div>
            <p className="mt-2 text-[10px] leading-5 text-[#5f665f] dark:text-[#b9c0b9]">
              {language === 'zh'
                ? '先点一个节点，再按住 Ctrl 点另一个，两个词条之间立即出现一条实线。'
                : 'Select one node, then Ctrl-click another to draw a solid link between them immediately.'}
            </p>
          </div>

        </aside>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[11px] text-[#5f665f] dark:text-[#b9c0b9] hover:text-[#087f5b] dark:hover:text-[#3fbf8f] cursor-pointer"
        >
          <Icon name="chevronLeft" className="w-3.5 h-3.5" />
          {language === 'zh' ? '返回介绍' : 'Back to intro'}
        </button>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onContinue}
            className="group inline-flex items-center gap-3 bg-[#171916] dark:bg-[#087f5b] text-white pl-5 pr-4 py-3 text-sm font-semibold border-r-[6px] border-[#e23d28] hover:-translate-y-0.5 transition-transform cursor-pointer"
          >
            {language === 'zh' ? '继续，试试 Ctrl 连线' : 'Continue: try a Ctrl link'}
            <Icon name="arrowUpRight" className="w-4 h-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </button>
        </div>
      </div>
    </section>
  )
}

function Edges({
  language,
  onBack,
  onContinue,
}: {
  language: Language
  onBack: () => void
  onContinue: () => void
}) {
  const [selectedId, setSelectedId] = useState('water')
  const [links, setLinks] = useState<{ source: string; target: string; style: 'solid' | 'dashed' }[]>([])
  const [menu, setMenu] = useState<{ x: number; y: number; source: string; target: string } | null>(null)
  const [created, setCreated] = useState(false)
  const [dashed, setDashed] = useState(false)
  const [deleted, setDeleted] = useState(false)

  const edges: DemoEdge[] = useMemo(
    () => [
      ...DEMO_EDGES,
      ...links.map((link) => ({
        source: link.source,
        target: link.target,
        label: '连接',
        labelEn: link.style === 'dashed' ? 'dashed link' : 'link',
        extra: true,
        style: link.style,
      })),
    ],
    [links],
  )

  const selectNode = (id: string, additive: boolean) => {
    if (additive && selectedId !== id) {
      const exists = edges.some(
        (e) =>
          (e.source === selectedId && e.target === id) ||
          (e.source === id && e.target === selectedId),
      )
      if (!exists) {
        setLinks((prev) => [...prev, { source: selectedId, target: id, style: 'solid' }])
        setCreated(true)
        setDeleted(false)
      }
      return
    }
    setSelectedId(id)
  }

  const toggleStyle = () => {
    if (!menu) return
    setLinks((prev) =>
      prev.map((link) =>
        (link.source === menu.source && link.target === menu.target) ||
        (link.source === menu.target && link.target === menu.source)
          ? { ...link, style: link.style === 'solid' ? 'dashed' : 'solid' }
          : link,
      ),
    )
    const current = links.find(
      (l) =>
        (l.source === menu.source && l.target === menu.target) ||
        (l.source === menu.target && l.target === menu.source),
    )
    if (current?.style === 'solid') setDashed(true)
    setMenu(null)
  }

  const deleteLink = () => {
    if (!menu) return
    setLinks((prev) =>
      prev.filter(
        (link) =>
          !(
            (link.source === menu.source && link.target === menu.target) ||
            (link.source === menu.target && link.target === menu.source)
          ),
      ),
    )
    setDeleted(true)
    setMenu(null)
  }

  const steps = [
    {
      done: created,
      title: language === 'zh' ? 'Ctrl + 点击两个节点' : 'Ctrl-click two nodes',
      desc: language === 'zh' ? '先点一个，再按住 Ctrl 点另一个。' : 'Select one, then Ctrl-click another.',
    },
    {
      done: dashed,
      title: language === 'zh' ? '右键连线，改为虚线' : 'Right-click, make it dashed',
      desc: language === 'zh' ? '在线上点右键，选择「改为虚线」。' : 'Right-click the line and choose “Make dashed”.',
    },
    {
      done: deleted,
      title: language === 'zh' ? '再次右键，删除连线' : 'Right-click again, delete it',
      desc: language === 'zh' ? '再右键一次，选择「删除这条连线」。' : 'Right-click and choose “Delete this link”.',
    },
  ]

  return (
    <section className="kg-onb-edges kg-onb-enter flex-1 flex flex-col py-4 lg:py-5">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-2.5 text-[10px] font-bold tracking-[0.22em] uppercase text-[#747a75] dark:text-[#9aa39c]">
            <span className="w-7 h-px bg-[#171916] dark:bg-[#f0f0e9]" />
            03 · Draw & edit a connection
          </div>
          <h2 className="kg-onb-discover-title mt-2 text-[clamp(2.1rem,4.6vw,4rem)] leading-[0.95] font-black tracking-[-0.045em]">
            Draw a line.
            <br />
            <span className="text-[#087f5b]">Then edit it.</span>
          </h2>
        </div>
        <p className="max-w-[36ch] text-sm leading-6 text-[#5f665f] dark:text-[#b9c0b9]">
          {language === 'zh'
            ? '亲手画一条线，再右键它：改成虚线，或者删除。线的颜色会和节点所属领域一致。'
            : 'Draw a link yourself, then right-click it: make it dashed, or delete it. The line takes the domain colour.'}
        </p>
      </div>

      <div className="kg-onb-stage grid lg:grid-cols-[1.45fr_.85fr] border border-[#bfc2b8] dark:border-[#3a403b] bg-[#f8f7f1] dark:bg-[#1d211e] flex-1 min-h-[430px]">
        <div className="kg-onb-stage-graph relative min-h-[390px] lg:min-h-[430px] border-b lg:border-b-0 lg:border-r border-[#bfc2b8] dark:border-[#3a403b] overflow-hidden">
          <div className="kg-onb-grid absolute inset-0" />
          <div className="absolute top-3.5 left-3.5 z-10 inline-flex items-center gap-2 px-2.5 py-1 bg-[#f2f0e8]/90 dark:bg-[#171a18]/90 border border-[#c9cbc2] dark:border-[#3a403b] text-[9px] font-bold tracking-[0.18em] uppercase text-[#5f665f] dark:text-[#b9c0b9]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#087f5b]" />
            Practice graph · 练习
          </div>

          <DemoGraph
            selectedId={selectedId}
            edges={edges}
            onSelect={selectNode}
            onEdgeContextMenu={(edge, x, y) => setMenu({ x, y, source: edge.source, target: edge.target })}
          />

          <div className="absolute bottom-3.5 left-3.5 right-3.5 z-10 flex items-center justify-between gap-3 text-[10px] tracking-wide text-[#747a75] dark:text-[#9aa39c]">
            <span>{language === 'zh' ? 'Ctrl 点击连线 · 右键编辑' : 'Ctrl-click to link · right-click to edit'}</span>
            <span className="font-mono uppercase">04 nodes / {String(edges.length).padStart(2, '0')} links</span>
          </div>
        </div>

        <aside className="flex flex-col p-5 sm:p-6 min-w-0">
          <div className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#087f5b] dark:text-[#3fbf8f]">
            Edit the link · 编辑连线
          </div>
          <p className="mt-3 text-[12px] leading-6 text-[#3d443e] dark:text-[#d6ddd6]">
            {!created
              ? language === 'zh'
                ? '先按住 Ctrl，点击另一个节点，画出一条新线。'
                : 'Hold Ctrl and click another node to draw a new link.'
              : language === 'zh'
                ? '线已经出现了。把鼠标移到线上，点右键，试试两个操作。'
                : 'The line is there. Right-click it and try both actions.'}
          </p>

          <div className="mt-5 space-y-2">
            {steps.map((step, i) => (
              <div
                key={i}
                className={`flex items-start gap-3 px-3 py-2.5 border ${
                  step.done
                    ? 'border-[#087f5b] bg-[#087f5b]/5'
                    : 'border-[#d8d8cf] dark:border-[#3a403b] bg-[#f2f0e8] dark:bg-[#171a18]'
                }`}
              >
                <span className={`w-5 h-5 shrink-0 flex items-center justify-center text-[10px] font-mono ${step.done ? 'bg-[#087f5b] text-white' : 'border border-[#bfc2b8] dark:border-[#3a403b] text-[#747a75]'}`}>
                  {step.done ? '✓' : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-[12px] font-semibold">{step.title}</span>
                  <span className="block mt-0.5 text-[10px] leading-5 text-[#747a75] dark:text-[#9aa39c]">{step.desc}</span>
                </span>
              </div>
            ))}
          </div>

          <p className="mt-auto pt-5 text-[10px] leading-5 text-[#747a75] dark:text-[#9aa39c]">
            {language === 'zh'
              ? '这只是练习图：不会写入知识库，也不影响正式连线。'
              : 'This is a practice graph: nothing is written to your library.'}
          </p>
        </aside>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[11px] text-[#5f665f] dark:text-[#b9c0b9] hover:text-[#087f5b] dark:hover:text-[#3fbf8f] cursor-pointer"
        >
          <Icon name="chevronLeft" className="w-3.5 h-3.5" />
          {language === 'zh' ? '返回介绍' : 'Back'}
        </button>
        <button
          type="button"
          onClick={onContinue}
          className="group inline-flex items-center gap-3 bg-[#171916] dark:bg-[#087f5b] text-white pl-5 pr-4 py-3 text-sm font-semibold border-r-[6px] border-[#e23d28] hover:-translate-y-0.5 transition-transform cursor-pointer"
        >
          {language === 'zh' ? '继续，创建第一个节点' : 'Continue: create your first node'}
          <Icon name="arrowUpRight" className="w-4 h-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
        </button>
      </div>

      {menu && createPortal(
        <>
          <div
            className="fixed inset-0 z-[120]"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu(null)
            }}
          />
          <div
            className="fixed z-[130] w-56 bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 shadow-xl py-1"
            style={{
              left: Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1000) - 240),
              top: Math.min(menu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 150),
            }}
          >
            <div className="px-3 py-2 text-[9px] font-bold tracking-[0.18em] uppercase text-[#747a75] border-b border-zinc-100 dark:border-zinc-800">
              Demo link · 示例连线
            </div>
            <button
              type="button"
              onClick={toggleStyle}
              className="w-full text-left px-3 py-2 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              {links.find(
                (l) =>
                  (l.source === menu.source && l.target === menu.target) ||
                  (l.source === menu.target && l.target === menu.source),
              )?.style === 'dashed'
                ? language === 'zh'
                  ? '改为实线'
                  : 'Make solid'
                : language === 'zh'
                  ? '改为虚线'
                  : 'Make dashed'}
            </button>
            <button
              type="button"
              onClick={deleteLink}
              className="w-full text-left px-3 py-2 text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
            >
              {language === 'zh' ? '删除这条连线' : 'Delete this link'}
            </button>
          </div>
        </>,
        document.body,
      )}
    </section>
  )
}

function Create({
  language,
  nodeCount,
  onCreate,
}: {
  language: Language
  nodeCount: number
  onCreate: () => void
}) {
  const fields =
    language === 'zh'
      ? [
          ['01', '名称', '先写下你想探索的那个词。'],
          ['02', '领域', '放进九个领域之一，给它一个坐标。'],
          ['03', '定义', '一两句话说明它是什么，之后再慢慢长。'],
        ]
      : [
          ['01', 'Name', 'Start with the word you want to explore.'],
          ['02', 'Domain', 'Place it in one of nine domains.'],
          ['03', 'Definition', 'One or two sentences; let it grow later.'],
        ]

  return (
    <section className="kg-onb-create kg-onb-enter flex-1 grid lg:grid-cols-[1.05fr_.95fr] gap-10 lg:gap-14 items-center py-8 lg:py-10">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5 text-[10px] font-bold tracking-[0.22em] uppercase text-[#747a75] dark:text-[#9aa39c]">
          <span className="w-7 h-px bg-[#171916] dark:bg-[#f0f0e9]" />
          04 · Create your first node
        </div>

        <h2 className="kg-onb-create-title mt-5 text-[clamp(2.8rem,6.2vw,5.4rem)] leading-[0.9] font-black tracking-[-0.055em]">
          Your garden
          <br />
          is <span className="text-[#087f5b]">waiting.</span>
        </h2>

        <p className="kg-onb-create-lead mt-6 text-xl sm:text-2xl font-semibold tracking-tight">
          {language === 'zh' ? '你的知识花园已经准备好了。' : 'Your garden is ready.'}
        </p>
        <p className="mt-2 text-sm leading-7 text-[#5f665f] dark:text-[#b9c0b9]">
          {language === 'zh' ? '现在，添加第一个你想探索的知识吧！' : 'Now add the first piece of knowledge you want to explore.'}
        </p>

        <div className="mt-7 border-y border-[#c9cbc2] dark:border-[#3a403b] divide-y divide-[#c9cbc2] dark:divide-[#3a403b]">
          {fields.map(([no, label, desc]) => (
            <div key={no} className="flex items-start gap-3 py-3">
              <span className="text-[10px] font-mono text-[#747a75] pt-0.5">{no}</span>
              <span className="w-14 shrink-0 text-[12px] font-bold">{label}</span>
              <span className="text-[11px] leading-5 text-[#747a75] dark:text-[#9aa39c]">{desc}</span>
            </div>
          ))}
        </div>

        <div className="mt-7 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onCreate}
            className="group inline-flex items-center gap-3 bg-[#171916] dark:bg-[#087f5b] text-white pl-5 pr-4 py-3.5 text-sm font-semibold border-r-[6px] border-[#e23d28] hover:-translate-y-0.5 transition-transform cursor-pointer"
          >
            {language === 'zh' ? '创建第一个知识节点' : 'Create your first node'}
            <Icon name="arrowUpRight" className="w-4 h-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </button>
          <span className="text-[11px] text-[#747a75] dark:text-[#9aa39c]">
            {language === 'zh' ? '使用现有词条表单 · AI 可选' : 'Uses the existing form · AI optional'}
          </span>
        </div>

        <p className="mt-3 text-[10px] leading-5 text-[#747a75] dark:text-[#9aa39c]">
          {nodeCount > 0
            ? language === 'zh'
              ? `花园里已有的 ${nodeCount} 个词条会完整保留；新节点与它们并存。`
              : `Your existing ${nodeCount} nodes stay untouched; the new node joins them.`
            : language === 'zh'
              ? '保存成功后会写入正式知识库，并自动定位到新节点。'
              : 'Once saved, it enters the real library and the graph focuses on it.'}
        </p>
      </div>

      <div aria-hidden="true" className="kg-onb-create-art relative w-full max-w-[460px] mx-auto hidden sm:block">
        <div className="absolute -left-3 -top-3 w-20 h-20 bg-[#f2c230] border border-[#171916] dark:border-[#f0f0e9]" />
        <div className="relative border border-[#171916] dark:border-[#3a403b] bg-[#f8f7f1] dark:bg-[#1d211e] p-5 sm:p-7">
          <div className="flex items-center justify-between text-[9px] font-bold tracking-[0.2em] uppercase text-[#747a75] dark:text-[#9aa39c]">
            <span>New node / 01</span>
            <span className="w-2.5 h-2.5 bg-[#087f5b]" />
          </div>
          <div className="mt-8 border-b border-[#171916] dark:border-[#f0f0e9] pb-2">
            <div className="text-[10px] uppercase tracking-[0.18em] text-[#747a75]">{language === 'zh' ? '名称' : 'NAME'}</div>
            <div className="mt-1 text-2xl font-black tracking-tight opacity-30">________</div>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-4">
            <div>
              <div className="text-[9px] uppercase tracking-[0.18em] text-[#747a75]">{language === 'zh' ? '领域' : 'DOMAIN'}</div>
              <div className="mt-1 h-5 border border-[#bfc2b8] dark:border-[#3a403b] bg-[#e8e6dc] dark:bg-[#232824]" />
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-[0.18em] text-[#747a75]">{language === 'zh' ? '标签' : 'TAGS'}</div>
              <div className="mt-1 h-5 border border-[#bfc2b8] dark:border-[#3a403b] bg-[#e8e6dc] dark:bg-[#232824]" />
            </div>
          </div>
          <div className="mt-5">
            <div className="text-[9px] uppercase tracking-[0.18em] text-[#747a75]">{language === 'zh' ? '定义' : 'DEFINITION'}</div>
            <div className="mt-2 space-y-2">
              <div className="h-1.5 bg-[#c9cbc2] dark:bg-[#3a403b] w-full" />
              <div className="h-1.5 bg-[#c9cbc2] dark:bg-[#3a403b] w-5/6" />
              <div className="h-1.5 bg-[#c9cbc2] dark:bg-[#3a403b] w-2/3" />
            </div>
          </div>
          <div className="mt-8 flex items-center justify-between text-[9px] font-bold tracking-[0.18em] uppercase text-[#087f5b]">
            <span>Ready to plant</span>
            <span>→</span>
          </div>
          <div className="absolute -bottom-3 -right-3 w-16 h-16 border border-[#171916] dark:border-[#f0f0e9] bg-[#e23d28]" />
        </div>
      </div>
    </section>
  )
}

function Created({
  language,
  first,
  title,
  englishName,
  domainLabel,
  onExplore,
  onAddAnother,
}: {
  language: Language
  first: boolean
  title: string
  englishName: string
  domainLabel: string
  onExplore: () => void
  onAddAnother: () => void
}) {
  return (
    <section className="kg-onb-created kg-onb-enter flex-1 flex items-center justify-center py-10">
      <div className="w-full max-w-2xl">
        <div className="flex items-center gap-3 text-[10px] font-bold tracking-[0.22em] uppercase text-[#087f5b] dark:text-[#3fbf8f]">
          <span className="w-9 h-9 bg-[#087f5b] text-white flex items-center justify-center">
            <Icon name="check" className="w-4 h-4" />
          </span>
          Saved to the garden · 已写入知识库
        </div>

        <h2 className="kg-onb-created-title mt-6 text-[clamp(2.5rem,5.8vw,5rem)] leading-[0.92] font-black tracking-[-0.05em]">
          {first ? 'Your first node' : 'Your next node'}
          <br />
          is <span className="text-[#087f5b]">alive!</span>
        </h2>
        <p className="mt-4 text-lg font-semibold tracking-tight">
          {first
            ? language === 'zh'
              ? '你的第一个知识节点诞生了！'
              : 'Your first knowledge node is alive.'
            : language === 'zh'
              ? '新的知识节点已经长出来了！'
              : 'Another piece of knowledge has taken root.'}
        </p>

        <div className="mt-8 border border-[#bfc2b8] dark:border-[#3a403b] bg-[#f8f7f1] dark:bg-[#1d211e] p-5 sm:p-6 flex items-center gap-4">
          <span className="w-3 h-14 shrink-0 bg-[#087f5b]" />
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#747a75] dark:text-[#9aa39c]">
              {domainLabel || (language === 'zh' ? '知识花园' : 'Knowledge garden')}
            </div>
            <div className="mt-1 text-2xl font-black tracking-tight truncate">{title || (language === 'zh' ? '新词条' : 'New node')}</div>
            {englishName && <div className="mt-0.5 text-[11px] text-[#747a75] dark:text-[#9aa39c] truncate">{englishName}</div>}
          </div>
          <span className="text-[9px] font-mono tracking-[0.16em] text-[#747a75]">LIVE</span>
        </div>

        <p className="mt-4 text-[11px] leading-6 text-[#747a75] dark:text-[#9aa39c]">
          {language === 'zh'
            ? '它已经写入正式图谱，并在所属领域的分类树中高亮。你可以继续添加，或回到花园里慢慢看。'
            : 'It is now in your real graph, highlighted inside its domain tree. Keep adding, or return and explore.'}
        </p>

        <div className="mt-7 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onExplore}
            className="group inline-flex items-center gap-3 bg-[#171916] dark:bg-[#087f5b] text-white pl-5 pr-4 py-3.5 text-sm font-semibold border-r-[6px] border-[#e23d28] hover:-translate-y-0.5 transition-transform cursor-pointer"
          >
            {language === 'zh' ? '探索我的花园' : 'Explore my garden'}
            <Icon name="arrowUpRight" className="w-4 h-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </button>
          <button
            type="button"
            onClick={onAddAnother}
            className="px-4 py-3 text-[12px] font-medium border border-[#bfc2b8] dark:border-[#3a403b] hover:bg-[#e8e6dc] dark:hover:bg-[#232824] transition cursor-pointer"
          >
            {language === 'zh' ? '再添加一个' : 'Add another node'}
          </button>
        </div>
      </div>
    </section>
  )
}

function DemoGraph({
  selectedId,
  edges,
  onSelect,
  onEdgeContextMenu,
}: {
  selectedId: string
  edges: DemoEdge[]
  onSelect: (id: string, additive: boolean) => void
  onEdgeContextMenu?: (edge: DemoEdge, x: number, y: number) => void
}) {
  const selected = DEMO_NODES.find((n) => n.id === selectedId) ?? DEMO_NODES[0]
  const neighbors = new Set(
    edges
      .filter((e) => e.source === selectedId || e.target === selectedId)
      .map((e) => (e.source === selectedId ? e.target : e.source)),
  )

  return (
    <svg
      viewBox="0 0 800 520"
      role="img"
      aria-label="示例知识图谱：水、水循环、蒸发与热量"
      className="absolute inset-0 h-full w-full"
    >
      <defs>
        <marker id="kg-onb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#747a75" />
        </marker>
        <marker id="kg-onb-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#087f5b" />
        </marker>
      </defs>

      {edges.map((edge) => {
        const a = DEMO_NODES.find((n) => n.id === edge.source)!
        const b = DEMO_NODES.find((n) => n.id === edge.target)!
        const active = edge.source === selectedId || edge.target === selectedId
        const manual = !!edge.extra
        const dashed = edge.style === 'dashed' || (!manual && !active)
        const mx = (a.x + b.x) / 2
        const my = (a.y + b.y) / 2
        const color = manual ? DEMO_TONE[a.tone] : active ? '#087f5b' : '#9aa39c'
        return (
          <g key={`${edge.source}-${edge.target}`}>
            <line
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={color}
              strokeWidth={manual ? 2.8 : active ? 2.2 : 1.2}
              strokeDasharray={dashed ? '5 6' : undefined}
              markerEnd={manual ? undefined : active ? 'url(#kg-onb-arrow-active)' : 'url(#kg-onb-arrow)'}
              opacity={manual || active ? 1 : 0.65}
            />
            {manual && onEdgeContextMenu && (
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(0,0,0,0.001)"
                strokeWidth={22}
                style={{ cursor: 'context-menu' }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onEdgeContextMenu(edge, e.clientX, e.clientY)
                }}
              />
            )}
            <text
              x={mx}
              y={my - 7}
              textAnchor="middle"
              fill={manual ? color : active ? '#087f5b' : '#747a75'}
              fontSize="9"
              fontWeight="700"
              letterSpacing="0.16em"
              style={{ pointerEvents: 'none' }}
            >
              {edge.labelEn.toUpperCase()}
            </text>
          </g>
        )
      })}

      {DEMO_NODES.map((node) => {
        const active = node.id === selectedId
        const near = neighbors.has(node.id)
        const primary = node.label
        const primarySize = primary.length > 5 ? 15 : primary.length > 2 ? 18 : 22
        return (
          <g
            key={node.id}
            role="button"
            tabIndex={0}
            aria-label={`${node.label} ${node.labelEn}`}
            aria-pressed={active}
            onClick={(e) => onSelect(node.id, e.ctrlKey || e.metaKey)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelect(node.id, false)
              }
            }}
            style={{ cursor: 'pointer', outline: 'none' }}
          >
            {active && (
              <circle
                cx={node.x}
                cy={node.y}
                r={76}
                fill="none"
                stroke={DEMO_TONE[node.tone]}
                strokeWidth="1.5"
                strokeDasharray="3 6"
              />
            )}
            <circle
              cx={node.x}
              cy={node.y}
              r={58}
              fill={active ? '#171916' : near ? '#f2c230' : '#f2f0e8'}
              stroke={active ? DEMO_TONE[node.tone] : '#171916'}
              strokeWidth={active ? 3 : 1.4}
            />
            <text
              x={node.x}
              y={node.y - 2}
              textAnchor="middle"
              fill={active ? '#ffffff' : '#171916'}
              fontSize={primarySize}
              fontWeight="800"
              letterSpacing="-0.03em"
            >
              {primary}
            </text>
            <text
              x={node.x}
              y={node.y + 18}
              textAnchor="middle"
              fill={active ? '#d8d8cf' : '#5f665f'}
              fontSize="8.5"
              fontWeight="700"
              letterSpacing="0.14em"
            >
              {node.labelEn.toUpperCase()}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
