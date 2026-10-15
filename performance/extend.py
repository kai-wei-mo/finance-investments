"""Mark a sealed performance bundle forward to the latest close.

The chart files are packed when the image data is sealed, so their last row
is that day. Holdings and shadow shares are carried from the last packed day
and repriced through today. Trade history is unchanged.
"""

from __future__ import annotations

import csv
import json
import logging
from datetime import date
from pathlib import Path

import pandas as pd

from performance.market_data import download_closes, price_on_or_before
from performance.metrics import max_drawdown

log = logging.getLogger(__name__)


def last_trade_date(folder: Path) -> str | None:
    latest: str | None = None

    def consider(raw: object) -> None:
        nonlocal latest
        text = str(raw or "").strip()[:10]
        if len(text) == 10 and (latest is None or text > latest):
            latest = text

    trades = folder / "combined_equity_trades_usd.csv"
    if trades.is_file():
        with trades.open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                consider(row.get("settle_date") or row.get("trade_date") or row.get("date"))

    lots = folder / "performance_lots.csv"
    if lots.is_file():
        with lots.open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                consider(row.get("entry_date"))
                consider(row.get("exit_date"))
    return latest


def _day(value: object) -> date | None:
    text = str(value or "").strip()[:10]
    if len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _rows(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    frame = pd.read_csv(path)
    data = json.loads(frame.to_json(orient="records"))
    return data if isinstance(data, list) else []


def _read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def load_bundle(folder: Path) -> dict:
    shadows = _read_json(folder / "performance_shadows.json").get("benchmarks")
    positions = _read_json(folder / "performance_positions.json").get("days")
    summary = _read_json(folder / "performance_summary.json")
    summary["last_trade"] = last_trade_date(folder)
    return {
        "summary": summary,
        "series": _rows(folder / "performance_series.csv"),
        "positions": positions if isinstance(positions, list) else [],
        "shadows": shadows if isinstance(shadows, dict) else {},
    }


def _holding_book(day: dict) -> tuple[list[tuple[str, float, float]], float]:
    held: list[tuple[str, float, float]] = []
    cash = 0.0
    for item in day.get("holdings") or []:
        if not isinstance(item, dict):
            continue
        symbol = str(item.get("symbol") or "")
        if symbol == "Cash":
            cash = float(item.get("value") or 0.0)
            continue
        shares = float(item.get("shares") or 0.0)
        if shares <= 1e-8:
            continue
        held.append((symbol, shares, float(item.get("value") or 0.0)))
    return held, cash


def extend_bundle(folder: Path, today: date | None = None) -> dict:
    """Return series, positions, shadows, and summary through ``today``."""
    bundle = load_bundle(folder)
    series: list[dict] = bundle["series"]
    positions: list[dict] = bundle["positions"]
    shadows: dict = bundle["shadows"]
    summary: dict = bundle["summary"]
    if not series or not positions:
        return bundle

    anchor = _day(series[-1].get("date"))
    today = today or date.today()
    if anchor is None or anchor >= today:
        return bundle

    held, _pos_cash = _holding_book(positions[-1])
    if not held:
        return bundle
    cash = float(series[-1].get("cash") or 0.0)
    contributions = float(series[-1].get("contributions_cum") or 0.0)

    tickers = [symbol for symbol, _, _ in held]
    tickers.extend(str(name) for name in shadows)
    try:
        closes, _ymap = download_closes(tickers, anchor, today, quiet=True)
    except Exception:
        log.exception("could not load closes through %s", today.isoformat())
        return bundle
    if closes.empty:
        return bundle

    new_days = []
    for ts in closes.index:
        day = ts.date() if hasattr(ts, "date") else None
        if day is None or day <= anchor or day > today:
            continue
        if not new_days or new_days[-1] != day:
            new_days.append(day)
    if not new_days:
        return bundle

    primary = str(summary.get("benchmark") or "SPY")
    shadow_shares: dict[str, float] = {}
    for name, points in shadows.items():
        if not isinstance(points, list) or not points:
            continue
        last_val = points[-1].get("value")
        if last_val is None or name not in closes.columns:
            continue
        px = price_on_or_before(closes[name].dropna(), anchor)
        if px and px > 0:
            shadow_shares[str(name)] = float(last_val) / px

    for day in new_days:
        equity = 0.0
        marked: list[tuple[str, float, float]] = []
        for symbol, shares, prev in held:
            px = None
            if symbol in closes.columns:
                px = price_on_or_before(closes[symbol].dropna(), day)
            mv = shares * px if px is not None else prev
            equity += mv
            marked.append((symbol, shares, mv))
        held = marked

        shadow_now: dict[str, float] = {}
        for name, points in list(shadows.items()):
            if not isinstance(points, list) or not points:
                continue
            shares = shadow_shares.get(str(name))
            if shares is None or name not in closes.columns:
                value = points[-1].get("value")
            else:
                px = price_on_or_before(closes[name].dropna(), day)
                value = shares * px if px is not None else points[-1].get("value")
            if value is None:
                continue
            value_f = float(value)
            shadow_now[str(name)] = value_f
            points.append({"date": day.isoformat(), "value": round(value_f, 2)})

        primary_shadow = shadow_now.get(primary)
        if primary_shadow is None:
            primary_shadow = float(series[-1].get("shadow_wealth") or 0.0)
        wealth = equity + cash
        series.append(
            {
                "date": day.isoformat(),
                "equity_mv": round(equity, 4),
                "cash": round(cash, 4),
                "wealth": round(wealth, 4),
                "shadow_mv": round(primary_shadow, 4),
                "shadow_cash": 0.0,
                "shadow_wealth": round(primary_shadow, 4),
                "contributions_cum": round(contributions, 4),
                "wealth_minus_shadow": round(wealth - primary_shadow, 4),
            }
        )
        holdings = [
            {"symbol": symbol, "shares": round(shares, 6), "value": round(mv, 2)}
            for symbol, shares, mv in sorted(marked, key=lambda item: item[2], reverse=True)
        ]
        if cash > 1e-6:
            holdings.append({"symbol": "Cash", "shares": 0.0, "value": round(cash, 2)})
            holdings.sort(key=lambda item: item["value"], reverse=True)
        positions.append({"date": day.isoformat(), "holdings": holdings})

    last = series[-1]
    wealth = float(last["wealth"])
    portfolio = summary.setdefault("portfolio", {})
    shadow = summary.setdefault("shadow", {})
    relative = summary.setdefault("relative", {})
    portfolio["equity_mv"] = round(float(last["equity_mv"]), 2)
    portfolio["cash_from_sells"] = round(float(last["cash"]), 2)
    portfolio["wealth"] = round(wealth, 2)
    shadow["equity_mv"] = round(float(last["shadow_mv"]), 2)
    shadow["wealth"] = round(float(last["shadow_wealth"]), 2)
    relative["wealth_minus_shadow"] = round(float(last["wealth_minus_shadow"]), 2)
    wealths = [float(row["wealth"]) for row in series]
    shadow_wealth = [float(row["shadow_wealth"]) for row in series]
    portfolio["max_drawdown_wealth"] = round(max_drawdown(wealths), 6)
    shadow["max_drawdown_wealth"] = round(max_drawdown(shadow_wealth), 6)
    summary["asof"] = str(last["date"])
    compared = summary.get("benchmarks_compared")
    if isinstance(compared, list):
        for row in compared:
            if not isinstance(row, dict):
                continue
            points = shadows.get(row.get("benchmark"))
            if not isinstance(points, list) or not points or points[-1].get("value") is None:
                continue
            shadow_w = float(points[-1]["value"])
            row["your_wealth"] = round(wealth, 2)
            row["shadow_wealth"] = round(shadow_w, 2)
            row["diff"] = round(wealth - shadow_w, 2)
    return bundle
