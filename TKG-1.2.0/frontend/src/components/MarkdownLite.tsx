import React from 'react'

/**
 * 轻量 Markdown 渲染（只服务「研究笔记」）：
 * 支持编号/无序列表、小标题、引用、粗体、行内代码与 http(s) 链接。
 *
 * 不引入第三方解析器、也不使用 dangerouslySetInnerHTML —— 笔记是用户输入，
 * 只按白名单生成 React 元素，链接仅放行 http/https。
 */

const INLINE_RE = /(\[[^\]]+\]\((https?:\/\/[^\s)]+)\))|(\*\*[^*]+\*\*)|(`[^`]+`)/g

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0
    if (idx > last) out.push(text.slice(last, idx))
    const token = m[0]
    if (token.startsWith('[')) {
      const label = token.slice(1, token.indexOf(']'))
      const href = m[2]
      out.push(
        <a
          key={`${keyPrefix}-a${n++}`}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-emerald-700 dark:text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 break-all hover:decoration-emerald-500"
        >
          {label}
        </a>,
      )
    } else if (token.startsWith('**')) {
      out.push(
        <strong key={`${keyPrefix}-b${n++}`} className="font-semibold text-zinc-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>,
      )
    } else {
      out.push(
        <code
          key={`${keyPrefix}-c${n++}`}
          className="px-1 py-0.5 text-[11px] bg-zinc-200/70 dark:bg-zinc-800 rounded-sm text-zinc-800 dark:text-zinc-100"
        >
          {token.slice(1, -1)}
        </code>,
      )
    }
    last = idx + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const isNumbered = (line: string) => /^\s*\d+[.)]\s+/.test(line)
const isBullet = (line: string) => /^\s*[-*]\s+/.test(line)
const isHeading = (line: string) => /^\s*#{1,3}\s+/.test(line)
const isQuote = (line: string) => /^\s*>\s?/.test(line)

export default function MarkdownLite({ text, className = '' }: { text: string; className?: string }) {
  if (!text?.trim()) return null
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    if (isHeading(line)) {
      const level = Math.min(3, (line.match(/^\s*(#+)/)?.[1].length ?? 1))
      const body = line.replace(/^\s*#+\s+/, '')
      const cls =
        level === 1
          ? 'text-sm font-bold'
          : level === 2
            ? 'text-[13px] font-semibold'
            : 'text-xs font-semibold'
      blocks.push(
        <p key={`h${key++}`} className={`${cls} text-zinc-900 dark:text-white pt-1`}>
          {renderInline(body, `h${key}`)}
        </p>,
      )
      i += 1
      continue
    }

    if (isQuote(line)) {
      const buf: string[] = []
      while (i < lines.length && isQuote(lines[i]) && lines[i].trim()) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push(
        <blockquote
          key={`q${key++}`}
          className="border-l-2 border-emerald-400/60 pl-2.5 text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-pre-line"
        >
          {renderInline(buf.join('\n'), `q${key}`)}
        </blockquote>,
      )
      continue
    }

    if (isNumbered(line) || isBullet(line)) {
      const numbered = isNumbered(line)
      const start = numbered ? Number(line.match(/^\s*(\d+)/)?.[1] ?? 1) : 1
      const items: string[] = []
      while (i < lines.length && (numbered ? isNumbered(lines[i]) : isBullet(lines[i]))) {
        items.push(lines[i].replace(numbered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/, ''))
        i += 1
      }
      const Tag = numbered ? 'ol' : 'ul'
      blocks.push(
        React.createElement(
          Tag,
          {
            key: `l${key++}`,
            start: numbered ? start : undefined,
            className: numbered
              ? 'list-decimal pl-5 space-y-1 text-xs leading-relaxed text-zinc-700 dark:text-zinc-200 marker:text-emerald-600/70'
              : 'list-disc pl-5 space-y-1 text-xs leading-relaxed text-zinc-700 dark:text-zinc-200 marker:text-emerald-600/70',
          },
          items.map((item, idx) => (
            <li key={idx} className="pl-0.5">
              {renderInline(item, `li${key}-${idx}`)}
            </li>
          )),
        ),
      )
      continue
    }

    const buf: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !isNumbered(lines[i]) &&
      !isBullet(lines[i]) &&
      !isHeading(lines[i]) &&
      !isQuote(lines[i])
    ) {
      buf.push(lines[i])
      i += 1
    }
    blocks.push(
      <p key={`p${key++}`} className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-200 whitespace-pre-line">
        {renderInline(buf.join('\n'), `p${key}`)}
      </p>,
    )
  }

  return <div className={`space-y-2 ${className}`}>{blocks}</div>
}
