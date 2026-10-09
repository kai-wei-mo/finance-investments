from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date

import pandas as pd

from .lots import Trade
from .market_data import price_on_or_before


@dataclass
class DaySnapshot:
    day: date
    equity_mv: float
    cash: float
    wealth: float
    shadow_mv: float
    shadow_cash: float
    shadow_wealth: float
    contributions_cum: float
    positions: list[tuple[str, float, float]] = field(default_factory=list)


def replay_wealth(
    trades: list[Trade],
    closes: pd.DataFrame,
    bench_closes: pd.Series,
    start: date,
    end: date,
) -> list[DaySnapshot]:
    trades_sorted = sorted(trades, key=lambda t: (t.settle, 0 if t.side == "SELL" else 1, t.symbol))
    qty: dict[str, float] = defaultdict(float)
    sleeve = 0.0
    shadow_shares = 0.0
    contributions = 0.0
    ti = 0

    idx = closes.index.union(bench_closes.index).sort_values()
    if idx.empty:
        days = pd.date_range(start, end, freq="B")
    else:
        days = idx[(idx >= pd.Timestamp(start)) & (idx <= pd.Timestamp(end))]

    out: list[DaySnapshot] = []

    for day_ts in days:
        d = day_ts.date() if hasattr(day_ts, "date") else day_ts

        while ti < len(trades_sorted) and trades_sorted[ti].settle <= d:
            t = trades_sorted[ti]
            bpx = price_on_or_before(bench_closes, t.settle)
            if t.side == "SELL":
                qty[t.symbol] -= t.quantity
                if qty[t.symbol] < 1e-8:
                    qty[t.symbol] = 0.0
                sleeve += abs(t.total_usd)
            else:
                cost = abs(t.total_usd)
                qty[t.symbol] += t.quantity
                funded = min(cost, sleeve)
                sleeve -= funded
                external = cost - funded
                if external > 1e-8:
                    contributions += external
                    if bpx and bpx > 0:
                        shadow_shares += external / bpx
            ti += 1

        equity = 0.0
        positions: list[tuple[str, float, float]] = []
        row = None
        if not closes.empty:
            sub = closes[closes.index <= pd.Timestamp(d)]
            if not sub.empty:
                row = sub.iloc[-1]
        if row is not None:
            for sym, q in qty.items():
                if q <= 1e-8 or sym not in row.index or pd.isna(row[sym]):
                    continue
                mv = q * float(row[sym])
                equity += mv
                positions.append((sym, q, mv))
        if sleeve > 1e-6:
            positions.append(("Cash", 0.0, sleeve))
        positions.sort(key=lambda item: item[2], reverse=True)

        b_now = price_on_or_before(bench_closes, d) or 0.0
        smv = shadow_shares * b_now
        out.append(
            DaySnapshot(
                day=d,
                equity_mv=equity,
                cash=sleeve,
                wealth=equity + sleeve,
                shadow_mv=smv,
                shadow_cash=0.0,
                shadow_wealth=smv,
                contributions_cum=contributions,
                positions=positions,
            )
        )

    return out


def terminal_positions(
    trades: list[Trade],
) -> dict[str, float]:
    qty: dict[str, float] = defaultdict(float)
    for t in sorted(trades, key=lambda x: (x.settle, x.symbol)):
        if t.side == "BUY":
            qty[t.symbol] += t.quantity
        else:
            qty[t.symbol] -= t.quantity
    return {s: q for s, q in qty.items() if abs(q) > 1e-8}


def xirr_cashflows(
    series: list[DaySnapshot],
    terminal_value: float,
    terminal_date: date,
) -> list[tuple[date, float]]:
    flows: list[tuple[date, float]] = []
    prev = 0.0
    for snap in series:
        delta = snap.contributions_cum - prev
        if delta > 1e-6:
            flows.append((snap.day, -delta))
        prev = snap.contributions_cum
    if series:
        flows.append((terminal_date, terminal_value))
    return flows
