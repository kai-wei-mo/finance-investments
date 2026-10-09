"""FIFO lot matching and holding-period / exit-quality attribution."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Optional

import pandas as pd

from .market_data import price_on_or_before, trading_days_ahead


@dataclass
class Trade:
    settle: date
    side: str  # BUY | SELL
    symbol: str
    quantity: float
    price_usd: float
    total_usd: float  # signed: BUY negative, SELL positive


@dataclass
class Lot:
    lot_id: int
    symbol: str
    quantity: float
    entry_date: date
    entry_price: float
    exit_date: Optional[date]
    exit_price: Optional[float]
    status: str  # closed | open
    cost_usd: float
    proceeds_usd: Optional[float]
    trade_return: Optional[float]
    bench_return: Optional[float]
    alpha: Optional[float]
    # Post-sale regret (closed lots only): sold name vs bench after exit
    post_sale_return: Optional[float]
    post_sale_bench_return: Optional[float]
    post_sale_alpha: Optional[float]  # >0 => left alpha on table
    post_sale_30d_alpha: Optional[float]
    post_sale_90d_alpha: Optional[float]
    holding_days: Optional[int]


def load_trades(path) -> list[Trade]:
    import csv
    from datetime import datetime
    from pathlib import Path

    path = Path(path)
    rows: list[Trade] = []
    with path.open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            sd = datetime.strptime(row["settle_date"], "%Y-%m-%d").date()
            side = row["side"].strip().upper()
            sym = row["symbol"].strip().upper()
            qty = float(row["quantity"])
            px = float(row["price_usd_per_share"])
            total = float(row["total_usd"])
            rows.append(Trade(sd, side, sym, qty, px, total))
    rows.sort(key=lambda t: (t.settle, t.symbol, 0 if t.side == "BUY" else 1))
    return rows


def _ret(p0: float, p1: float) -> float:
    if p0 == 0:
        return 0.0
    return p1 / p0 - 1.0


def build_fifo_lots(
    trades: list[Trade],
    closes: pd.DataFrame,
    bench_closes: pd.Series,
    asof: date,
) -> list[Lot]:
    """
    Match sells to buys FIFO. Open lots marked to `asof` close.
    Holding-period alpha uses trade prices when available; otherwise closes.
    """
    from collections import defaultdict, deque

    open_lots: dict[str, deque] = defaultdict(deque)
    closed: list[Lot] = []
    next_id = 1

    def bench_px(d: date) -> Optional[float]:
        return price_on_or_before(bench_closes, d)

    def sym_px(sym: str, d: date) -> Optional[float]:
        if sym not in closes.columns:
            return None
        return price_on_or_before(closes[sym], d)

    for t in trades:
        if t.side == "BUY":
            open_lots[t.symbol].append(
                {
                    "lot_id": next_id,
                    "qty": t.quantity,
                    "entry_date": t.settle,
                    "entry_price": t.price_usd,
                    "cost": abs(t.total_usd),
                }
            )
            next_id += 1
            continue

        # SELL
        remaining = t.quantity
        sell_px = t.price_usd
        while remaining > 1e-10 and open_lots[t.symbol]:
            head = open_lots[t.symbol][0]
            take = min(remaining, head["qty"])
            frac = take / head["qty"] if head["qty"] else 0.0
            cost = head["cost"] * frac
            proceeds = take * sell_px
            entry_px = head["entry_price"]
            tr = _ret(entry_px, sell_px)

            b0 = bench_px(head["entry_date"])
            b1 = bench_px(t.settle)
            br = _ret(b0, b1) if b0 and b1 else None
            alpha = (tr - br) if br is not None else None

            # Post-sale: name vs bench from exit → asof / +30d / +90d
            s0 = sym_px(t.symbol, t.settle)
            s_asof = sym_px(t.symbol, asof)
            b_exit = bench_px(t.settle)
            b_asof = bench_px(asof)

            post_r = post_b = post_a = None
            if s0 and s_asof and b_exit and b_asof:
                post_r = _ret(s0, s_asof)
                post_b = _ret(b_exit, b_asof)
                post_a = post_r - post_b

            def window_alpha(n_days: int) -> Optional[float]:
                if t.symbol not in closes.columns:
                    return None
                end_d = trading_days_ahead(closes[t.symbol], t.settle, n_days)
                if end_d is None:
                    return None
                s1 = sym_px(t.symbol, end_d)
                bb1 = bench_px(end_d)
                if not (s0 and s1 and b_exit and bb1):
                    return None
                return _ret(s0, s1) - _ret(b_exit, bb1)

            closed.append(
                Lot(
                    lot_id=head["lot_id"],
                    symbol=t.symbol,
                    quantity=take,
                    entry_date=head["entry_date"],
                    entry_price=entry_px,
                    exit_date=t.settle,
                    exit_price=sell_px,
                    status="closed",
                    cost_usd=cost,
                    proceeds_usd=proceeds,
                    trade_return=tr,
                    bench_return=br,
                    alpha=alpha,
                    post_sale_return=post_r,
                    post_sale_bench_return=post_b,
                    post_sale_alpha=post_a,
                    post_sale_30d_alpha=window_alpha(30),
                    post_sale_90d_alpha=window_alpha(90),
                    holding_days=(t.settle - head["entry_date"]).days,
                )
            )

            head["qty"] -= take
            head["cost"] *= 1.0 - frac
            remaining -= take
            if head["qty"] <= 1e-10:
                open_lots[t.symbol].popleft()

        if remaining > 1e-6:
            # Over-sold relative to buys in the file; skip orphan remainder.
            pass

    open_out: list[Lot] = []
    for sym, dq in open_lots.items():
        for head in dq:
            if head["qty"] <= 1e-10:
                continue
            mark = sym_px(sym, asof)
            exit_px = mark if mark is not None else head["entry_price"]
            tr = _ret(head["entry_price"], exit_px)
            b0 = bench_px(head["entry_date"])
            b1 = bench_px(asof)
            br = _ret(b0, b1) if b0 and b1 else None
            open_out.append(
                Lot(
                    lot_id=head["lot_id"],
                    symbol=sym,
                    quantity=head["qty"],
                    entry_date=head["entry_date"],
                    entry_price=head["entry_price"],
                    exit_date=None,
                    exit_price=exit_px,
                    status="open",
                    cost_usd=head["cost"],
                    proceeds_usd=head["qty"] * exit_px,
                    trade_return=tr,
                    bench_return=br,
                    alpha=(tr - br) if br is not None else None,
                    post_sale_return=None,
                    post_sale_bench_return=None,
                    post_sale_alpha=None,
                    post_sale_30d_alpha=None,
                    post_sale_90d_alpha=None,
                    holding_days=(asof - head["entry_date"]).days,
                )
            )

    return sorted(closed + open_out, key=lambda L: (L.entry_date, L.lot_id))
