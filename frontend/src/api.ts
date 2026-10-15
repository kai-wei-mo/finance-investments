export interface PortfolioInfo {
  id: string
  name: string
  icon: string | null
  ready: boolean
}

export interface LotHighlight {
  lot_id: number
  symbol: string
  status: string
  entry_date: string
  exit_date: string | null
  cost_usd: number
  trade_return: number
  bench_return: number
  alpha: number
  post_sale_alpha: number | null
  holding_days: number | null
}

export interface Summary {
  asof?: string
  last_trade?: string
  benchmark?: string
  note?: string
  yahoo_tickers?: Record<string, string>
  portfolio?: {
    equity_mv: number
    cash_from_sells: number
    wealth: number
    contributions_cum: number
    max_drawdown_wealth: number
    xirr: number
  }
  shadow?: {
    equity_mv: number
    cash: number
    wealth: number
    max_drawdown_wealth: number
    xirr: number
  }
  relative?: {
    wealth_minus_shadow: number
    xirr_spread: number
    ann_excess_return: number
    tracking_error: number
    information_ratio: number
    beta?: number | null
    jensen_alpha?: number | null
  }
  lots?: {
    n_closed: number
    n_open: number
    hit_rate_closed_alpha: number
    cost_weighted_alpha_all: number
    cost_weighted_alpha_closed?: number | null
    cost_weighted_alpha_open?: number | null
    dollar_weighted_post_sale_alpha?: number | null
    best_alpha?: LotHighlight[]
    worst_alpha?: LotHighlight[]
    highest_exit_regret?: LotHighlight[]
  }
  by_symbol?: {
    symbol: string
    closed_lots: number
    open_lots: number
    cost_usd: number
    cost_weighted_alpha: number | null
  }[]
  benchmarks_compared?: {
    benchmark: string
    your_wealth: number
    shadow_wealth: number
    diff: number
    your_xirr: number
    shadow_xirr: number
    xirr_spread: number
  }[]
}

export interface Holding {
  symbol: string
  shares: number
  value: number
}

export interface PositionDay {
  date: string
  holdings: Holding[]
}

export interface ChartPoint {
  t: string
  close: number
}

export interface SeriesRow {
  date: string
  equity_mv: number
  cash: number
  wealth: number
  shadow_mv: number
  shadow_cash: number
  shadow_wealth: number
  contributions_cum: number
  wealth_minus_shadow: number
}

export interface LotRow {
  lot_id: number
  symbol: string
  status: string
  quantity: number
  entry_date: string
  entry_price: number
  exit_date: string | null
  exit_price: number | null
  holding_days: number | null
  cost_usd: number
  proceeds_usd: number | null
  trade_return: number | null
  bench_return: number | null
  alpha: number | null
  post_sale_return: number | null
  post_sale_bench_return: number | null
  post_sale_alpha: number | null
  post_sale_30d_alpha: number | null
  post_sale_90d_alpha: number | null
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`)
  return res.json() as Promise<T>
}

export function toneOf(n: number | undefined | null): 'up' | 'down' | '' {
  if (n === null || n === undefined || Number.isNaN(n) || n === 0) return ''
  return n > 0 ? 'up' : 'down'
}

export function signedMoney(n: number | undefined | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  const text = money(n)
  return n > 0 ? `+${text}` : text
}

export function openSymbol(symbol: string) {
  const url = new URL(window.location.href)
  url.search = ''
  url.hash = ''
  url.searchParams.set('symbol', symbol.trim().toUpperCase())
  window.open(url.toString(), '_blank', 'noopener,noreferrer')
}

export function money(n: number | undefined | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
}

export function pct(n: number | undefined | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  const sign = n > 0 ? '+' : ''
  return `${sign}${(100 * n).toFixed(2)}%`
}

export function betaFmt(n: number | undefined | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return n.toFixed(2)
}

function strippedReturns(values: number[], contrib: number[]): number[] {
  const out: number[] = []
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1]
    if (prev <= 1e-9) continue
    const c = Math.max(0, contrib[i] - contrib[i - 1])
    out.push((values[i] - c) / prev - 1)
  }
  return out
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

export function betaFromSeries(rows: SeriesRow[]): number | null {
  if (rows.length < 4) return null
  const w = rows.map((r) => Number(r.wealth))
  const s = rows.map((r) => Number(r.shadow_wealth))
  const c = rows.map((r) => Number(r.contributions_cum))
  const rp = strippedReturns(w, c)
  const rb = strippedReturns(s, c)
  const n = Math.min(rp.length, rb.length)
  if (n < 3) return null
  const p = rp.slice(0, n)
  const b = rb.slice(0, n)
  const mb = mean(b)
  const mp = mean(p)
  let cov = 0
  let varB = 0
  for (let i = 0; i < n; i++) {
    cov += (p[i] - mp) * (b[i] - mb)
    varB += (b[i] - mb) * (b[i] - mb)
  }
  if (varB < 1e-18) return null
  return cov / varB
}

export function jensenFromSeries(rows: SeriesRow[], beta: number | null): number | null {
  if (beta === null || rows.length < 4) return null
  const w = rows.map((r) => Number(r.wealth))
  const s = rows.map((r) => Number(r.shadow_wealth))
  const c = rows.map((r) => Number(r.contributions_cum))
  const rp = strippedReturns(w, c)
  const rb = strippedReturns(s, c)
  const n = Math.min(rp.length, rb.length)
  if (n < 3) return null
  let acc = 0
  for (let i = 0; i < n; i++) acc += rp[i] - beta * rb[i]
  return (acc / n) * 252
}
