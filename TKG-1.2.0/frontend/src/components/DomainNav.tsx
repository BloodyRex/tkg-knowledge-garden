// 领域导航 —— 画布的「上边框」。
//
// 与左侧彩线（`.kg-canvas::before`，宽 7px 的九段竖线）严格对齐：
//   · 顶部彩线同样 **7px** 粗，颜色/顺序/分段比例与左侧完全一致；
//   · 九个领域按钮等宽（flex-1）铺满整条上边框，不留残余细线；
//   · 选中态用「该领域自己的颜色」作底，而不是统一的绿色。
import { useStore } from '../store'
import { t } from '../i18n'

/** 与左侧彩线同粗（`.kg-canvas::before { width: 7px }`） */
const LINE = '7px'

export default function DomainNav() {
  const domains = useStore((s) => s.domains)
  const domain = useStore((s) => s.domain)
  const setDomain = useStore((s) => s.setDomain)
  const language = useStore((s) => s.language)

  const list = domains.filter((d) => d.id !== 'all')
  const off =
    'bg-[#f6f5f0] dark:bg-[#171a18] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'

  return (
    <div className="flex w-full items-stretch border-b border-zinc-300/80 dark:border-zinc-700/80">
      {list.map((d, i) => {
        const active = domain === d.id
        return (
          <button
            key={d.id}
            type="button"
            onClick={() => setDomain(d.id)}
            aria-pressed={active}
            title={t(d.label, language)}
            className={`flex min-w-0 flex-1 flex-col cursor-pointer transition ${
              active ? 'text-white' : off
            } border-l border-zinc-300/50 dark:border-zinc-700/50`}
            style={
              active
                ? { backgroundColor: d.color, ...(i === 0 ? { borderLeft: `${LINE} solid ${d.color}` } : {}) }
                : { ...(i === 0 ? { borderLeft: `${LINE} solid ${d.color}` } : {}) }
            }
          >
            {/* 顶端彩线：与左侧竖线同粗同色，九段连成一条完整彩线 */}
            <span aria-hidden="true" className="block w-full" style={{ height: LINE, background: d.color }} />
            <span className="truncate px-1 py-[10px] text-center text-[11px] font-medium leading-none">
              {t(d.label, language)}
            </span>
          </button>
        )
      })}
    </div>
  )
}
