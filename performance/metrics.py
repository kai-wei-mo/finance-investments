"""IRR, information ratio, drawdowns, and lot-level aggregates."""

from __future__ import annotations

from datetime import date
from typing import Optional

import numpy as np
import pandas as pd

from .lots import Lot
from .portfolio import DaySnapshot


def xirr(
    cashflows: list[tuple[date, float]],
    *,
    guess: float = 0.1,
    max_iter: int = 100,
    tol: float = 1e-7,
) -> Optional[float]:
    """Annualized IRR for irregular dated cash flows (Excel XIRR)."""
    if len(cashflows) < 2:
        return None
    flows = sorted(cashflows, key=lambda x: x[0])
    # Need both signs
    amounts = [a for _, a in flows]
    if not (any(a > 0 for a in amounts) and any(a < 0 for a in amounts)):
        return None

    d0 = flows[0][0]
    times = np.array([(d - d0).days / 365.25 for d, _ in flows], dtype=float)
    cfs = np.array([a for _, a in flows], dtype=float)

    def npv(r: float) -> float:
        return float(np.sum(cfs / (1.0 + r) ** times))

    def d_npv(r: float) -> float:
        return float(np.sum(-times * cfs / (1.0 + r) ** (times + 1.0)))

    r = guess
    for _ in range(max_iter):
        f = npv(r)
        df = d_npv(r)
        if abs(df) < 1e-14:
            break
        r_next = r - f / df
        if r_next <= -0.9999:
            r_next = (r - 0.9999) / 2.0
        if abs(r_next - r) < tol:
            return float(r_next)
        r = r_next
    # Fallback: bracket search
    for lo, hi in [(-0.99, 5.0), (-0.5, 2.0), (0.0, 1.0)]:
        flo, fhi = npv(lo), npv(hi)
        if flo * fhi > 0:
            continue
        for _ in range(80):
            mid = 0.5 * (lo + hi)
            fm = npv(mid)
            if abs(fm) < tol:
                return float(mid)
            if flo * fm <= 0:
                hi, fhi = mid, fm
            else:
                lo, flo = mid, fm
        return float(0.5 * (lo + hi))
    return None


def max_drawdown(values: list[float]) -> float:
    if not values:
        return 0.0
    peak = values[0]
    mdd = 0.0
    for v in values:
        peak = max(peak, v)
        if peak > 0:
            mdd = min(mdd, v / peak - 1.0)
    return float(mdd)


def daily_returns_strip_flows(
    values: list[float],
    external_flows: list[float],
) -> np.ndarray:
    """
    Time-weighted daily returns: r_t = (W_t - C_t) / W_{t-1} - 1.

    C_t is external contribution that day (buys). Without stripping C_t,
    big deposit days inflate returns and spoil information ratio vs a
    matched shadow that receives the same dollars.
    """
    if len(values) < 2 or len(external_flows) != len(values):
        return np.array([])
    out: list[float] = []
    for i in range(1, len(values)):
        prev = values[i - 1]
        if prev <= 1e-9:
            continue
        c = external_flows[i]
        out.append((values[i] - c) / prev - 1.0)
    return np.asarray(out, dtype=float)


def information_ratio(
    port_values: list[float],
    bench_values: list[float],
    port_flows: list[float],
    bench_flows: list[float],
    *,
    periods_per_year: float = 252.0,
) -> tuple[Optional[float], Optional[float], Optional[float]]:
    """
    Annualized excess return, tracking error, IR from flow-stripped daily returns.
    Returns (ann_excess, ann_te, ir).
    """
    if len(port_values) < 3 or len(bench_values) != len(port_values):
        return None, None, None
    rp = daily_returns_strip_flows(port_values, port_flows)
    rb = daily_returns_strip_flows(bench_values, bench_flows)
    n = min(len(rp), len(rb))
    if n < 2:
        return None, None, None
    excess = rp[:n] - rb[:n]
    mu = float(np.mean(excess))
    sig = float(np.std(excess, ddof=1))
    ann_excess = mu * periods_per_year
    ann_te = sig * np.sqrt(periods_per_year)
    ir = (ann_excess / ann_te) if ann_te > 1e-12 else None
    return ann_excess, ann_te, ir


