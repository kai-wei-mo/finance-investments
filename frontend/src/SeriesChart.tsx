import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { money, pct, toneOf } from './api'
import { dateAxisTicks, formatAxisNumber, niceNumericTicks, tickAnchor } from './axisTicks'
import { RANGES, rangeLabel, useChart, visibleBounds } from './chartState'

export type LineSpec = {
  key: string
  label: string
  color: string
  dash?: boolean
  values: number[]
}

export type ProbeRow = { label: string; value: number; simple: number | null }

type ProbeStats = { date: string; total: number; simple: number | null; rows?: ProbeRow[] }

const W = 860
const H = 340
const PAD = { l: 64, r: 16, t: 16, b: 36 }

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

function lighten(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const mix = (c: number) => Math.round(c + (255 - c) * 0.62)
  return `rgb(${mix((n >> 16) & 255)} ${mix((n >> 8) & 255)} ${mix(n & 255)})`
}

function rebase(values: number[], i0: number, i1: number): number[] {
  let base = Number.NaN
  for (let i = Math.floor(i0); i <= Math.floor(i1); i++) {
    const v = values[i]
    if (Number.isFinite(v) && v > 0) {
      base = v
      break
    }
  }
  if (!Number.isFinite(base)) return values
  return values.map((v) => (Number.isFinite(v) ? (v / base) * 100 : v))
}

function projectLines(lines: LineSpec[], i0: number, i1: number): { lines: LineSpec[]; indexed: boolean } {
  const peaks: number[] = []
  const a = Math.floor(i0)
  const b = Math.floor(i1)
  for (const line of lines) {
    if (line.dash) continue
    let peak = 0
    for (let i = a; i <= b; i++) {
      const v = line.values[i]
      if (Number.isFinite(v) && v > peak) peak = v
    }
    if (peak > 0) peaks.push(peak)
  }
  const indexed = peaks.length >= 2 && Math.max(...peaks) / Math.min(...peaks) > 8
  if (!indexed) return { lines, indexed: false }
  return { indexed: true, lines: lines.map((line) => ({ ...line, values: rebase(line.values, i0, i1) })) }
}

function pathBetween(
  from: number,
  to: number,
  values: number[],
  xAt: (i: number) => number,
  yAt: (v: number) => number,
): { d: string; a: number; b: number } | null {
  const a = Math.ceil(from)
  const b = Math.floor(to)
  if (b < a) return null
  let d = ''
  for (let i = a; i <= b; i++) {
    const v = values[i]
    if (v === undefined || Number.isNaN(v)) continue
    d += `${d ? 'L' : 'M'}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`
  }
  if (!d) return null
  return { d, a, b }
}

function timeTicks(dates: string[], i0: number, i1: number, plotWidth: number) {
  const a = Math.floor(i0)
  const b = Math.floor(i1)
  const count = Math.min(6, Math.max(2, Math.floor(plotWidth / 92)), b - a + 1)
  const out: { index: number; label: string }[] = []
  const seen = new Set<number>()
  let prevDay = ''
  for (let k = 0; k < count; k++) {
    const index = Math.round(a + (k * (b - a)) / Math.max(count - 1, 1))
    if (seen.has(index)) continue
    seen.add(index)
    const raw = dates[index] ?? ''
    const day = raw.slice(0, 10)
    const clock = raw.includes('T') ? raw.slice(11, 16) : raw.slice(5)
    const label = raw.includes('T') ? (day === prevDay ? clock : `${raw.slice(5, 10)} ${clock}`) : clock
    prevDay = day
    out.push({ index, label })
  }
  return out
}

