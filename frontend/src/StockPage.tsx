import { useEffect, useState, type FormEvent } from 'react'
import { getJson, money, pct, toneOf, type ChartPoint } from './api'
import { ChartProvider, useChart } from './chartState'
import { SeriesChart } from './SeriesChart'

function StockBody({ initial }: { initial: string }) {
  const [symbol, setSymbol] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [rows, setRows] = useState<ChartPoint[]>([])
  const [yahoo, setYahoo] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const { range } = useChart()

  useEffect(() => {
    document.title = `${symbol} · Investments`
    return () => {
      document.title = 'Investments'
    }
  }, [symbol])

  useEffect(() => {
    const onPop = () => {
      const next = new URLSearchParams(window.location.search).get('symbol')
      if (next) {
        const cleaned = next.trim().toUpperCase()
        setSymbol(cleaned)
        setDraft(cleaned)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    let cancel = false
    setRows([])
    setLoading(true)
    setError(null)
    getJson<{ yahoo: string; rows: ChartPoint[] }>(
      `/api/chart?symbol=${encodeURIComponent(symbol)}&span=${encodeURIComponent(range)}`,
    )
      .then((body) => {
        if (cancel) return
        setYahoo(body.yahoo || symbol)
        setRows(body.rows ?? [])
      })
      .catch((e) => {
        if (cancel) return
        setRows([])
        setError(String(e))
      })
      .finally(() => {
        if (!cancel) setLoading(false)
      })
    return () => {
      cancel = true
    }
  }, [symbol, range])

  function submit(e: FormEvent) {
    e.preventDefault()
    const next = draft.trim().toUpperCase()
    if (!next) return
    const url = new URL(window.location.href)
    url.searchParams.set('symbol', next)
    window.history.pushState({}, '', url)
    setSymbol(next)
  }

  const first = rows[0]?.close ?? 0
  const last = rows[rows.length - 1]?.close ?? null
  const simple = last !== null && first > 0 ? last / first - 1 : null
  const dates = rows.map((row) => row.t)

  return (
    <div className="stock-page">
      <header className="top">
        <div>
          <h1>{symbol}</h1>
          <p className="muted">{yahoo !== symbol ? yahoo : 'Yahoo Finance'}</p>
        </div>
        <form className="symbol-search" onSubmit={submit}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Symbol"
            aria-label="Symbol"
            spellCheck={false}
          />
          <button type="submit">Chart</button>
        </form>
      </header>
      {last !== null ? (
        <div className="quote">
          <strong>{money(last)}</strong>
          <span className={toneOf(simple)}>{pct(simple)}</span>
        </div>
      ) : null}
      {error ? <p className="muted">{error}</p> : null}
      {loading && rows.length === 0 ? <p className="muted">Loading {symbol}…</p> : null}
      {rows.length > 1 ? (
        <section className="card wide">
          <SeriesChart
            dates={dates}
            ranged={false}
            totalLabel="Price"
            lines={[{ key: 'price', label: symbol, color: '#1d6a9a', values: rows.map((row) => row.close) }]}
            stats={(index) => ({
              date: rows[index].t,
              total: rows[index].close,
              simple: first > 0 ? rows[index].close / first - 1 : null,
            })}
          />
        </section>
      ) : null}
    </div>
  )
}

export default function StockPage({ initial }: { initial: string }) {
  return (
    <ChartProvider>
      <StockBody initial={initial} />
    </ChartProvider>
  )
}
