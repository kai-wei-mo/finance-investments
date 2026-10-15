import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlphaBars } from './AlphaBars'
import {
  betaFmt,
  betaFromSeries,
  getJson,
  jensenFromSeries,
  money,
  openSymbol,
  pct,
  signedMoney,
  toneOf,
  type LotHighlight,
  type LotRow,
  type PortfolioInfo,
  type PositionDay,
  type SeriesRow,
  type Summary,
} from './api'
import { ChartProvider, useChart, visibleBounds } from './chartState'
import { type Column, DataTable } from './DataTable'
import { HoldingsPanel, Ticker } from './HoldingsPanel'
import { type LineSpec, SeriesChart } from './SeriesChart'
import StockPage from './StockPage'
import { alignSeries, DEFAULT_ON, STRATEGIES, type StrategyId } from './strategies'

type Tab = 'overview' | 'series' | 'lots' | 'symbols' | 'alpha'

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'series', label: 'Daily series' },
  { id: 'lots', label: 'Lots' },
  { id: 'symbols', label: 'Symbols' },
  { id: 'alpha', label: 'α / β' },
]

function num(n: number | string | null | undefined): number {
  const v = Number(n)
  return Number.isFinite(v) ? v : 0
}

function signedPct(n: number | null | undefined): ReactNode {
  return <span className={toneOf(n)}>{pct(n)}</span>
}

function signedUsd(n: number | null | undefined): ReactNode {
  return <span className={toneOf(n)}>{signedMoney(n)}</span>
}

const SERIES_COLS: Column<SeriesRow>[] = [
  { key: 'date', label: 'Date', value: (r) => String(r.date) },
  { key: 'wealth', label: 'Wealth', value: (r) => num(r.wealth), format: (r) => money(r.wealth) },
  { key: 'shadow_wealth', label: 'Shadow', value: (r) => num(r.shadow_wealth), format: (r) => money(r.shadow_wealth) },
  {
    key: 'contributions_cum',
    label: 'Contrib',
    value: (r) => num(r.contributions_cum),
    format: (r) => money(r.contributions_cum),
  },
  {
    key: 'wealth_minus_shadow',
    label: 'Diff',
    value: (r) => num(r.wealth_minus_shadow),
    format: (r) => signedUsd(num(r.wealth_minus_shadow)),
  },
]

const LOT_COLS: Column<LotRow>[] = [
  { key: 'lot_id', label: 'Id', value: (l) => l.lot_id },
  { key: 'symbol', label: 'Symbol', value: (l) => l.symbol, filter: 'select', format: (l) => <Ticker symbol={l.symbol} /> },
  { key: 'status', label: 'Status', value: (l) => l.status, filter: 'select' },
  { key: 'quantity', label: 'Qty', value: (l) => num(l.quantity) },
  { key: 'entry_date', label: 'Entry', value: (l) => l.entry_date },
  { key: 'exit_date', label: 'Exit', value: (l) => l.exit_date || '', format: (l) => l.exit_date || '—' },
  { key: 'holding_days', label: 'Days', value: (l) => l.holding_days },
  { key: 'cost_usd', label: 'Cost', value: (l) => num(l.cost_usd), format: (l) => money(l.cost_usd) },
  { key: 'proceeds_usd', label: 'Proceeds', value: (l) => num(l.proceeds_usd), format: (l) => money(l.proceeds_usd) },
  { key: 'trade_return', label: 'Trade', value: (l) => l.trade_return, format: (l) => signedPct(l.trade_return) },
  { key: 'bench_return', label: 'Bench', value: (l) => l.bench_return, format: (l) => signedPct(l.bench_return) },
  { key: 'alpha', label: 'α', value: (l) => l.alpha, format: (l) => signedPct(l.alpha) },
  { key: 'post_sale_alpha', label: 'Post-sale α', value: (l) => l.post_sale_alpha, format: (l) => signedPct(l.post_sale_alpha) },
  { key: 'post_sale_30d_alpha', label: '+30d α', value: (l) => l.post_sale_30d_alpha, format: (l) => signedPct(l.post_sale_30d_alpha) },
  { key: 'post_sale_90d_alpha', label: '+90d α', value: (l) => l.post_sale_90d_alpha, format: (l) => signedPct(l.post_sale_90d_alpha) },
]