def market_beta(
    port_values: list[float],
    bench_values: list[float],
    port_flows: list[float],
    bench_flows: list[float],
) -> tuple[Optional[float], Optional[float]]:
    """OLS β of flow-stripped port returns on shadow returns, plus Jensen α.

    Jensen α is annualized mean(r_p − β r_b). rf is treated as 0 (same cash
    timing in the matched-cash-flow shadow).
    """
    if len(port_values) < 3 or len(bench_values) != len(port_values):
        return None, None
    rp = daily_returns_strip_flows(port_values, port_flows)
    rb = daily_returns_strip_flows(bench_values, bench_flows)
    n = min(len(rp), len(rb))
    if n < 3:
        return None, None
    rp = rp[:n]
    rb = rb[:n]
    var_b = float(np.var(rb, ddof=1))
    if var_b < 1e-18:
        return None, None
    cov = float(np.cov(rp, rb, ddof=1)[0, 1])
    beta = cov / var_b
    jensen = float(np.mean(rp - beta * rb) * 252.0)
    return beta, jensen


def dollar_weighted_alpha(lots: list[Lot]) -> Optional[float]:
    """Cost-weighted average holding-period alpha across lots with alpha."""
    num = 0.0
    den = 0.0
    for L in lots:
        if L.alpha is None or L.cost_usd <= 0:
            continue
        num += L.alpha * L.cost_usd
        den += L.cost_usd
    return (num / den) if den > 0 else None


def hit_rate(lots: list[Lot], *, status: str = "closed") -> Optional[float]:
    subset = [L for L in lots if L.status == status and L.alpha is not None]
    if not subset:
        return None
    return sum(1 for L in subset if L.alpha > 0) / len(subset)


