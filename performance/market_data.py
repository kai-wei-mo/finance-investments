"""
Yahoo Finance daily closes in USD.

Trades from combine_equity_trades.py are split-adjusted to *current* share basis.
We therefore download auto-adjusted closes (also current basis) so qty * price
stays consistent. Do not mix unadjusted closes with split-adjusted quantities.

Delisted names often have no Yahoo quote (TIO is gone entirely). In that case
we fall back to prices from the trade log so the rest of the pipeline still
runs.
"""

from __future__ import annotations

import io
import logging
import warnings
from contextlib import redirect_stderr
from datetime import date, timedelta
from typing import Any, Iterable

import pandas as pd
import yfinance as yf

logging.getLogger("yfinance").setLevel(logging.CRITICAL)

# Match combine_equity_trades.py Yahoo resolution for TSX names.
_TSX_FIRST = frozenset({"VFV", "VDY", "WCP"})

# Last close older than this vs `end` → treat as delisted / stale.
_STALE_DAYS = 14


def yahoo_candidates(broker_symbol: str) -> list[str]:
    s = broker_symbol.strip().upper()
    if s in _TSX_FIRST:
        return [f"{s}.TO", s]
    return [s, f"{s}.TO"]


def _yf_download(**kwargs: Any) -> pd.DataFrame:
    kwargs.setdefault("progress", False)
    kwargs.setdefault("auto_adjust", True)
    kwargs.setdefault("threads", False)
    buf = io.StringIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        with redirect_stderr(buf):
            try:
                return yf.download(**kwargs)
            except TypeError:
                kwargs.pop("threads", None)
                return yf.download(**kwargs)


def extract_close(hist: pd.DataFrame) -> pd.Series:
    if hist is None or hist.empty:
        return pd.Series(dtype=float)
    if "Close" not in hist.columns:
        return pd.Series(dtype=float)
    cl = hist["Close"]
    if isinstance(cl, pd.DataFrame):
        cl = cl.iloc[:, 0]
    s = cl.astype(float).copy()
    if isinstance(s.index, pd.DatetimeIndex) and s.index.tz is not None:
        s.index = s.index.tz_localize(None)
    s.index = pd.DatetimeIndex(s.index).normalize()
    s = s.dropna()
    return s


def _history(ysym: str, start: date, end: date) -> pd.Series:
    end_excl = end + timedelta(days=1)
    close = extract_close(
        _yf_download(
            tickers=ysym,
            start=start.isoformat(),
            end=end_excl.isoformat(),
        )
    )
    if close.notna().any():
        return close
    # Delisted names sometimes only answer period=max.
    close = extract_close(_yf_download(tickers=ysym, period="max"))
    if close.empty:
        return close
    lo, hi = pd.Timestamp(start), pd.Timestamp(end)
    clipped = close[(close.index >= lo) & (close.index <= hi)]
    if clipped.notna().any():
        return clipped
    return close[close.index <= hi]


def resolve_yahoo_ticker(
    symbol: str,
    start: date | None = None,
    end: date | None = None,
) -> str:
    start = start or date(2000, 1, 1)
    end = end or date.today()
    for cand in yahoo_candidates(symbol):
        close = _history(cand, start, end)
        if close.notna().any():
            return cand
    return yahoo_candidates(symbol)[0]


def price_on_or_before(closes: pd.Series, d: date) -> float | None:
    """Last available adjusted close on or before d."""
    if closes.empty:
        return None
    ts = pd.Timestamp(d)
    sub = closes[closes.index <= ts]
    if sub.empty or pd.isna(sub.iloc[-1]):
        return None
    return float(sub.iloc[-1])


def price_on_or_after(closes: pd.Series, d: date) -> float | None:
    if closes.empty:
        return None
    ts = pd.Timestamp(d)
    sub = closes[closes.index >= ts]
    if sub.empty or pd.isna(sub.iloc[0]):
        return None
    return float(sub.iloc[0])


def trading_days_ahead(closes: pd.Series, d: date, n: int) -> date | None:
    """nth trading day at or after d in the close index (0 = first on/after d)."""
    if closes.empty or n < 0:
        return None
    ts = pd.Timestamp(d)
    idx = closes.index[closes.index >= ts]
    if len(idx) <= n:
        return None
    return idx[n].date()


def _closes_from_trades(trades: Iterable[Any], symbol: str) -> pd.Series:
    pts: dict[pd.Timestamp, float] = {}
    for t in trades:
        if str(getattr(t, "symbol", "")).strip().upper() != symbol:
            continue
        settle = getattr(t, "settle", None)
        px = getattr(t, "price_usd", None)
        if settle is None or px is None:
            continue
        pts[pd.Timestamp(settle)] = float(px)
    if not pts:
        return pd.Series(dtype=float, name=symbol)
    s = pd.Series(pts, dtype=float).sort_index()
    s = s[~s.index.duplicated(keep="last")]
    return s.rename(symbol)


def download_closes(
    symbols: Iterable[str],
    start: date,
    end: date,
    *,
    quiet: bool = False,
    trades: Iterable[Any] | None = None,
) -> tuple[pd.DataFrame, dict[str, str]]:
    """
    Rows = trading dates, columns = broker symbols, values = USD close
    (CAD .TO names converted via CAD=X). Uses auto_adjust=True.

    Symbols with no Yahoo history (delisted) get a sparse series from trade
    prices when ``trades`` is provided.
    """
    symbols = sorted({s.strip().upper() for s in symbols})
    end_excl = end + timedelta(days=1)
    start_s, end_s = start.isoformat(), end_excl.isoformat()

    fx_hist = _yf_download(tickers="CAD=X", start=start_s, end=end_s)
    cad_per_usd = extract_close(fx_hist).rename("cad_per_usd")
    if cad_per_usd.empty and not quiet:
        print("Warning: could not load CAD=X; TSX rows may be wrong.")

    ymap = {s: resolve_yahoo_ticker(s, start, end) for s in symbols}
    series_list: list[pd.Series] = []

    for broker_sym, ysym in ymap.items():
        close = _history(ysym, start, end)
        if close.empty or not close.notna().any():
            synth = _closes_from_trades(trades or [], broker_sym)
            if not synth.empty:
                if not quiet:
                    print(
                        f"Warning: no Yahoo history for {broker_sym} "
                        f"(tried {yahoo_candidates(broker_sym)}; likely delisted). "
                        "Using trade prices as marks."
                    )
                series_list.append(synth)
                ymap[broker_sym] = f"{ysym} (delisted; trade prices)"
                continue
            if not quiet:
                print(
                    f"Warning: no price history for {broker_sym} (Yahoo {ysym}); "
                    "treating as missing."
                )
            series_list.append(pd.Series(dtype=float, name=broker_sym))
            continue
        last = close.dropna().index.max()
        if last is not None and (end - last.date()).days > _STALE_DAYS and not quiet:
            print(
                f"Warning: {broker_sym} last Yahoo close {last.date().isoformat()} "
                f"(stale vs {end.isoformat()}); treating as delisted and holding "
                "the last close for later marks."
            )
        if ysym.endswith(".TO") and not cad_per_usd.empty:
            fx = cad_per_usd.reindex(close.index).ffill()
            close = (close / fx).astype(float)
        close = close.rename(broker_sym)
        series_list.append(close)

    if not series_list:
        return pd.DataFrame(), ymap

    df = pd.concat(series_list, axis=1).sort_index().ffill()
    return df, ymap
