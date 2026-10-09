import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export const RANGES = ['1d', '1w', '1m', '3m', '6m', 'ytd', '1y', 'all'] as const
export type RangeKey = (typeof RANGES)[number]

const BACK: Record<Exclude<RangeKey, 'all' | 'ytd'>, number> = {
  '1d': 1,
  '1w': 5,
  '1m': 21,
  '3m': 63,
  '6m': 126,
  '1y': 252,
}

export function rangeLabel(range: RangeKey): string {
  if (range === 'ytd') return 'YTD'
  return range.toUpperCase()
}

export function visibleBounds(dates: string[], range: RangeKey): [number, number] {
  const n = dates.length
  if (n === 0) return [0, 0]
  const last = n - 1
  if (range === 'all') return [0, last]
  if (range === 'ytd') {
    const year = dates[last].slice(0, 4)
    let i = last
    while (i > 0 && dates[i - 1].slice(0, 4) === year) i -= 1
    if (i === last && last > 0) i = last - 1
    return [i, last]
  }
  return [Math.max(0, last - BACK[range]), last]
}

type ChartApi = {
  range: RangeKey
  setRange: (range: RangeKey) => void
  hover: string | null
  setHover: (date: string | null) => void
  cemented: string | null
  setCemented: (date: string | null) => void
}

const Ctx = createContext<ChartApi | null>(null)

export function ChartProvider({ children }: { children: ReactNode }) {
  const [range, setRangeState] = useState<RangeKey>('all')
  const [hover, setHover] = useState<string | null>(null)
  const [cemented, setCemented] = useState<string | null>(null)
  const setRange = useCallback((next: RangeKey) => {
    setRangeState(next)
    setHover(null)
  }, [])
  const value = useMemo(
    () => ({ range, setRange, hover, setHover, cemented, setCemented }),
    [range, setRange, hover, cemented],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useChart(): ChartApi {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('chart state missing')
  return ctx
}
