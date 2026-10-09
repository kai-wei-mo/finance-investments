#!/usr/bin/env python3
"""
Merge equity BUY/SELL rows from heterogeneous brokerage CSV exports into one
normalized CSV denominated in USD, with quantities and per-share prices adjusted
to current share basis using Yahoo Finance split history (forward splits and
reverse splits).

Supported inputs (detected automatically by headers):
  - Robinhood monthly activity CSV
  - Wealthsimple Trade monthly transaction CSV (TFSA-*-transactions-*.csv style)

Dropped by design:
  deposits, withdrawals, ACH, transfers, dividends, DRIP buys, stock lending,
  recalls, FX-only fees, contributions, taxes not tied to a sale, etc.

SSL: install deps with `pip install -r requirements.txt` (certifi) if HTTPS
fails on your machine.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Iterable, Iterator, Literal, Optional


Side = Literal["BUY", "SELL"]

RE_WS_SYMBOL = re.compile(r"^([A-Z][A-Z0-9.]*?) - ", re.MULTILINE)
RE_WS_SHARES_BOUGHT = re.compile(r"Bought\s+([\d.]+)\s+shares", re.IGNORECASE)
RE_WS_SHARES_SOLD = re.compile(r"Sold\s+([\d.]+)\s+shares", re.IGNORECASE)
RE_WS_FX = re.compile(r"FX Rate:\s*([\d.]+)", re.IGNORECASE)
RE_WS_EXECUTED = re.compile(r"executed at (\d{4}-\d{2}-\d{2})", re.IGNORECASE)

# TSX-listed names in this repo; Yahoo uses ".TO" for Toronto.
_DEFAULT_TRY_TSX_FIRST = frozenset({"VFV", "VDY", "WCP"})


def _ssl_context() -> ssl.SSLContext:
    try:
        import certifi  # type: ignore

        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


def _parse_float_money(s: str) -> Optional[float]:
    if s is None:
        return None
    x = str(s).strip()
    if not x or x in {"—", "-", "N/A"}:
        return None
    neg = x.startswith("(") and x.endswith(")")
    x = x.replace("$", "").replace(",", "").strip()
    x = x.strip("()")
    try:
        v = float(x)
    except ValueError:
        return None
    return -abs(v) if neg else v


def _mh_to_iso(s: str) -> Optional[str]:
    s = str(s).strip()
    if not re.match(r"\d", s):
        return None
    for fmt in ("%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(s[:10], fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _iso_to_date(s: str) -> Optional[date]:
    s = (s or "").strip()
    if len(s) != 10:
        return None
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except ValueError:
        return None


@dataclass
class UnifiedTrade:
    settle_date: str  # ISO; Robinhood settle; Wealthsimple execution date
    side: Side
    symbol: str
    quantity: float
    price_usd_per_share: float
    total_usd: float


def _iter_csv_files(paths: Iterable[Path]) -> Iterator[Path]:
    for root in paths:
        if root.is_file() and root.suffix.lower() == ".csv":
            yield root.resolve()
            continue
        if root.is_dir():
            yield from sorted(root.rglob("*.csv"))


def detect_kind(first_row_keys: tuple[str, ...]) -> Optional[str]:
    keys = set(k.strip() if k else "" for k in first_row_keys)
    if {"Activity Date", "Trans Code", "Instrument"} <= keys:
        return "robinhood"
    if {"date", "transaction", "description", "amount", "currency"} <= keys:
        return "wealthsimple_statement"
    return None


def parse_robinhood(path: Path) -> list[UnifiedTrade]:
    out: list[UnifiedTrade] = []
    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames:
            return out
        for row in reader:
            code = (row.get("Trans Code") or "").strip()
            instr = (row.get("Instrument") or "").strip()
            desc_raw = row.get("Description") or ""

            if code not in {"Buy", "Sell"}:
                continue
            if not instr:
                continue
            if code == "Buy" and "dividend reinvestment" in desc_raw.lower():
                continue

            side: Side = "BUY" if code == "Buy" else "SELL"
            act = row.get("Activity Date") or ""
            stl = row.get("Settle Date") or ""

            qty_s = row.get("Quantity") or ""
            amt_s = row.get("Amount") or ""
            try:
                qty = abs(float(qty_s))
            except ValueError:
                continue
            amt = _parse_float_money(amt_s)
            if amt is None or qty == 0:
                continue

            px_s = (row.get("Price") or "").strip()
            price_usd = _parse_float_money(px_s)
            if price_usd is None:
                price_usd = abs(amt / qty)

            iso_settle = _mh_to_iso(stl) if stl.strip() else ""
            if not iso_settle:
                iso_settle = _mh_to_iso(act) or ""

            out.append(
                UnifiedTrade(
                    settle_date=iso_settle,
                    side=side,
                    symbol=instr,
                    quantity=qty,
                    price_usd_per_share=abs(price_usd),
                    total_usd=float(amt),
                )
            )
    return out


def parse_wealthsimple(
    path: Path,
    default_cad_per_usd: float,
) -> list[UnifiedTrade]:
    out: list[UnifiedTrade] = []

    def cad_to_usd(cad_amount: float, fx: Optional[float]) -> float:
        if fx is not None and fx > 0:
            return cad_amount / fx
        if default_cad_per_usd <= 0:
            raise ValueError("default-cad-per-usd must be positive")
        return cad_amount / default_cad_per_usd

    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            txn = (row.get("transaction") or "").strip().upper()
            if txn not in {"BUY", "SELL"}:
                continue
            cur = (row.get("currency") or "").strip().upper()
            if cur != "CAD":
                continue

            desc = row.get("description") or ""
            amt_raw = row.get("amount")
            try:
                cash_cad = float(str(amt_raw).strip())
            except ValueError:
                continue

            m_sym = RE_WS_SYMBOL.search(desc)
            if not m_sym:
                continue
            symbol = m_sym.group(1).strip()

            if txn == "BUY":
                m_qty = RE_WS_SHARES_BOUGHT.search(desc)
            else:
                m_qty = RE_WS_SHARES_SOLD.search(desc)
            if not m_qty:
                continue
            qty = float(m_qty.group(1))
            if qty <= 0:
                continue

            m_exec = RE_WS_EXECUTED.search(desc)
            settle_iso = (
                datetime.strptime(m_exec.group(1), "%Y-%m-%d").date().isoformat()
                if m_exec
                else (row.get("date") or "").strip()
            )
            if len(settle_iso) != 10:
                continue

            fx_m = RE_WS_FX.search(desc)
            fx = float(fx_m.group(1)) if fx_m else None

            total_usd = cad_to_usd(cash_cad, fx)
            price_usd_per_share = abs(total_usd) / qty

            out.append(
                UnifiedTrade(
                    settle_date=settle_iso,
                    side=("BUY" if txn == "BUY" else "SELL"),
                    symbol=symbol,
                    quantity=qty,
                    price_usd_per_share=price_usd_per_share,
                    total_usd=total_usd,
                )
            )
    return out


def _yahoo_symbol_candidates(broker_symbol: str) -> list[str]:
    s = broker_symbol.strip().upper()
    if s in _DEFAULT_TRY_TSX_FIRST:
        return [f"{s}.TO", s]
    return [s, f"{s}.TO"]


def _fetch_yahoo_splits_json(yahoo_symbol: str, ctx: ssl.SSLContext) -> Optional[dict]:
    url = (
        "https://query2.finance.yahoo.com/v8/finance/chart/"
        f"{urllib.parse.quote(yahoo_symbol, safe='.')}"
        "?range=max&interval=1d&events=split"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (compatible; combine_equity_trades/1.0; "
                "+https://github.com/)"
            )
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=25, context=ctx) as resp:
            return json.load(resp)
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError, OSError):
        return None


def parse_split_events(payload: dict) -> list[tuple[date, float, str]]:
    """
    Return list of (ex_date_utc, ratio, label) sorted by ex_date ascending.
    ratio = new_shares / old_shares (10 for a 10:1 forward split, 0.1 for 1:10 reverse).
    """
    out: list[tuple[date, float, str]] = []
    try:
        result = payload["chart"]["result"][0]
    except (KeyError, IndexError):
        return out
    events = result.get("events") or {}
    raw = events.get("splits")
    if not raw:
        return out
    items: list[dict]
    if isinstance(raw, dict):
        items = list(raw.values())
    elif isinstance(raw, list):
        items = raw
    else:
        return out

    for sp in items:
        if not isinstance(sp, dict):
            continue
        ts = sp.get("date")
        if ts is None:
            continue
        ex = datetime.fromtimestamp(int(ts), tz=timezone.utc).date()
        num = float(sp.get("numerator") or 1.0)
        den = float(sp.get("denominator") or 1.0)
        if den == 0:
            continue
        ratio = num / den
        # Yahoo tags some ETF corporate actions as "splits" with ratios near 1
        # (e.g. 994:1000). Skip those so we only normalize real stock/reverse splits.
        if 0.96 <= ratio <= 1.04:
            continue
        label = str(sp.get("splitRatio") or f"{num:g}:{den:g}")
        out.append((ex, ratio, label))
    out.sort(key=lambda x: x[0])
    return out


def resolve_yahoo_ticker(broker_symbol: str, ctx: ssl.SSLContext) -> tuple[str, list[tuple[date, float, str]]]:
    """
    Pick a Yahoo chart symbol and return (yahoo_ticker, splits_sorted).
    """
    last_err: Optional[str] = None
    for cand in _yahoo_symbol_candidates(broker_symbol):
        payload = _fetch_yahoo_splits_json(cand, ctx)
        if payload is None:
            last_err = cand
            continue
        splits = parse_split_events(payload)
        # Accept this candidate if chart has valid meta (even with zero splits)
        try:
            _ = payload["chart"]["result"][0]["meta"]["symbol"]
        except (KeyError, IndexError):
            last_err = cand
            continue
        return cand, splits
    print(
        f"Warning: could not load Yahoo chart for {broker_symbol!r} "
        f"(tried { _yahoo_symbol_candidates(broker_symbol) }); split adjustment skipped.",
        file=sys.stderr,
    )
    return broker_symbol, []


def cumulative_split_factor_after_trade(
    splits: list[tuple[date, float, str]], trade_settle: date
) -> float:
    """Product of split ratios for every split strictly after trade_settle."""
    f = 1.0
    for ex_d, ratio, _ in splits:
        if ex_d > trade_settle:
            f *= ratio
    return f


def apply_split_normalization(
    trades: list[UnifiedTrade],
    ctx: ssl.SSLContext,
    *,
    quiet: bool,
) -> list[UnifiedTrade]:
    symbols = sorted({t.symbol for t in trades})
    split_cache: dict[str, tuple[str, list[tuple[date, float, str]]]] = {}
    for sym in symbols:
        ysym, spl = resolve_yahoo_ticker(sym, ctx)
        split_cache[sym] = (ysym, spl)
        if not quiet and spl:
            parts = [f"{d.isoformat()} {lab}" for d, _, lab in spl]
            print(
                f"Splits for {sym} (Yahoo {ysym}): " + "; ".join(parts),
                file=sys.stderr,
            )

    adjusted: list[UnifiedTrade] = []
    for t in trades:
        ysym, splits = split_cache[t.symbol]
        td = _iso_to_date(t.settle_date)
        if td is None or not splits:
            adjusted.append(t)
            continue
        factor = cumulative_split_factor_after_trade(splits, td)
        if factor == 1.0:
            adjusted.append(t)
            continue
        q_adj = t.quantity * factor
        if q_adj <= 0:
            adjusted.append(t)
            continue
        # Keep economic total_usd; derive price so qty * price matches |total| magnitude.
        mag = abs(t.total_usd)
        p_adj = mag / q_adj if mag > 0 else t.price_usd_per_share / factor
        sign = -1.0 if t.total_usd < 0 else 1.0
        total_adj = sign * mag
        adjusted.append(
            UnifiedTrade(
                settle_date=t.settle_date,
                side=t.side,
                symbol=t.symbol,
                quantity=q_adj,
                price_usd_per_share=p_adj,
                total_usd=total_adj,
            )
        )
    return adjusted


def unify_root(
    search_roots: list[Path],
    default_cad_per_usd: float,
) -> list[UnifiedTrade]:
    all_trades: list[UnifiedTrade] = []
    for csv_path in _iter_csv_files(search_roots):
        try:
            with csv_path.open(newline="", encoding="utf-8-sig") as f:
                reader = csv.DictReader(f)
                names = tuple(reader.fieldnames or ())
                kind = detect_kind(names)
        except OSError:
            continue

        if kind is None:
            continue

        if kind == "robinhood":
            all_trades.extend(parse_robinhood(csv_path))
        elif kind == "wealthsimple_statement":
            all_trades.extend(parse_wealthsimple(csv_path, default_cad_per_usd))

    all_trades.sort(key=lambda t: (t.settle_date, t.symbol, t.side))
    return all_trades


def write_output(path: Path, trades: list[UnifiedTrade]) -> None:
    fieldnames = [
        "settle_date",
        "side",
        "symbol",
        "quantity",
        "price_usd_per_share",
        "total_usd",
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        for t in trades:
            w.writerow(
                {
                    "settle_date": t.settle_date,
                    "side": t.side,
                    "symbol": t.symbol,
                    "quantity": f"{t.quantity:.10g}",
                    "price_usd_per_share": f"{t.price_usd_per_share:.6f}",
                    "total_usd": f"{t.total_usd:.2f}",
                }
            )


def main() -> None:
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(
        description="Combine brokerage CSVs into one USD equity trade log, split-adjusted."
    )
    ap.add_argument(
        "inputs",
        nargs="*",
        type=Path,
        default=[here],
        help="Files or directories to scan (default: directory of this script).",
    )
    ap.add_argument(
        "-o",
        "--output",
        type=Path,
        default=here / "combined_equity_trades_usd.csv",
        help="Output CSV path.",
    )
    ap.add_argument(
        "--default-cad-per-usd",
        type=float,
        default=1.36,
        help="CAD per 1 USD when Wealthsimple has no embedded FX Rate. Default: %(default)s",
    )
    ap.add_argument(
        "--no-splits",
        action="store_true",
        help="Skip Yahoo split lookup and leave quantities as in the source files.",
    )
    ap.add_argument(
        "-q",
        "--quiet",
        action="store_true",
        help="Suppress stderr split summary lines.",
    )
    args = ap.parse_args()

    trades = unify_root(args.inputs, args.default_cad_per_usd)
    if not args.no_splits:
        trades = apply_split_normalization(trades, _ssl_context(), quiet=args.quiet)
    write_output(args.output, trades)
    print(f"Wrote {len(trades)} rows to {args.output}")


if __name__ == "__main__":
    main()
