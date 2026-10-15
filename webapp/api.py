from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

_REPO = Path(__file__).resolve().parent.parent
_log = logging.getLogger(__name__)
_VIEW_TTL = 30 * 60
_view_lock = threading.Lock()
_view_cache: dict[str, tuple[float, dict]] = {}
_SLUG = re.compile(r"^_?[a-z0-9]+(?:-[a-z0-9]+)*$")
_HIDDEN_PORTFOLIOS = frozenset({"karina", "nancy-pelosi", "inverse-cramer"})
_ICON_NAMES = ("icon.svg", "icon.png", "icon.jpg", "icon.jpeg", "icon.webp")


def _data_dir() -> Path:
    raw = os.environ.get("FINANCES_INVESTMENTS_DATA_DIR", "").strip()
    if raw:
        return Path(raw)
    return _REPO / "performance_out"


def _statements_dir() -> Path:
    raw = os.environ.get("FINANCES_STATEMENTS_DIR", "").strip()
    if raw:
        return Path(raw)
    return _REPO / "statements"


DATA_DIR = _data_dir()

app = FastAPI(title="Investment Performance")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _title(slug: str) -> str:
    return " ".join(part.capitalize() for part in slug.split("-"))


def _read_meta(folder: Path) -> dict:
    path = folder / "portfolio.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def _icon_file(folder: Path) -> Path | None:
    for name in _ICON_NAMES:
        path = folder / name
        if path.is_file():
            return path
    return None


def _ready(portfolio_id: str) -> bool:
    return (DATA_DIR / portfolio_id / "performance_summary.json").is_file()


def _list_portfolios() -> list[dict]:
    root = _statements_dir()
    if not root.is_dir():
        return []
    found: list[dict] = []
    for path in sorted(root.iterdir(), key=lambda item: item.name):
        if not path.is_dir() or not _SLUG.match(path.name) or path.name in _HIDDEN_PORTFOLIOS:
            continue
        meta = _read_meta(path)
        name = meta.get("name")
        icon = _icon_file(path)
        found.append(
            {
                "id": path.name,
                "name": name.strip() if isinstance(name, str) and name.strip() else _title(path.name),
                "icon": (
                    f"/api/portfolios/{path.name}/icon?v={int(icon.stat().st_mtime)}"
                    if icon
                    else None
                ),
                "ready": _ready(path.name),
            }
        )
    return found


def _public_portfolio(item: dict) -> dict:
    return {key: item[key] for key in ("id", "name", "icon", "ready")}


def _require_portfolio(portfolio: str | None) -> str:
    items = _list_portfolios()
    if not items:
        raise HTTPException(status_code=404, detail="no portfolios")
    if portfolio is None:
        return items[0]["id"]
    if not _SLUG.match(portfolio):
        raise HTTPException(status_code=404, detail="unknown portfolio")
    known = {item["id"] for item in items}
    if portfolio not in known:
        raise HTTPException(status_code=404, detail="unknown portfolio")
    return portfolio


def _portfolio_data(portfolio_id: str) -> Path:
    return DATA_DIR / portfolio_id


def _portfolio_view(portfolio_id: str) -> dict:
    """Sealed outputs, with the chart repriced through the latest close."""
    now = time.time()
    cached = _view_cache.get(portfolio_id)
    if cached and now - cached[0] < _VIEW_TTL:
        return cached[1]
    with _view_lock:
        cached = _view_cache.get(portfolio_id)
        if cached and time.time() - cached[0] < _VIEW_TTL:
            return cached[1]
        from performance.extend import extend_bundle, load_bundle

        folder = _portfolio_data(portfolio_id)
        try:
            view = extend_bundle(folder)
        except Exception:
            _log.exception("chart extend failed for %s", portfolio_id)
            view = load_bundle(folder)
        _view_cache[portfolio_id] = (time.time(), view)
        return view


def _image_version() -> str | None:
    raw = os.environ.get("APP_VERSION", "").strip()
    if not raw:
        return None
    body = raw[1:] if raw[:1] in {"v", "V"} else raw
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?", body):
        return None
    return f"v{body}"


@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.get("/api/version")
def api_version():
    return {"version": _image_version()}


@app.get("/api/portfolios")
def api_portfolios():
    return {"portfolios": [_public_portfolio(item) for item in _list_portfolios()]}