export function SeriesChart({
  dates,
  lines,
  fillZero,
  stats,
  totalLabel = 'Total value',
  side,
  ranged = true,
}: {
  dates: string[]
  lines: LineSpec[]
  fillZero?: boolean
  stats: (index: number) => ProbeStats
  totalLabel?: string
  side?: ReactNode
  ranged?: boolean
}) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [, setScrollTick] = useState(0)
  const { range, setRange, hover, setHover, cemented, setCemented } = useChart()
  const [i0, i1] = ranged ? visibleBounds(dates, range) : [0, Math.max(dates.length - 1, 0)]

  const probe = useMemo(() => {
    const day = cemented ?? hover
    if (!day) return null
    const a = Math.floor(i0)
    const b = Math.floor(i1)
    for (let i = a; i <= b; i++) {
      if (dates[i] === day) return i
    }
    return null
  }, [cemented, hover, dates, i0, i1])

  useEffect(() => {
    if (probe === null) return
    const onScroll = () => setScrollTick((n) => n + 1)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [probe])

  const drawn = useMemo(() => projectLines(lines, i0, i1), [lines, i0, i1])

  const yWindow = useMemo(() => {
    const ys: number[] = []
    const a = Math.floor(i0)
    const b = Math.floor(i1)
    for (const line of drawn.lines) {
      for (let i = a; i <= b; i++) {
        const v = line.values[i]
        if (v !== undefined && !Number.isNaN(v)) ys.push(v)
      }
    }
    if (fillZero) ys.push(0)
    if (!ys.length) return { y0: 0, y1: 1 }
    const lo = Math.min(...ys)
    const hi = Math.max(...ys)
    const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.04 || 1
    return { y0: lo - pad, y1: hi + pad }
  }, [drawn.lines, i0, i1, fillZero])

  if (dates.length < 2) return <p className="muted">No series data.</p>

  const innerW = W - PAD.l - PAD.r
  const innerH = H - PAD.t - PAD.b
  const ySpan = yWindow.y1 - yWindow.y0 || 1
  const xAt = (i: number) => PAD.l + ((i - i0) / (i1 - i0 || 1)) * innerW
  const yAt = (v: number) => PAD.t + (1 - (v - yWindow.y0) / ySpan) * innerH
  const intraday = dates.some((d) => d.includes('T'))
  const xTicks = intraday
    ? timeTicks(dates, i0, i1, innerW)
    : dateAxisTicks(dates, i0, i1, innerW)
  const yTicks = niceNumericTicks(yWindow.y0, yWindow.y1, innerH)
  const zeroY = fillZero ? yAt(0) : null
  const split = probe ?? Math.floor(i1)
  const faded = probe !== null

  const indexAt = (clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * W
    const y = ((clientY - rect.top) / rect.height) * H
    if (x < PAD.l || x > W - PAD.r || y < PAD.t || y > H - PAD.b) return null
    return clamp(Math.round(i0 + ((x - PAD.l) / innerW) * (i1 - i0 || 1)), Math.floor(i0), Math.floor(i1))
  }

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (cemented) return
    const i = indexAt(e.clientX, e.clientY)
    setHover(i === null ? null : dates[i])
  }

  const onClick = (e: MouseEvent<SVGSVGElement>) => {
    const i = indexAt(e.clientX, e.clientY)
    if (i === null) return
    if (cemented) {
      setCemented(null)
      setHover(dates[i])
      return
    }
    setCemented(dates[i])
    setHover(null)
  }

  const tip = probe !== null ? stats(probe) : null
  const frameRect = frameRef.current?.getBoundingClientRect()
  const tipShown =
    tip !== null &&
    frameRect !== undefined &&
    frameRect.bottom > 0 &&
    frameRect.top < window.innerHeight
  const tipX = frameRect && probe !== null ? frameRect.left + (xAt(probe) / W) * frameRect.width : 0
  const tipY = frameRect ? Math.max(frameRect.top, 0) + 12 : 12
  const tipFlip = probe !== null && xAt(probe) > W * 0.62

  return (
    <div className="graph-row">
      <div className="chart-wrap">
        <div className="legend chart-legend">
          {lines.map((line) => (
            <span key={line.key}>
              <span className="swatch" style={{ background: line.color }} />
              {line.label}
            </span>
          ))}
        </div>
        {drawn.indexed ? <p className="muted index-note">Each line starts at 100 because the dollar amounts differ.</p> : null}
        <div className="chart-frame" ref={frameRef}>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className={cemented ? 'chart interactive pinned' : 'chart interactive'}
            onPointerMove={onMove}
            onPointerLeave={() => {
              if (!cemented) setHover(null)
            }}
            onClick={onClick}
          >
            <rect x={0} y={0} width={W} height={H} fill="transparent" />
            {yTicks.values.map((t, i) => (
              <g key={`${t}-${i}`}>
                <line x1={PAD.l} x2={W - PAD.r} y1={yAt(t)} y2={yAt(t)} className="grid" />
                <text x={PAD.l - 8} y={yAt(t) + 4} className="tick" textAnchor="end">
                  {formatAxisNumber(t, yTicks.step)}
                </text>
              </g>
            ))}
            {zeroY !== null && <line x1={PAD.l} x2={W - PAD.r} y1={zeroY} y2={zeroY} className="zero" />}
            {drawn.lines.map((line) => {
              const left = pathBetween(i0, faded ? split : i1, line.values, xAt, yAt)
              const right = faded ? pathBetween(split, i1, line.values, xAt, yAt) : null
              const pale = lighten(line.color)
              const area = (piece: { d: string; a: number; b: number } | null, opacity: number, fill: string) => {
                if (!piece || zeroY === null) return null
                return (
                  <path
                    d={`${piece.d} L ${xAt(piece.b).toFixed(1)} ${zeroY.toFixed(1)} L ${xAt(piece.a).toFixed(1)} ${zeroY.toFixed(1)} Z`}
                    fill={fill}
                    fillOpacity={opacity}
                    stroke="none"
                  />
                )
              }
              return (
                <g key={line.key}>
                  {area(left, 0.16, line.color)}
                  {area(right, 0.08, pale)}
                  {left && (
                    <path
                      d={left.d}
                      fill="none"
                      stroke={line.color}
                      strokeWidth={2}
                      strokeDasharray={line.dash ? '6 4' : undefined}
                    />
                  )}
                  {right && (
                    <path
                      d={right.d}
                      fill="none"
                      stroke={pale}
                      strokeWidth={2}
                      strokeDasharray={line.dash ? '6 4' : undefined}
                    />
                  )}
                </g>
              )
            })}
            {probe !== null && (
              <line x1={xAt(probe)} x2={xAt(probe)} y1={PAD.t} y2={H - PAD.b} className="crosshair" />
            )}
            {xTicks.map((t) => {
              const x = xAt(t.index)
              return (
                <g key={`${t.index}-${t.label}`}>
                  <line x1={x} x2={x} y1={PAD.t} y2={H - PAD.b} className="grid" />
                  <text x={x} y={H - 10} className="tick" textAnchor={tickAnchor(x, PAD.l, W - PAD.r)}>
                    {t.label}
                  </text>
                </g>
              )
            })}
          </svg>
          {tipShown && tip && (
            <div
              className="chart-tip floating"
              style={{
                top: tipY,
                left: tipX,
                transform: tipFlip ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
              }}
            >
              <strong>{tip.date}</strong>
              {tip.rows && tip.rows.length > 0 ? (
                tip.rows.map((row) => (
                  <span key={row.label}>
                    {row.label} {money(row.value)}{' '}
                    <span className={toneOf(row.simple)}>{pct(row.simple)}</span>
                  </span>
                ))
              ) : (
                <>
                  <span>
                    {totalLabel} {money(tip.total)}
                  </span>
                  <span className={toneOf(tip.simple)}>Simple return {pct(tip.simple)}</span>
                </>
              )}
            </div>
          )}
        </div>
        <div className="range-bar" role="tablist" aria-label="Range">
          {RANGES.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={range === item}
              className={range === item ? 'active' : ''}
              onClick={() => setRange(item)}
            >
              {rangeLabel(item)}
            </button>
          ))}
          {cemented ? <span className="pinned">Pinned {cemented}</span> : null}
        </div>
      </div>
      {side}
    </div>
  )
}
