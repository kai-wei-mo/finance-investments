from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Optional

from .lots import Lot
from .portfolio import DaySnapshot


LOT_FIELDS = [
    "lot_id",
    "symbol",
    "status",
    "quantity",
    "entry_date",
    "entry_price",
    "exit_date",
    "exit_price",
    "holding_days",
    "cost_usd",
    "proceeds_usd",
    "trade_return",
    "bench_return",
    "alpha",
    "post_sale_return",
    "post_sale_bench_return",
    "post_sale_alpha",
    "post_sale_30d_alpha",
    "post_sale_90d_alpha",
]


def _fmt(v: Any) -> Any:
    if v is None:
        return ""
    if isinstance(v, float):
        return f"{v:.8g}"
    return v


def write_lots_csv(lots: list[Lot], path: Path) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=LOT_FIELDS)
        w.writeheader()
        for L in lots:
            w.writerow(
                {
                    "lot_id": L.lot_id,
                    "symbol": L.symbol,
                    "status": L.status,
                    "quantity": _fmt(L.quantity),
                    "entry_date": L.entry_date.isoformat(),
                    "entry_price": _fmt(L.entry_price),
                    "exit_date": L.exit_date.isoformat() if L.exit_date else "",
                    "exit_price": _fmt(L.exit_price),
                    "holding_days": L.holding_days if L.holding_days is not None else "",
                    "cost_usd": _fmt(L.cost_usd),
                    "proceeds_usd": _fmt(L.proceeds_usd),
                    "trade_return": _fmt(L.trade_return),
                    "bench_return": _fmt(L.bench_return),
                    "alpha": _fmt(L.alpha),
                    "post_sale_return": _fmt(L.post_sale_return),
                    "post_sale_bench_return": _fmt(L.post_sale_bench_return),
                    "post_sale_alpha": _fmt(L.post_sale_alpha),
                    "post_sale_30d_alpha": _fmt(L.post_sale_30d_alpha),
                    "post_sale_90d_alpha": _fmt(L.post_sale_90d_alpha),
                }
            )


def write_series_csv(series: list[DaySnapshot], path: Path) -> None:
    fields = [
        "date",
        "equity_mv",
        "cash",
        "wealth",
        "shadow_mv",
        "shadow_cash",
        "shadow_wealth",
        "contributions_cum",
        "wealth_minus_shadow",
    ]
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for s in series:
            w.writerow(
                {
                    "date": s.day.isoformat(),
                    "equity_mv": f"{s.equity_mv:.4f}",
                    "cash": f"{s.cash:.4f}",
                    "wealth": f"{s.wealth:.4f}",
                    "shadow_mv": f"{s.shadow_mv:.4f}",
                    "shadow_cash": f"{s.shadow_cash:.4f}",
                    "shadow_wealth": f"{s.shadow_wealth:.4f}",
                    "contributions_cum": f"{s.contributions_cum:.4f}",
                    "wealth_minus_shadow": f"{s.wealth - s.shadow_wealth:.4f}",
                }
            )


def write_positions_json(series: list[DaySnapshot], path: Path) -> None:
    days = []
    for snap in series:
        days.append(
            {
                "date": snap.day.isoformat(),
                "holdings": [
                    {"symbol": sym, "shares": round(qty, 6), "value": round(mv, 2)}
                    for sym, qty, mv in snap.positions
                ],
            }
        )
    path.write_text(json.dumps({"days": days}, separators=(",", ":")), encoding="utf-8")


def write_shadows_json(
    primary: list[DaySnapshot],
    shadows: dict[str, list[DaySnapshot]],
    path: Path,
) -> None:
    benchmarks: dict[str, list[dict[str, object]]] = {}
    for bench, series in shadows.items():
        ordered = sorted(series, key=lambda snap: snap.day)
        rows: list[dict[str, object]] = []
        j = 0
        last: float | None = None
        for snap in primary:
            while j < len(ordered) and ordered[j].day <= snap.day:
                last = ordered[j].shadow_wealth
                j += 1
            rows.append({"date": snap.day.isoformat(), "value": None if last is None else round(last, 2)})
        benchmarks[bench] = rows
    path.write_text(json.dumps({"benchmarks": benchmarks}, separators=(",", ":")), encoding="utf-8")