@app.get("/api/portfolios/{portfolio_id}/icon")
def api_portfolio_icon(portfolio_id: str):
    if not _SLUG.match(portfolio_id) or portfolio_id in _HIDDEN_PORTFOLIOS:
        raise HTTPException(status_code=404, detail="unknown portfolio")
    root = _statements_dir().resolve()
    folder = (root / portfolio_id).resolve()
    if not folder.is_relative_to(root) or not folder.is_dir():
        raise HTTPException(status_code=404, detail="unknown portfolio")
    icon = _icon_file(folder)
    if icon is None:
        raise HTTPException(status_code=404, detail="no icon")
    resolved = icon.resolve()
    if not resolved.is_relative_to(root):
        raise HTTPException(status_code=404, detail="no icon")
    return FileResponse(resolved)


@app.get("/api/summary")
def api_summary(portfolio: str | None = None):
    portfolio_id = _require_portfolio(portfolio)
    summary = _portfolio_view(portfolio_id).get("summary") or {}
    if not summary and not (_portfolio_data(portfolio_id) / "performance_summary.json").is_file():
        return {}
    return summary


def _csv_rows(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    df = pd.read_csv(path)
    return json.loads(df.to_json(orient="records"))


@app.get("/api/series")
def api_series(portfolio: str | None = None):
    portfolio_id = _require_portfolio(portfolio)
    return {"rows": _portfolio_view(portfolio_id).get("series") or []}


@app.get("/api/shadows")
def api_shadows(portfolio: str | None = None):
    portfolio_id = _require_portfolio(portfolio)
    benches = _portfolio_view(portfolio_id).get("shadows")
    return {"benchmarks": benches if isinstance(benches, dict) else {}}


@app.get("/api/lots")
def api_lots(portfolio: str | None = None):
    portfolio_id = _require_portfolio(portfolio)
    return {"rows": _csv_rows(_portfolio_data(portfolio_id) / "performance_lots.csv")}


@app.get("/api/positions")
def api_positions(portfolio: str | None = None):
    portfolio_id = _require_portfolio(portfolio)
    days = _portfolio_view(portfolio_id).get("positions")
    return {"days": days if isinstance(days, list) else []}


_CHART_SPANS = {
    "1d": ("1d", "5m"),
    "1w": ("5d", "1h"),
    "1m": ("1mo", "1d"),
    "3m": ("3mo", "1d"),
    "6m": ("6mo", "1d"),
    "ytd": ("ytd", "1d"),
    "1y": ("1y", "1d"),
    "all": ("max", "1d"),
}
_SYMBOL = re.compile(r"^[A-Z0-9][A-Z0-9.\-^=]{0,14}$")
_chart_cache: dict[tuple[str, str], tuple[float, dict]] = {}


def _stamp(ts: object) -> str:
    if isinstance(ts, datetime):
        naive = ts.replace(tzinfo=None) if ts.tzinfo is not None else ts
        if naive.hour or naive.minute:
            return naive.strftime("%Y-%m-%dT%H:%M")
        return naive.strftime("%Y-%m-%d")
    text = str(ts)
    if " " in text and ":" in text:
        return text[:16].replace(" ", "T")
    return text[:10]


def _download_chart(ysym: str, period: str, interval: str) -> list[dict]:
    import yfinance as yf
    from performance.market_data import extract_close

    hist = yf.download(
        tickers=ysym,
        period=period,
        interval=interval,
        auto_adjust=True,
        progress=False,
        threads=False,
    )
    if isinstance(getattr(hist, "columns", None), pd.MultiIndex):
        hist = hist.copy()
        hist.columns = hist.columns.get_level_values(0)
    close = extract_close(hist)
    rows: list[dict] = []
    for ts, value in close.items():
        rows.append({"t": _stamp(ts), "close": round(float(value), 4)})
    return rows


@app.get("/api/chart")
def api_chart(symbol: str, span: str = "1y"):
    raw = symbol.strip().upper()
    if not _SYMBOL.match(raw):
        raise HTTPException(status_code=400, detail="bad symbol")
    key = span if span in _CHART_SPANS else "1y"
    cached = _chart_cache.get((raw, key))
    now = time.time()
    if cached and now - cached[0] < 600:
        return cached[1]
    from performance.market_data import resolve_yahoo_ticker

    ysym = resolve_yahoo_ticker(raw)
    period, interval = _CHART_SPANS[key]
    try:
        rows = _download_chart(ysym, period, interval)
        if not rows and key == "1d":
            rows = _download_chart(ysym, "5d", "1d")
    except Exception:
        raise HTTPException(status_code=502, detail="quote failed") from None
    if not rows:
        raise HTTPException(status_code=404, detail="no prices")
    body = {"symbol": raw, "yahoo": ysym, "span": key, "rows": rows}
    _chart_cache[(raw, key)] = (now, body)
    return body


_static = os.environ.get("FINANCES_STATIC_DIR", "").strip()
if _static and Path(_static).is_dir():
    app.mount("/", StaticFiles(directory=_static, html=True), name="spa")
