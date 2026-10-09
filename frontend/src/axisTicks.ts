export type NumericTicks = { values: number[]; step: number }

export type DateTick = { index: number; label: string }

type YMD = { y: number; m: number; d: number }

type DateStep = { unit: 'day' | 'week' | 'month' | 'year'; step: number }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const DATE_STEPS: DateStep[] = [
  { unit: 'day', step: 1 },
  { unit: 'day', step: 2 },
  { unit: 'day', step: 5 },
  { unit: 'week', step: 1 },
  { unit: 'week', step: 2 },
  { unit: 'month', step: 1 },
  { unit: 'month', step: 2 },
  { unit: 'month', step: 3 },
  { unit: 'month', step: 6 },
  { unit: 'year', step: 1 },
  { unit: 'year', step: 2 },
  { unit: 'year', step: 5 },
]

function decimalsFor(step: number): number {
  if (!(step > 0)) return 0
  if (Math.abs(step - Math.round(step)) <= step * 1e-6) return 0
  for (let d = 1; d <= 4; d++) {
    const f = 10 ** d
    if (Math.abs(step * f - Math.round(step * f)) <= 1e-4) return d
  }
  return 2
}

function withSuffix(value: number, step: number, unit: number, suffix: string): string {
  const decimals = decimalsFor(Math.abs(step) / unit)
  const rounded = Number((value / unit).toFixed(decimals))
  if (rounded === 0) return '0'
  const text = rounded.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  return `${text}${suffix}`
}

export function formatAxisNumber(value: number, step: number): string {
  if (!Number.isFinite(value)) return ''
  const absStep = Math.abs(step) || 1
  if (absStep >= 1_000_000) return withSuffix(value, step, 1_000_000, 'M')
  if (absStep >= 1_000) return withSuffix(value, step, 1_000, 'k')
  if (absStep >= 1) {
    const rounded = Math.round(value)
    return Object.is(rounded, -0) ? '0' : rounded.toLocaleString('en-US')
  }
  const decimals = decimalsFor(absStep)
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

function niceStep(rough: number): number {
  if (!(rough > 0) || !Number.isFinite(rough)) return 1
  const exp = Math.floor(Math.log10(rough))
  const mag = 10 ** exp
  const residual = rough / mag
  const nice = residual < 2.5 ? 1 : residual < 4 ? 2 : residual < 7.5 ? 5 : 10
  return nice * mag
}

function bumpStep(step: number): number {
  const exp = Math.floor(Math.log10(step) + 1e-12)
  const mag = 10 ** exp
  const residual = step / mag
  if (residual < 1.5) return 2 * mag
  if (residual < 3.5) return 5 * mag
  if (residual < 7.5) return 10 * mag
  return 20 * mag
}

function shrinkStep(step: number): number {
  const exp = Math.floor(Math.log10(step) + 1e-12)
  const mag = 10 ** exp
  const residual = step / mag
  if (residual > 7.5) return 5 * mag
  if (residual > 3.5) return 2 * mag
  if (residual > 1.5) return mag
  return mag / 2
}

function valuesFor(min: number, max: number, step: number): number[] {
  if (!(step > 0) || !Number.isFinite(step)) return []
  const decimals = Math.max(decimalsFor(step), 0)
  const factor = 10 ** decimals
  const snap = (v: number) => Math.round(v * factor) / factor
  const first = Math.ceil(min / step - 1e-8)
  const last = Math.floor(max / step + 1e-8)
  const values: number[] = []
  for (let i = first; i <= last && values.length < 40; i++) {
    const v = snap(i * step)
    if (v >= min - step * 1e-6 && v <= max + step * 1e-6) values.push(Object.is(v, -0) ? 0 : v)
  }
  return values
}

export function niceNumericTicks(min: number, max: number, plotSize: number): NumericTicks {
  const span = max - min
  if (!(span > 0) || !Number.isFinite(span)) return { values: [min], step: 1 }
  const maxTicks = Math.max(3, Math.min(12, Math.floor(Math.max(plotSize, 1) / 28)))
  let step = niceStep(span / 5)
  let values = valuesFor(min, max, step)
  for (let guard = 0; values.length > maxTicks && guard < 8; guard++) {
    const next = bumpStep(step)
    if (!(next > step)) break
    step = next
    values = valuesFor(min, max, step)
  }
  for (let guard = 0; values.length < 3 && guard < 6; guard++) {
    const next = shrinkStep(step)
    if (!(next > 0) || next >= step) break
    const tighter = valuesFor(min, max, next)
    if (tighter.length > maxTicks) break
    step = next
    values = tighter
  }
  if (values.length >= 2) return { values, step }
  return { values: [min, max], step: span }
}

function parseYMD(s: string): YMD {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  return { y: y || 1970, m: m || 1, d: d || 1 }
}

function iso(p: YMD): string {
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
}

function toEpoch(p: YMD): number {
  return Math.floor(Date.UTC(p.y, p.m - 1, p.d) / 86_400_000)
}

function fromEpoch(n: number): YMD {
  const dt = new Date(n * 86_400_000)
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }
}

