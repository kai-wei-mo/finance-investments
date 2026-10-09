export type StrategyId = 'me' | 'spy' | 'qqq' | 'vfv'

export type Strategy = {
  id: StrategyId
  name: string
  color: string
  mark: string
  portfolioId?: string
  bench?: string
  description: string
}

function shadowText(name: string): string {
  return `A buy with new money buys that many dollars of ${name}. A sell does not sell ${name}. The proceeds stay in your wealth, earning nothing, until a later buy spends them. That buy replaces the cash, so the money is not counted twice. Only the amount beyond those proceeds is a new ${name} purchase.`
}

export const STRATEGIES: Strategy[] = [
  {
    id: 'me',
    name: 'Me',
    color: '#1d6a9a',
    mark: 'Me',
    portfolioId: '_me',
    description:
      'Your account. Wealth is the market value of the positions you still hold, plus sale proceeds that have not been spent on a later buy.',
  },
  {
    id: 'spy',
    name: 'SPY',
    color: '#d08a2c',
    mark: 'S',
    bench: 'SPY',
    description: shadowText('SPY'),
  },
  {
    id: 'qqq',
    name: 'QQQ',
    color: '#6d597a',
    mark: 'Q',
    bench: 'QQQ',
    description: shadowText('QQQ'),
  },
  {
    id: 'vfv',
    name: 'VFV',
    color: '#1f8a4c',
    mark: 'V',
    bench: 'VFV.TO',
    description: shadowText('VFV'),
  },
]

export const DEFAULT_ON: StrategyId[] = ['me', 'spy']

export function alignSeries(dates: string[], points: { date: string; value: number | null }[]): number[] {
  const ordered = [...points].sort((a, b) => a.date.localeCompare(b.date))
  const out = new Array<number>(dates.length).fill(Number.NaN)
  let j = 0
  let last = Number.NaN
  let started = false
  for (let i = 0; i < dates.length; i++) {
    while (j < ordered.length && ordered[j].date <= dates[i]) {
      const value = ordered[j].value
      if (value !== null && Number.isFinite(value)) {
        last = value
        started = true
      }
      j += 1
    }
    if (started) out[i] = last
  }
  return out
}