def write_summary_json(summary: dict, path: Path) -> None:
    def scrub(obj: Any) -> Any:
        if isinstance(obj, float):
            if obj != obj:
                return None
            return obj
        if isinstance(obj, dict):
            return {k: scrub(v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [scrub(x) for x in obj]
        return obj

    path.write_text(json.dumps(scrub(summary), indent=2) + "\n", encoding="utf-8")


def _pct(x: Optional[float]) -> str:
    if x is None:
        return "n/a"
    return f"{100.0 * x:.2f}%"


def print_report(summary: dict) -> None:
    p = summary["portfolio"]
    s = summary["shadow"]
    r = summary["relative"]
    L = summary["lots"]
    bench = summary["benchmark"]

    print("=" * 64)
    print("Trade performance (quant-style)")
    print(f"As of {summary['asof']}  |  benchmark: {bench}")
    print("=" * 64)
    print()
    print("Wealth (positions plus sale proceeds not yet reinvested)")
    print(f"  Your wealth:     ${p['wealth']:,.2f}")
    print(f"  Shadow wealth:   ${s['wealth']:,.2f}  ({bench})")
    print(f"  Difference:      ${r['wealth_minus_shadow']:,.2f}")
    print(f"  Contributions:   ${p['contributions_cum']:,.2f}")
    print()
    print("Money-weighted return (XIRR)")
    print(f"  Your XIRR:       {_pct(p['xirr'])}")
    print(f"  Shadow XIRR:     {_pct(s['xirr'])}")
    print(f"  Spread:          {_pct(r['xirr_spread'])}")
    print()
    print("Risk-adjusted (daily wealth vs shadow)")
    print(f"  Ann. excess:     {_pct(r['ann_excess_return'])}")
    print(f"  Tracking error:  {_pct(r['tracking_error'])}")
    ir = r["information_ratio"]
    print(f"  Info ratio:      {ir:.3f}" if ir is not None else "  Info ratio:      n/a")
    beta = r.get("beta")
    print(f"  Beta vs shadow:  {beta:.3f}" if beta is not None else "  Beta vs shadow:  n/a")
    ja = r.get("jensen_alpha")
    print(f"  Jensen α (ann):  {_pct(ja)}")
    print(f"  Max DD (you):    {_pct(p['max_drawdown_wealth'])}")
    print(f"  Max DD (shadow): {_pct(s['max_drawdown_wealth'])}")
    print()
    print("Lots (holding-period alpha vs benchmark)")
    print(f"  Closed / open:   {L['n_closed']} / {L['n_open']}")
    print(f"  Hit rate (α>0):  {_pct(L['hit_rate_closed_alpha'])}")
    print(f"  CW α (closed):   {_pct(L['cost_weighted_alpha_closed'])}")
    print(f"  CW α (open):     {_pct(L['cost_weighted_alpha_open'])}")
    print(f"  CW α (all):      {_pct(L['cost_weighted_alpha_all'])}")
    print(f"  Post-sale α:     {_pct(L['dollar_weighted_post_sale_alpha'])}  (>0 = left alpha after exit)")
    print()
    print("By symbol (cost-weighted holding-period α)")
    for row in summary["by_symbol"]:
        a = row["cost_weighted_alpha"]
        print(
            f"  {row['symbol']:6s}  cost ${row['cost_usd']:>10,.2f}  "
            f"α {_pct(a):>8s}  closed={row['closed_lots']} open={row['open_lots']}"
        )

    def _lot_line(row: dict) -> str:
        ex = row["exit_date"] or "open"
        return (
            f"  {row['symbol']:6s} {row['entry_date']}→{ex}  "
            f"cost ${row['cost_usd']:,.0f}  trade {_pct(row['trade_return'])}  "
            f"bench {_pct(row['bench_return'])}  α {_pct(row['alpha'])}"
        )

    print()
    print("Best lots by holding-period α")
    for row in L.get("best_alpha") or []:
        print(_lot_line(row))
    print("Worst lots by holding-period α")
    for row in L.get("worst_alpha") or []:
        print(_lot_line(row))
    print("Highest exit regret (post-sale α > 0 ⇒ name kept beating bench after sell)")
    for row in L.get("highest_exit_regret") or []:
        print(
            f"  {row['symbol']:6s} sold {row['exit_date']}  "
            f"post-sale α {_pct(row['post_sale_alpha'])}  "
            f"(held α {_pct(row['alpha'])})"
        )
    print()
    print(summary["note"])