function addDays(p: YMD, days: number): YMD {
  return fromEpoch(toEpoch(p) + days)
}

function addMonths(p: YMD, months: number): YMD {
  const dt = new Date(Date.UTC(p.y, p.m - 1 + months, 1))
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: 1 }
}

function spanDays(start: YMD, end: YMD): number {
  return Math.max(1, toEpoch(end) - toEpoch(start))
}

function firstTick(start: YMD, spec: DateStep): YMD {
  if (spec.unit === 'day') {
    const e = toEpoch(start)
    return fromEpoch(Math.ceil(e / spec.step) * spec.step)
  }
  if (spec.unit === 'week') {
    const e = toEpoch(start)
    const mondayOffset = 4
    let mod = (e - mondayOffset) % 7
    if (mod < 0) mod += 7
    const firstMonday = mod === 0 ? e : e + (7 - mod)
    const weekIndex = Math.floor((firstMonday - mondayOffset) / 7)
    const snapped = Math.ceil(weekIndex / spec.step) * spec.step
    return fromEpoch(mondayOffset + snapped * 7)
  }
  if (spec.unit === 'month') {
    let idx = start.m - 1
    const rem = idx % spec.step
    if (rem !== 0 || start.d > 1) idx += rem === 0 ? spec.step : spec.step - rem
    const y = start.y + Math.floor(idx / 12)
    return { y, m: (idx % 12) + 1, d: 1 }
  }
  let y = start.y
  const rem = y % spec.step
  if (rem !== 0 || start.m > 1 || start.d > 1) y += rem === 0 ? spec.step : spec.step - rem
  return { y, m: 1, d: 1 }
}

function nextTick(cur: YMD, spec: DateStep): YMD {
  if (spec.unit === 'day') return addDays(cur, spec.step)
  if (spec.unit === 'week') return addDays(cur, 7 * spec.step)
  if (spec.unit === 'month') return addMonths(cur, spec.step)
  return { y: cur.y + spec.step, m: 1, d: 1 }
}

function formatTick(p: YMD, spec: DateStep, start: YMD, end: YMD): string {
  if (spec.unit === 'year') return String(p.y)
  const mon = MONTHS[p.m - 1] ?? ''
  const multiYear = start.y !== end.y
  if (spec.unit === 'month') {
    return multiYear ? `${mon} '${String(p.y).slice(2)}` : mon
  }
  if (multiYear) return `${mon} ${p.d} '${String(p.y).slice(2)}`
  return `${mon} ${p.d}`
}

function indexAtOrAfter(dates: string[], key: string, lo: number, hi: number): number {
  let a = lo
  let b = hi
  while (a < b) {
    const mid = (a + b) >> 1
    if (dates[mid] < key) a = mid + 1
    else b = mid
  }
  return a
}

