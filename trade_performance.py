#!/usr/bin/env python3

from __future__ import annotations

import argparse
from datetime import date, timedelta
from pathlib import Path

from performance.lots import build_fifo_lots, load_trades
from performance.market_data import (
    _history,
    _yf_download,
    download_closes,
    extract_close,
    resolve_yahoo_ticker,
)
from performance.metrics import summarize, xirr
from performance.portfolio import DaySnapshot, replay_wealth, xirr_cashflows
from performance.report import (
    print_report,
    write_lots_csv,
    write_positions_json,
    write_series_csv,
    write_shadows_json,
    write_summary_json,
)


def _download_bench(symbol: str, start: date, end: date):
    end_excl = end + timedelta(days=1)
    raw = symbol.strip().upper()
    if raw in {"VFV", "VDY", "WCP"}:
        ysym = resolve_yahoo_ticker(raw, start, end)
    elif raw.endswith(".TO") or raw.isalpha():
        ysym = symbol.strip()
    else:
        ysym = symbol.strip()

    series = _history(ysym, start, end)
    if series.empty:
        raise SystemExit(f"No price history for benchmark {symbol} (Yahoo {ysym})")

    if str(ysym).endswith(".TO"):
        fx_hist = _yf_download(
            tickers="CAD=X",
            start=start.isoformat(),
            end=end_excl.isoformat(),
        )
        fx = extract_close(fx_hist)
        if not fx.empty:
            series = (series / fx.reindex(series.index).ffill()).astype(float)

    series = series.rename(symbol)
    return series, ysym


def _align_bench(bench_closes, closes):
    if not closes.empty:
        return (
            bench_closes.reindex(closes.index.union(bench_closes.index))
            .sort_index()
            .ffill()
        )
    return bench_closes


def _pct(x: float | None) -> str:
    if x is None:
        return "n/a"
    return f"{100.0 * x:.2f}%"


def main() -> None:
    here = Path(__file__).resolve().parent
    out_dir = here / "performance_out"

    ap = argparse.ArgumentParser(
        description="Quant-style trade performance vs matched benchmark(s)."
    )
    ap.add_argument(
        "-i",
        "--input",
        type=Path,
        default=here / "combined_equity_trades_usd.csv",
        help="Combined USD trades CSV (split-adjusted).",
    )
    ap.add_argument(
        "--benchmark",
        nargs="+",
        default=["SPY", "QQQ", "VFV.TO"],
        help="One or more Yahoo benchmark tickers (default: SPY QQQ VFV.TO). "
        "First ticker is the primary for lot α.",
    )
    ap.add_argument(
        "-o",
        "--outdir",
        type=Path,
        default=out_dir,
        help="Directory for CSV/JSON outputs.",
    )
    ap.add_argument("-q", "--quiet", action="store_true")
    args = ap.parse_args()

    benchmarks = [b.strip() for b in args.benchmark if b.strip()]
    if not benchmarks:
        raise SystemExit("Provide at least one --benchmark.")

    if not args.input.is_file():
        raise SystemExit(
            f"Input not found: {args.input}. Run combine_equity_trades.py first."
        )

    trades = load_trades(args.input)
    if not trades:
        raise SystemExit("No trades in input.")

    asof = date.today()
    start = min(t.settle for t in trades)
    symbols = sorted({t.symbol for t in trades})

    closes, ymap = download_closes(
        symbols, start, asof, quiet=args.quiet, trades=trades
    )

    primary = benchmarks[0]
    comparison_rows: list[dict] = []
    primary_lots = None
    primary_series: list[DaySnapshot] | None = None
    primary_summary = None
    shadow_runs: dict[str, list[DaySnapshot]] = {}

    for bench in benchmarks:
        bench_closes, bench_ysym = _download_bench(bench, start, asof)
        ymap[bench] = bench_ysym
        bench_aligned = _align_bench(bench_closes, closes)

        lots = build_fifo_lots(trades, closes, bench_aligned, asof)
        series = replay_wealth(trades, closes, bench_aligned, start, asof)
        if not series:
            raise SystemExit(f"Empty wealth series for benchmark {bench}.")

        last = series[-1]
        port_r = xirr(xirr_cashflows(series, last.wealth, asof))
        shadow_r = xirr(xirr_cashflows(series, last.shadow_wealth, asof))
        summary = summarize(
            lots,
            series,
            port_r,
            shadow_r,
            benchmark=bench,
            asof=asof,
            yahoo_map=ymap,
        )

        comparison_rows.append(
            {
                "benchmark": bench,
                "your_wealth": last.wealth,
                "shadow_wealth": last.shadow_wealth,
                "diff": last.wealth - last.shadow_wealth,
                "your_xirr": port_r,
                "shadow_xirr": shadow_r,
                "xirr_spread": (
                    (port_r - shadow_r) if port_r is not None and shadow_r is not None else None
                ),
            }
        )

        shadow_runs[bench] = series
        if bench == primary:
            primary_lots = lots
            primary_series = series
            primary_summary = summary

    assert primary_lots is not None and primary_series is not None and primary_summary is not None

    args.outdir.mkdir(parents=True, exist_ok=True)
    lots_path = args.outdir / "performance_lots.csv"
    series_path = args.outdir / "performance_series.csv"
    summary_path = args.outdir / "performance_summary.json"

    write_lots_csv(primary_lots, lots_path)
    write_series_csv(primary_series, series_path)
    write_positions_json(primary_series, args.outdir / "performance_positions.json")
    write_shadows_json(primary_series, shadow_runs, args.outdir / "performance_shadows.json")
    primary_summary["benchmarks_compared"] = comparison_rows
    write_summary_json(primary_summary, summary_path)

    if not args.quiet:
        if len(benchmarks) > 1:
            print("=" * 64)
            print("Wealth vs matched-cash-flow shadows")
            print(f"As of {asof.isoformat()}  |  primary lots vs: {primary}")
            print("=" * 64)
            you = primary_series[-1].wealth
            print(f"Your wealth: ${you:,.2f}")
            print()
            print(f"{'Benchmark':<12} {'Shadow':>12} {'Diff':>12} {'Your XIRR':>10} {'Sh XIRR':>10} {'Spread':>10}")
            for row in comparison_rows:
                print(
                    f"{row['benchmark']:<12} "
                    f"${row['shadow_wealth']:>10,.0f} "
                    f"${row['diff']:>10,.0f} "
                    f"{_pct(row['your_xirr']):>10} "
                    f"{_pct(row['shadow_xirr']):>10} "
                    f"{_pct(row['xirr_spread']):>10}"
                )
            print()
            print(f"(Lot α / detailed report below use primary benchmark: {primary})")
            print()
        print_report(primary_summary)
        print()
        print(f"Wrote {lots_path}")
        print(f"Wrote {series_path}")
        print(f"Wrote {summary_path}")


if __name__ == "__main__":
    main()
