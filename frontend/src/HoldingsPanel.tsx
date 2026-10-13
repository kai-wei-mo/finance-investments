import { useEffect, useMemo, useRef, useState } from 'react'
import { money, openSymbol, pct, toneOf, type Holding } from './api'

const SLICE_COLORS = [
  '#13293d',
  '#1d6a9a',
  '#1f8a4c',
  '#c9842a',
  '#5c6b73',
  '#457b9d',
  '#6d597a',
  '#bc6c25',
  '#386641',
  '#9b2226',
  '#1d3557',
  '#b08968',
  '#52796f',
  '#7f5539',
  '#354f52',
]

function sliceColor(index: number): string {
  if (index < SLICE_COLORS.length) return SLICE_COLORS[index]
  const hue = Math.round((index * 137.508) % 360)
  return `hsl(${hue} 32% 36%)`
}

function donutPath(cx: number, cy: number, outer: number, inner: number, a0: number, a1: number): string {
  const sweep = a1 - a0
  if (sweep >= Math.PI * 2 - 1e-4) {
    return [
      `M ${cx + outer} ${cy}`,
      `A ${outer} ${outer} 0 1 1 ${cx - outer} ${cy}`,
      `A ${outer} ${outer} 0 1 1 ${cx + outer} ${cy}`,
      `M ${cx + inner} ${cy}`,
      `A ${inner} ${inner} 0 1 0 ${cx - inner} ${cy}`,
      `A ${inner} ${inner} 0 1 0 ${cx + inner} ${cy}`,
      'Z',
    ].join(' ')
  }
  const large = sweep > Math.PI ? 1 : 0
  const x0 = cx + outer * Math.cos(a0)
  const y0 = cy + outer * Math.sin(a0)
  const x1 = cx + outer * Math.cos(a1)
  const y1 = cy + outer * Math.sin(a1)
  const xi1 = cx + inner * Math.cos(a1)
  const yi1 = cy + inner * Math.sin(a1)
  const xi0 = cx + inner * Math.cos(a0)
  const yi0 = cy + inner * Math.sin(a0)
  return `M ${x0} ${y0} A ${outer} ${outer} 0 ${large} 1 ${x1} ${y1} L ${xi1} ${yi1} A ${inner} ${inner} 0 ${large} 0 ${xi0} ${yi0} Z`
}

export function ChartGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path
        d="M1.8 12.2 5.6 8.1 8 10.1 14.2 3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.6 3.4h4.6V8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function Ticker({ symbol }: { symbol: string }) {
  if (symbol === 'Cash') return <span className="ticker">{symbol}</span>
  return (
    <button type="button" className="ticker" onClick={() => openSymbol(symbol)} title={`Open ${symbol}`}>
      <span>{symbol}</span>
      <ChartGlyph />
    </button>
  )
}

function shareText(n: number): string {
  return `${n.toLocaleString(undefined, { maximumFractionDigits: n < 10 ? 4 : 2 })} sh`
}

export function HoldingsPanel({
  date,
  holdings,
  total,
  simple,
  scrollable,
}: {
  date: string | null
  holdings: Holding[]
  total: number | null
  simple: number | null
  scrollable: boolean
}) {
  const [hover, setHover] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const scrollableRef = useRef(scrollable)
  scrollableRef.current = scrollable
  const arcs = useMemo(() => {
    const rows = [...holdings].filter((row) => row.value > 0).sort((a, b) => b.value - a.value)
    const sum = rows.reduce((acc, row) => acc + row.value, 0)
    let angle = -Math.PI / 2
    let colorI = 0
    return rows.map((row) => {
      const a0 = angle
      const weight = sum > 0 ? row.value / sum : 0
      const a1 = angle + weight * Math.PI * 2
      angle = a1
      const color = row.symbol === 'Cash' ? '#8d99ae' : sliceColor(colorI++)
      return { ...row, color, a0, a1, weight }
    })
  }, [holdings])

  useEffect(() => {
    const list = listRef.current
    if (!list || list.scrollTop === 0) return
    const y = window.scrollY
    list.scrollTop = 0
    if (window.scrollY !== y) window.scrollTo(0, y)
  }, [date])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const blockWheel = (event: WheelEvent) => {
      if (!scrollableRef.current) event.preventDefault()
    }
    list.addEventListener('wheel', blockWheel, { passive: false })
    return () => list.removeEventListener('wheel', blockWheel)
  }, [])

  function onListScroll() {
    const list = listRef.current
    if (!list || scrollableRef.current || list.scrollTop === 0) return
    const y = window.scrollY
    list.scrollTop = 0
    if (window.scrollY !== y) window.scrollTo(0, y)
  }

  const book = arcs.reduce((acc, row) => acc + row.value, 0)
  const active = arcs.find((row) => row.symbol === hover) ?? null
  const cx = 78
  const cy = 78

  return (
    <aside className="holdings">
      <div className="readout">
        <span className="muted">{date ?? '—'}</span>
        <strong>{money(total)}</strong>
        <span className={toneOf(simple)}>Simple return {pct(simple)}</span>
      </div>
      <div className="holdings-pie-slot">
        {arcs.length === 0 ? (
          <p className="muted">No positions on this date.</p>
        ) : (
          <svg viewBox="0 0 156 156" className="chart holdings-pie" role="img" aria-label="Holdings">
            {arcs.map((arc) => (
              <path
                key={arc.symbol}
                d={donutPath(cx, cy, hover === arc.symbol ? 70 : 64, 40, arc.a0, arc.a1)}
                fill={arc.color}
                opacity={hover === null || hover === arc.symbol ? 1 : 0.38}
                onPointerEnter={() => setHover(arc.symbol)}
                onPointerLeave={() => setHover(null)}
              />
            ))}
            <text x={cx} y={cy - 2} textAnchor="middle" className="pie-total">
              {active ? `${(100 * active.weight).toFixed(1)}%` : 'Book'}
            </text>
            <text x={cx} y={cy + 14} textAnchor="middle" className="tick">
              {active ? active.symbol : money(book)}
            </text>
          </svg>
        )}
      </div>
      <ul ref={listRef} className="holdings-legend" onScroll={onListScroll}>
        {arcs.map((arc) => (
          <li
            key={arc.symbol}
            className={hover === arc.symbol ? 'active' : ''}
            onPointerEnter={() => setHover(arc.symbol)}
            onPointerLeave={() => setHover(null)}
          >
            <span className="slice-swatch" style={{ background: arc.color }} />
            <span className="holding-name">
              <Ticker symbol={arc.symbol} />
              <span className="muted">{arc.symbol === 'Cash' ? 'not yet reinvested' : shareText(arc.shares)}</span>
            </span>
            <span className="holding-value">
              {money(arc.value)}
              <span className="muted">{(100 * arc.weight).toFixed(1)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </aside>
  )
}
