import { useState } from 'react'
import { money, pct, toneOf, type LotRow } from './api'
import { formatAxisNumber, niceNumericTicks, tickAnchor } from './axisTicks'

export function AlphaBars({ lots }: { lots: LotRow[] }) {
  const scored = lots
    .filter((l) => l.alpha !== null && l.alpha !== undefined && !Number.isNaN(Number(l.alpha)))
    .sort((a, b) => Number(a.alpha) - Number(b.alpha))
  if (!scored.length) return <p className="muted">No lot alphas.</p>
  const w = 920
  const rowH = 18
  const pad = { l: 130, r: 56, t: 8, b: 28 }
  const h = pad.t + pad.b + scored.length * rowH
  const alphas = scored.map((l) => 100 * Number(l.alpha))
  const min = Math.min(0, ...alphas)
  const max = Math.max(0, ...alphas)
  const span = max - min || 1
  const plotW = w - pad.l - pad.r
  const xAt = (v: number) => pad.l + ((v - min) / span) * plotW
  const xTicks = niceNumericTicks(min, max, plotW)
  const [hover, setHover] = useState<number | null>(null)

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="chart alpha-bars" role="img" aria-label="Lot alphas">
      <line x1={xAt(0)} x2={xAt(0)} y1={pad.t} y2={h - pad.b} className="zero" />
      {scored.map((l, i) => {
        const y = pad.t + i * rowH
        const a = alphas[i]
        const x0 = xAt(0)
        const x1 = xAt(a)
        const x = Math.min(x0, x1)
        const bw = Math.max(1.5, Math.abs(x1 - x0))
        const up = a >= 0
        return (
          <g
            key={`${l.lot_id}-${l.symbol}-${i}`}
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
          >
            <rect x={0} y={y} width={w} height={rowH} fill={hover === i ? '#eef4f8' : 'transparent'} />
            <text x={pad.l - 8} y={y + 13} className="tick" textAnchor="end">
              {l.symbol} #{l.lot_id} ({l.status === 'closed' ? 'C' : 'O'})
            </text>
            <rect x={x} y={y + 3} width={bw} height={rowH - 6} className={up ? 'candle up' : 'candle down'} />
          </g>
        )
      })}
      {xTicks.values.map((t, i) => (
        <text
          key={`${t}-${i}`}
          x={xAt(t)}
          y={h - 8}
          className="tick"
          textAnchor={tickAnchor(xAt(t), pad.l, w - pad.r)}
        >
          {formatAxisNumber(t, xTicks.step)}pp
        </text>
      ))}
      {hover !== null && (
        <foreignObject x={Math.min(w - 220, xAt(alphas[hover]) + 8)} y={pad.t + hover * rowH} width="210" height="88">
          <div className="chart-tip">
            <strong>
              {scored[hover].symbol} #{scored[hover].lot_id}
            </strong>
            <span className={toneOf(scored[hover].alpha)}>α {pct(scored[hover].alpha)}</span>
            <span className={toneOf(scored[hover].trade_return)}>Trade {pct(scored[hover].trade_return)}</span>
            <span className={toneOf(scored[hover].bench_return)}>Bench {pct(scored[hover].bench_return)}</span>
            <span>Cost {money(scored[hover].cost_usd)}</span>
          </div>
        </foreignObject>
      )}
    </svg>
  )
}
