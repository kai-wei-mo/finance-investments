import { useMemo, useState, type ReactNode } from 'react'

export type Column<T> = {
  key: string
  label: string
  value: (row: T) => string | number | null | undefined
  format?: (row: T) => ReactNode
  filter?: 'search' | 'select'
}

function cmp(a: string | number | null | undefined, b: string | number | null | undefined): number {
  if (a === null || a === undefined || a === '') {
    if (b === null || b === undefined || b === '') return 0
    return 1
  }
  if (b === null || b === undefined || b === '') return -1
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return 0
    if (Number.isNaN(a)) return 1
    if (Number.isNaN(b)) return -1
    return a - b
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
}: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T, index: number) => string
}) {
  const [q, setQ] = useState('')
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<1 | -1>(1)
  const [picked, setPicked] = useState<Record<string, string>>({})

  const selectCols = useMemo(() => columns.filter((c) => c.filter === 'select'), [columns])

  const options = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const c of selectCols) {
      const vals = new Set<string>()
      for (const row of rows) {
        const v = c.value(row)
        if (v !== null && v !== undefined && v !== '') vals.add(String(v))
      }
      out[c.key] = [...vals].sort((a, b) => a.localeCompare(b))
    }
    return out
  }, [rows, selectCols])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const searchCols = columns.filter((c) => c.filter !== 'select')
    let next = rows.filter((row) => {
      for (const c of selectCols) {
        const want = picked[c.key]
        if (want && String(c.value(row) ?? '') !== want) return false
      }
      if (!needle) return true
      return searchCols.some((c) => String(c.value(row) ?? '').toLowerCase().includes(needle))
    })
    if (sortKey) {
      const col = columns.find((c) => c.key === sortKey)
      if (col) {
        next = [...next].sort((a, b) => sortDir * cmp(col.value(a), col.value(b)))
      }
    }
    return next
  }, [rows, columns, selectCols, picked, q, sortKey, sortDir])

  const onSort = (key: string) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir(1)
      return
    }
    if (sortDir === 1) {
      setSortDir(-1)
      return
    }
    setSortKey(null)
    setSortDir(1)
  }

  return (
    <div className="data-table">
      <div className="table-tools">
        <input
          type="search"
          className="table-search"
          placeholder="Filter…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Filter table"
        />
        {selectCols.map((c) => (
          <label key={c.key} className="table-filter">
            <span>{c.label}</span>
            <select
              value={picked[c.key] ?? ''}
              onChange={(e) => setPicked((p) => ({ ...p, [c.key]: e.target.value }))}
            >
              <option value="">All</option>
              {(options[c.key] ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ))}
        <span className="muted">
          {shown.length.toLocaleString()} / {rows.length.toLocaleString()}
        </span>
      </div>
      <div className="table-wrap tall">
        <table>
          <thead>
            <tr>
              {columns.map((c) => {
                const active = sortKey === c.key
                return (
                  <th key={c.key}>
                    <button
                      type="button"
                      className={`th-sort${active ? ' active' : ''}`}
                      onClick={() => onSort(c.key)}
                    >
                      {c.label}
                      <span className="sort-ind" aria-hidden>
                        {active ? (sortDir === 1 ? '▲' : '▼') : '↕'}
                      </span>
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={rowKey(row, i)}>
                {columns.map((c) => (
                  <td key={c.key}>{c.format ? c.format(row) : String(c.value(row) ?? '—')}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="muted empty-table">No rows match.</p>}
      </div>
    </div>
  )
}