def summarize(
    lots: list[Lot],
    series: list[DaySnapshot],
    port_xirr: Optional[float],
    shadow_xirr: Optional[float],
    benchmark: str,
    asof: date,
    yahoo_map: dict[str, str],
) -> dict:
    closed = [L for L in lots if L.status == "closed"]
    open_lots = [L for L in lots if L.status == "open"]
    last = series[-1] if series else None

    wealth = [s.wealth for s in series]
    shadow = [s.shadow_wealth for s in series]
    contrib_flows = [0.0]
    for i in range(1, len(series)):
        contrib_flows.append(
            max(0.0, series[i].contributions_cum - series[i - 1].contributions_cum)
        )
    ann_ex, te, ir = information_ratio(wealth, shadow, contrib_flows, contrib_flows)
    beta, jensen = market_beta(wealth, shadow, contrib_flows, contrib_flows)

    # Dollar-weighted post-sale alpha (exit quality)
    psa_num = psa_den = 0.0
    for L in closed:
        if L.post_sale_alpha is None or L.proceeds_usd is None:
            continue
        psa_num += L.post_sale_alpha * L.proceeds_usd
        psa_den += L.proceeds_usd
    dw_post_sale = (psa_num / psa_den) if psa_den > 0 else None

    by_symbol: dict[str, dict] = {}
    for L in lots:
        g = by_symbol.setdefault(
            L.symbol,
            {
                "closed_lots": 0,
                "open_lots": 0,
                "cost_usd": 0.0,
                "alpha_cost_weighted_num": 0.0,
                "alpha_cost_weighted_den": 0.0,
            },
        )
        if L.status == "closed":
            g["closed_lots"] += 1
        else:
            g["open_lots"] += 1
        g["cost_usd"] += L.cost_usd
        if L.alpha is not None:
            g["alpha_cost_weighted_num"] += L.alpha * L.cost_usd
            g["alpha_cost_weighted_den"] += L.cost_usd

    symbol_rows = []
    for sym, g in sorted(by_symbol.items()):
        den = g["alpha_cost_weighted_den"]
        symbol_rows.append(
            {
                "symbol": sym,
                "closed_lots": g["closed_lots"],
                "open_lots": g["open_lots"],
                "cost_usd": round(g["cost_usd"], 2),
                "cost_weighted_alpha": (
                    round(g["alpha_cost_weighted_num"] / den, 6) if den else None
                ),
            }
        )

    def lot_brief(L: Lot) -> dict:
        return {
            "lot_id": L.lot_id,
            "symbol": L.symbol,
            "status": L.status,
            "entry_date": L.entry_date.isoformat(),
            "exit_date": L.exit_date.isoformat() if L.exit_date else None,
            "cost_usd": round(L.cost_usd, 2),
            "trade_return": L.trade_return,
            "bench_return": L.bench_return,
            "alpha": L.alpha,
            "post_sale_alpha": L.post_sale_alpha,
            "holding_days": L.holding_days,
        }

    scored = [L for L in lots if L.alpha is not None]
    best = sorted(scored, key=lambda x: x.alpha or 0.0, reverse=True)[:5]
    worst = sorted(scored, key=lambda x: x.alpha or 0.0)[:5]
    exit_regret = sorted(
        [L for L in closed if L.post_sale_alpha is not None],
        key=lambda x: x.post_sale_alpha or 0.0,
        reverse=True,
    )[:5]

    return {
        "asof": asof.isoformat(),
        "benchmark": benchmark,
        "yahoo_tickers": yahoo_map,
        "note": (
            f"A buy with new money buys that many dollars of {benchmark}. "
            f"A sell does not sell {benchmark}. The proceeds stay in your wealth, earning nothing, until a later buy spends them. "
            "That buy replaces the cash, so the money is not counted twice. "
            f"Only the amount beyond those proceeds is a new {benchmark} purchase."
        ),
        "portfolio": {
            "equity_mv": round(last.equity_mv, 2) if last else None,
            "cash_from_sells": round(last.cash, 2) if last else None,
            "wealth": round(last.wealth, 2) if last else None,
            "contributions_cum": round(last.contributions_cum, 2) if last else None,
            "max_drawdown_wealth": round(max_drawdown(wealth), 6),
            "xirr": port_xirr,
        },
        "shadow": {
            "equity_mv": round(last.shadow_mv, 2) if last else None,
            "cash": round(last.shadow_cash, 2) if last else None,
            "wealth": round(last.shadow_wealth, 2) if last else None,
            "max_drawdown_wealth": round(max_drawdown(shadow), 6),
            "xirr": shadow_xirr,
        },
        "relative": {
            "wealth_minus_shadow": (
                round(last.wealth - last.shadow_wealth, 2) if last else None
            ),
            "xirr_spread": (
                (port_xirr - shadow_xirr)
                if port_xirr is not None and shadow_xirr is not None
                else None
            ),
            "ann_excess_return": ann_ex,
            "tracking_error": te,
            "information_ratio": ir,
            "beta": beta,
            "jensen_alpha": jensen,
        },
        "lots": {
            "n_closed": len(closed),
            "n_open": len(open_lots),
            "hit_rate_closed_alpha": hit_rate(lots, status="closed"),
            "cost_weighted_alpha_all": dollar_weighted_alpha(lots),
            "cost_weighted_alpha_closed": dollar_weighted_alpha(closed),
            "cost_weighted_alpha_open": dollar_weighted_alpha(open_lots),
            "dollar_weighted_post_sale_alpha": dw_post_sale,
            "best_alpha": [lot_brief(L) for L in best],
            "worst_alpha": [lot_brief(L) for L in worst],
            "highest_exit_regret": [lot_brief(L) for L in exit_regret],
        },
        "by_symbol": symbol_rows,
    }