type SymbolRow = {
  symbol: string
  yahoo: string
  open_lots: number
  closed_lots: number
  cost_usd: number
  cost_weighted_alpha: number | null
}

type BenchRow = {
  benchmark: string
  your_wealth: number
  shadow_wealth: number
  diff: number
  your_xirr: number
  shadow_xirr: number
  xirr_spread: number
}

type Point = { date: string; value: number | null }

function Avatar({ portfolio }: { portfolio: PortfolioInfo }) {
  const [broken, setBroken] = useState(false)
  const initials = portfolio.name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
  if (!portfolio.icon || broken) {
    return <span className="avatar fallback">{initials}</span>
  }
  return <img className="avatar" src={portfolio.icon} alt="" onError={() => setBroken(true)} />
}

function atOrBefore<T extends { date: string }>(rows: T[], date: string | null): T | null {
  if (!date || rows.length === 0) return null
  let lo = 0
  let hi = rows.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].date <= date) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans < 0 ? null : rows[ans]
}

function SymbolSearch() {
  const [q, setQ] = useState('')
  return (
    <form
      className="symbol-search"
      onSubmit={(e) => {
        e.preventDefault()
        const symbol = q.trim().toUpperCase()
        if (symbol) openSymbol(symbol)
      }}
    >
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Symbol"
        aria-label="Look up a symbol"
        spellCheck={false}
      />
      <button type="submit">Chart</button>
    </form>
  )
}