function placedTicks(
  dates: string[],
  marks: { ymd: YMD; label: string }[],
  lo: number,
  hi: number,
  i0: number,
  i1: number,
  plotWidth: number,
  minGap: number,
): DateTick[] {
  const span = i1 - i0 || 1
  const kept: (DateTick & { x: number })[] = []
  let lastIndex = -1
  for (const mark of marks) {
    const key = iso(mark.ymd)
    const index = indexAtOrAfter(dates, key, lo, hi)
    if (index > hi || index === lastIndex) continue
    if (dates[index] < key) continue
    const x = ((index - i0) / span) * plotWidth
    if (x < -2 || x > plotWidth + 2) continue
    if (kept.length && x - kept[kept.length - 1].x < minGap) continue
    kept.push({ index, label: mark.label, x })
    lastIndex = index
  }
  return kept.map(({ index, label }) => ({ index, label }))
}

function alignedTicks(
  dates: string[],
  start: YMD,
  end: YMD,
  spec: DateStep,
  lo: number,
  hi: number,
  i0: number,
  i1: number,
  plotWidth: number,
): DateTick[] {
  const marks: { ymd: YMD; label: string }[] = []
  let cur = firstTick(start, spec)
  const endIso = iso(end)
  for (let n = 0; n < 500 && iso(cur) <= endIso; n++) {
    if (iso(cur) >= iso(start)) marks.push({ ymd: cur, label: formatTick(cur, spec, start, end) })
    const nxt = nextTick(cur, spec)
    if (iso(nxt) <= iso(cur)) break
    cur = nxt
  }
  return placedTicks(dates, marks, lo, hi, i0, i1, plotWidth, 68)
}

function evenTicks(
  dates: string[],
  lo: number,
  hi: number,
  i0: number,
  i1: number,
  plotWidth: number,
  start: YMD,
  end: YMD,
): DateTick[] {
  const count = Math.min(6, Math.max(2, hi - lo + 1), Math.max(2, Math.floor(plotWidth / 80)))
  const spec: DateStep = spanDays(start, end) > 120 ? { unit: 'month', step: 1 } : { unit: 'day', step: 1 }
  const marks: { ymd: YMD; label: string }[] = []
  const seen = new Set<number>()
  for (let k = 0; k < count; k++) {
    const index = Math.round(lo + (k * (hi - lo)) / Math.max(count - 1, 1))
    if (seen.has(index)) continue
    seen.add(index)
    const ymd = parseYMD(dates[index])
    marks.push({ ymd, label: formatTick(ymd, spec, start, end) })
  }
  return placedTicks(dates, marks, lo, hi, i0, i1, plotWidth, 68)
}

export function dateAxisTicks(dates: string[], i0: number, i1: number, plotWidth: number): DateTick[] {
  if (dates.length < 2 || !(plotWidth > 0)) return []
  const lo = Math.max(0, Math.min(dates.length - 1, Math.floor(i0)))
  const hi = Math.max(lo, Math.min(dates.length - 1, Math.floor(i1)))
  const start = parseYMD(dates[lo])
  const end = parseYMD(dates[hi])
  const maxLabels = Math.max(3, Math.floor(plotWidth / 72))
  const target = Math.min(maxLabels, Math.max(5, Math.round(plotWidth / 120)))
  let best: DateTick[] | null = null
  let bestScore = Infinity
  for (const spec of DATE_STEPS) {
    const ticks = alignedTicks(dates, start, end, spec, lo, hi, i0, i1, plotWidth)
    if (ticks.length < 3 || ticks.length > maxLabels) continue
    const score = Math.abs(ticks.length - target)
    if (!best || score < bestScore || (score === bestScore && ticks.length > best.length)) {
      best = ticks
      bestScore = score
    }
  }
  if (best && best.length >= 3) return best
  return evenTicks(dates, lo, hi, i0, i1, plotWidth, start, end)
}

export function tickAnchor(x: number, plotLeft: number, plotRight: number): 'start' | 'middle' | 'end' {
  if (x < plotLeft + 36) return 'start'
  if (x > plotRight - 36) return 'end'
  return 'middle'
}