function PortfolioApp() {
  const [portfolios, setPortfolios] = useState<PortfolioInfo[]>([])
  const [portfolioId, setPortfolioId] = useState<string | null>(null)
  const [booting, setBooting] = useState(true)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [series, setSeries] = useState<SeriesRow[]>([])
  const [lots, setLots] = useState<LotRow[]>([])
  const [positions, setPositions] = useState<PositionDay[]>([])
  const [shadows, setShadows] = useState<Record<string, Point[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState<Tab>('overview')
  const [on, setOn] = useState<Set<StrategyId>>(() => new Set(DEFAULT_ON))
  const [openInfo, setOpenInfo] = useState<Set<StrategyId>>(() => new Set())
  const { range, hover, cemented } = useChart()

  useEffect(() => {
    document.title = 'Investments'
    getJson<{ portfolios: PortfolioInfo[] }>('/api/portfolios')
      .then((body) => {
        const list = body.portfolios ?? []
        setPortfolios(list)
        setPortfolioId(list.find((item) => item.id === '_me')?.id ?? list[0]?.id ?? null)
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBooting(false))
  }, [])

  useEffect(() => {
    if (!portfolioId) return
    const selected = portfolios.find((item) => item.id === portfolioId)
    if (!selected?.ready) {
      setSummary(null)
      setSeries([])
      setLots([])
      setPositions([])
      setLoading(false)
      return
    }
    let cancel = false
    setLoading(true)
    setSummary(null)
    setSeries([])
      setLots([])
      setPositions([])
      setShadows({})
    const q = `portfolio=${encodeURIComponent(portfolioId)}`
    Promise.all([
      getJson<Summary>(`/api/summary?${q}`),
      getJson<{ rows: SeriesRow[] }>(`/api/series?${q}`),
      getJson<{ rows: LotRow[] }>(`/api/lots?${q}`),
      getJson<{ days: PositionDay[] }>(`/api/positions?${q}`),
      getJson<{ benchmarks: Record<string, Point[]> }>(`/api/shadows?${q}`),
    ])
      .then((result) => {
        if (cancel) return
        const [s, ser, lot, pos, shadowBody] = result
        setError(null)
        setSummary(s)
        setSeries(ser.rows ?? [])
        setLots(lot.rows ?? [])
        setPositions(pos.days ?? [])
        setShadows(shadowBody.benchmarks ?? {})
      })
      .catch((e) => {
        if (!cancel) setError(String(e))
      })
      .finally(() => {
        if (!cancel) setLoading(false)
      })
    return () => {
      cancel = true
    }
  }, [portfolioId, portfolios])

  function toggleStrategy(id: StrategyId) {
    setOn((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleInfo(id: StrategyId) {
    setOpenInfo((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function describeSelected() {
    const selectedIds = STRATEGIES.filter((item) => on.has(item.id)).map((item) => item.id)
    const allOpen = selectedIds.length > 0 && selectedIds.every((id) => openInfo.has(id))
    setOpenInfo(allOpen ? new Set() : new Set(selectedIds))
  }

  const dates = useMemo(() => series.map((r) => String(r.date)), [series])
  const [, win1] = visibleBounds(dates, range)
  const activeDate = cemented ?? hover ?? (dates.length ? dates[win1] : null)
  const activeRow = atOrBefore(series.map((row) => ({ ...row, date: String(row.date) })), activeDate)
  const activeHoldings = atOrBefore(positions, activeDate)?.holdings ?? []
  const activeTotal = activeRow ? num(activeRow.wealth) : null
  const activeContrib = activeRow ? num(activeRow.contributions_cum) : 0
  const activeSimple = activeTotal !== null && activeContrib > 1e-6 ? (activeTotal - activeContrib) / activeContrib : null

  const tracks = useMemo(() => {
    const wealth = series.map((row) => num(row.wealth))
    const contrib = series.map((row) => num(row.contributions_cum))
    const rows: { id: StrategyId; label: string; color: string; values: number[]; simple: (number | null)[] }[] = []
    for (const item of STRATEGIES) {
      if (!on.has(item.id)) continue
      if (item.id === 'me') {
        rows.push({
          id: item.id,
          label: item.name,
          color: item.color,
          values: wealth,
          simple: wealth.map((value, i) => (contrib[i] > 1e-6 ? (value - contrib[i]) / contrib[i] : null)),
        })
        continue
      }
      if (item.bench) {
        const points = shadows[item.bench] ?? []
        const values =
          points.length > 0
            ? alignSeries(dates, points)
            : item.bench === 'SPY'
              ? series.map((row) => num(row.shadow_wealth))
              : dates.map(() => Number.NaN)
        rows.push({
          id: item.id,
          label: item.name,
          color: item.color,
          values,
          simple: values.map((value, i) =>
            contrib[i] > 1e-6 && Number.isFinite(value) ? (value - contrib[i]) / contrib[i] : null,
          ),
        })
        continue
      }
    }
    return { wealth, contrib, rows }
  }, [series, dates, on, shadows])

  const chartLines: LineSpec[] = [
    ...tracks.rows.map((row) => ({ key: row.id, label: row.label, color: row.color, values: row.values })),
    ...(on.has('me')
      ? [{ key: 'contrib', label: 'Contributions', color: '#8b95a1', dash: true, values: tracks.contrib } satisfies LineSpec]
      : []),
  ]

  const excessLines: LineSpec[] = tracks.rows
    .filter((row) => row.id === 'spy' || row.id === 'qqq' || row.id === 'vfv')
    .map((row) => ({
      key: row.id,
      label: `Me − ${row.label}`,
      color: row.color,
      values: row.values.map((value, i) => (Number.isFinite(value) ? tracks.wealth[i] - value : Number.NaN)),
    }))

  const statsAt = (index: number) => ({
    date: dates[index] ?? '',
    total: tracks.wealth[index] ?? 0,
    simple: tracks.contrib[index] > 1e-6 ? (tracks.wealth[index] - tracks.contrib[index]) / tracks.contrib[index] : null,
    rows: tracks.rows
      .filter((row) => Number.isFinite(row.values[index]))
      .map((row) => ({ label: row.label, value: row.values[index], simple: row.simple[index] })),
  })

  const liveBeta = useMemo(() => {
    const fromSummary = summary?.relative?.beta
    if (fromSummary !== undefined && fromSummary !== null) return fromSummary
    return betaFromSeries(series)
  }, [summary, series])

  const liveJensen = useMemo(() => {
    const fromSummary = summary?.relative?.jensen_alpha
    if (fromSummary !== undefined && fromSummary !== null) return fromSummary
    return jensenFromSeries(series, liveBeta)
  }, [summary, series, liveBeta])

  const symbolRows: SymbolRow[] = useMemo(
    () =>
      (summary?.by_symbol ?? []).map((s) => ({
        symbol: s.symbol,
        yahoo: summary?.yahoo_tickers?.[s.symbol] ?? '—',
        open_lots: s.open_lots,
        closed_lots: s.closed_lots,
        cost_usd: s.cost_usd,
        cost_weighted_alpha: s.cost_weighted_alpha,
      })),
    [summary],
  )

  if (error && portfolios.length === 0) {
    return (
      <div className="boot-error">
        <h1>Investments</h1>
        <p>Could not reach the API. Start the backend first.</p>
        <p>{error}</p>
      </div>
    )
  }

  if (booting) {
    return <div className="boot-error">Loading…</div>
  }

  const selected = portfolios.find((item) => item.id === portfolioId) ?? null
  const p = summary?.portfolio
  const rel = summary?.relative
  const L = summary?.lots

  return (
    <div className="layout">
      <VersionMark lastTrade={summary?.last_trade} />
      <aside className="sidebar">
        <h2>Investments</h2>
        <div className="strategy-list">
          {STRATEGIES.map((item) => {
            const selectedLine = on.has(item.id)
            const info = item.portfolioId ? portfolios.find((portfolio) => portfolio.id === item.portfolioId) : undefined
            return (
              <div key={item.id} className={selectedLine ? 'strategy on' : 'strategy'}>
                <button
                  type="button"
                  className="strategy-main"
                  aria-pressed={selectedLine}
                  onClick={() => toggleStrategy(item.id)}
                >
                  {info ? (
                    <Avatar portfolio={info} />
                  ) : (
                    <span className="avatar fallback" style={{ background: item.color }}>
                      {item.mark}
                    </span>
                  )}
                  <span className="strategy-name">{item.name}</span>
                  <span className="strategy-mark" style={{ background: selectedLine ? item.color : 'transparent' }} />
                </button>
                <button
                  type="button"
                  className={openInfo.has(item.id) ? 'strategy-info on' : 'strategy-info'}
                  aria-label={`About ${item.name}`}
                  aria-expanded={openInfo.has(item.id)}
                  onClick={() => toggleInfo(item.id)}
                >
                  i
                </button>
                {openInfo.has(item.id) ? <p className="strategy-blurb">{item.description}</p> : null}
              </div>
            )
          })}
        </div>
        <button type="button" className="describe" onClick={describeSelected}>
          Describe selected
        </button>
      </aside>
      <main className="main">
        <header className="top">
          <div>
            <h1>Portfolio</h1>
            {selected && !selected.ready ? (
              <p className="muted">No statement CSVs in this portfolio yet.</p>
            ) : loading || !summary ? (
              <p className="muted">Loading…</p>
            ) : null}
          </div>
          <SymbolSearch />
        </header>
        {selected && !selected.ready ? (
          <section className="card">
            <h3>Nothing to chart yet</h3>
            <p className="muted">
              Drop broker exports in <code>statements/{selected.id}</code> and run <code>make pipeline</code>.
            </p>
          </section>
        ) : null}
        {error && portfolios.length > 0 ? <p className="muted">{error}</p> : null}
        {selected?.ready && (loading || !summary) ? <p className="muted">Loading portfolio…</p> : null}
        {selected?.ready && summary ? (
          <>
            <div className="metrics">
              <div className="metric">
                <span>Wealth</span>
                <strong>{money(p?.wealth)}</strong>
              </div>
              <div className="metric">
                <span>Vs SPY</span>
                <strong className={toneOf(rel?.wealth_minus_shadow)}>{signedMoney(rel?.wealth_minus_shadow)}</strong>
              </div>
              <div className="metric">
                <span>XIRR spread</span>
                <strong className={toneOf(rel?.xirr_spread)}>{pct(rel?.xirr_spread)}</strong>
              </div>
              <div className="metric">
                <span>Cost-wtd α</span>
                <strong className={toneOf(L?.cost_weighted_alpha_all)}>{pct(L?.cost_weighted_alpha_all)}</strong>
              </div>
              <div className="metric">
                <span>β vs shadow</span>
                <strong>{betaFmt(liveBeta)}</strong>
              </div>
              <div className="metric">
                <span>Jensen α</span>
                <strong className={toneOf(liveJensen)}>{pct(liveJensen)}</strong>
              </div>
              <div className="metric">
                <span>IR</span>
                <strong className={toneOf(rel?.information_ratio)}>
                  {rel?.information_ratio?.toFixed(2) ?? '—'}
                </strong>
              </div>
            </div>
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className={tab === t.id ? 'active' : ''}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {tab === 'overview' && (
              <>
                <section className="card wide">
                  <div className="card-head">
                    <h3>Wealth</h3>
                  </div>
                  <SeriesChart
                    dates={dates}
                    stats={statsAt}
                    side={
                      <HoldingsPanel
                        date={activeDate}
                        holdings={activeHoldings}
                        total={activeTotal}
                        simple={activeSimple}
                        scrollable={cemented !== null}
                      />
                    }
                    lines={chartLines}
                  />
                </section>
                {excessLines.length > 0 ? (
                <section className="card wide">
                  <div className="card-head">
                    <h3>Excess wealth</h3>
                  </div>
                  <SeriesChart
                    dates={dates}
                    stats={statsAt}
                    fillZero
                    side={
                      <HoldingsPanel
                        date={activeDate}
                        holdings={activeHoldings}
                        total={activeTotal}
                        simple={activeSimple}
                        scrollable={cemented !== null}
                      />
                    }
                    lines={excessLines}
                  />
                </section>
                ) : null}
                <section className="card wide">
                  <div className="card-head">
                    <h3>Benchmarks</h3>
                  </div>
                  <DataTable
                    rows={(summary.benchmarks_compared ?? []) as BenchRow[]}
                    rowKey={(r) => r.benchmark}
                    columns={[
                      { key: 'benchmark', label: 'Benchmark', value: (r) => r.benchmark, filter: 'select' },
                      {
                        key: 'shadow_wealth',
                        label: 'Shadow',
                        value: (r) => r.shadow_wealth,
                        format: (r) => money(r.shadow_wealth),
                      },
                      { key: 'diff', label: 'Diff', value: (r) => r.diff, format: (r) => signedUsd(r.diff) },
                      {
                        key: 'shadow_xirr',
                        label: 'Shadow XIRR',
                        value: (r) => r.shadow_xirr,
                        format: (r) => signedPct(r.shadow_xirr),
                      },
                      {
                        key: 'xirr_spread',
                        label: 'Spread',
                        value: (r) => r.xirr_spread,
                        format: (r) => signedPct(r.xirr_spread),
                      },
                    ]}
                  />
                </section>
              </>
            )}
            {tab === 'series' && (
              <section className="card wide">
                <div className="card-head">
                  <h3>Daily series</h3>
                </div>
                <DataTable rows={series} columns={SERIES_COLS} rowKey={(r) => String(r.date)} />
              </section>
            )}
            {tab === 'lots' && (
              <section className="card wide">
                <div className="card-head">
                  <h3>FIFO lots</h3>
                </div>
                <DataTable rows={lots} columns={LOT_COLS} rowKey={(l, i) => `${l.lot_id}-${l.symbol}-${i}`} />
              </section>
            )}
            {tab === 'symbols' && (
              <section className="card wide">
                <div className="card-head">
                  <h3>By symbol</h3>
                </div>
                <DataTable
                  rows={symbolRows}
                  rowKey={(s) => s.symbol}
                  columns={[
                    { key: 'symbol', label: 'Symbol', value: (s) => s.symbol, filter: 'select', format: (s) => <Ticker symbol={s.symbol} /> },
                    { key: 'yahoo', label: 'Yahoo', value: (s) => s.yahoo },
                    { key: 'open_lots', label: 'Open', value: (s) => s.open_lots },
                    { key: 'closed_lots', label: 'Closed', value: (s) => s.closed_lots },
                    { key: 'cost_usd', label: 'Cost', value: (s) => s.cost_usd, format: (s) => money(s.cost_usd) },
                    {
                      key: 'cost_weighted_alpha',
                      label: 'Cost-wtd α',
                      value: (s) => s.cost_weighted_alpha,
                      format: (s) => signedPct(s.cost_weighted_alpha),
                    },
                  ]}
                />
              </section>
            )}
            {tab === 'alpha' && (
              <>
                <section className="card wide">
                  <div className="card-head">
                    <h3>Portfolio α / β</h3>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <tbody>
                        <tr>
                          <td>Cost-weighted holding-period α (all)</td>
                          <td>{signedPct(L?.cost_weighted_alpha_all)}</td>
                        </tr>
                        <tr>
                          <td>Cost-weighted α (closed / open)</td>
                          <td>
                            {signedPct(L?.cost_weighted_alpha_closed)} / {signedPct(L?.cost_weighted_alpha_open)}
                          </td>
                        </tr>
                        <tr>
                          <td>Hit rate (closed α &gt; 0)</td>
                          <td>{pct(L?.hit_rate_closed_alpha)}</td>
                        </tr>
                        <tr>
                          <td>Dollar-weighted post-sale α</td>
                          <td>{signedPct(L?.dollar_weighted_post_sale_alpha)}</td>
                        </tr>
                        <tr>
                          <td>β vs primary shadow</td>
                          <td>{betaFmt(liveBeta)}</td>
                        </tr>
                        <tr>
                          <td>Jensen α (ann., rf = 0)</td>
                          <td>{signedPct(liveJensen)}</td>
                        </tr>
                        <tr>
                          <td>Ann. excess / tracking error / IR</td>
                          <td>
                            {signedPct(rel?.ann_excess_return)} / {signedPct(rel?.tracking_error)} /{' '}
                            <span className={toneOf(rel?.information_ratio)}>
                              {rel?.information_ratio?.toFixed(2) ?? '—'}
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </section>
                <section className="card wide">
                  <div className="card-head">
                    <h3>Lot holding-period α</h3>
                  </div>
                  <div className="alpha-scroll">
                    <AlphaBars lots={lots} />
                  </div>
                </section>
                <LotHighlightTable title="Best lots by holding-period α" rows={L?.best_alpha} />
                <LotHighlightTable title="Worst lots by holding-period α" rows={L?.worst_alpha} />
                <LotHighlightTable title="Highest exit regret (post-sale α)" rows={L?.highest_exit_regret} regret />
              </>
            )}
          </>
        ) : null}
      </main>
    </div>
  )
}

function LotHighlightTable({
  title,
  rows,
  regret,
}: {
  title: string
  rows?: LotHighlight[]
  regret?: boolean
}) {
  const data = rows ?? []
  return (
    <section className="card wide">
      <div className="card-head">
        <h3>{title}</h3>
      </div>
      <DataTable
        rows={data}
        rowKey={(r, i) => `${r.symbol}-${r.entry_date}-${i}`}
        columns={[
          { key: 'symbol', label: 'Symbol', value: (r) => r.symbol, filter: 'select', format: (r) => <Ticker symbol={r.symbol} /> },
          { key: 'entry_date', label: 'Entry', value: (r) => r.entry_date },
          { key: 'exit_date', label: 'Exit', value: (r) => r.exit_date || '', format: (r) => r.exit_date || 'open' },
          { key: 'cost_usd', label: 'Cost', value: (r) => r.cost_usd, format: (r) => money(r.cost_usd) },
          { key: 'alpha', label: 'α', value: (r) => r.alpha, format: (r) => signedPct(r.alpha) },
          ...(regret
            ? [
                {
                  key: 'post_sale_alpha',
                  label: 'Post-sale α',
                  value: (r: LotHighlight) => r.post_sale_alpha,
                  format: (r: LotHighlight) => signedPct(r.post_sale_alpha),
                } satisfies Column<LotHighlight>,
              ]
            : []),
        ]}
      />
    </section>
  )
}

function GitHubMark() {
  return (
    <a
      className="gh-link"
      href="https://github.com/kai-wei-mo/finance-statements"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="GitHub"
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          fill="currentColor"
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
        />
      </svg>
    </a>
  )
}

function VersionMark({ lastTrade }: { lastTrade?: string | null }) {
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    getJson<{ version?: string | null }>('/api/version')
      .then((body) => setVersion(body.version || null))
      .catch(() => setVersion(null))
  }, [])
  return (
    <div className="build-tag">
      {lastTrade ? <p className="last-trade">last trade: {lastTrade}</p> : null}
      <div className="build-row">
        <GitHubMark />
        {version ? <span>{version}</span> : null}
      </div>
    </div>
  )
}

export default function App() {
  const stock = new URLSearchParams(window.location.search).get('symbol')
  if (stock) {
    return (
      <>
        <StockPage initial={stock.trim().toUpperCase()} />
        <VersionMark />
      </>
    )
  }
  return (
    <ChartProvider>
      <PortfolioApp />
    </ChartProvider>
  )
}
