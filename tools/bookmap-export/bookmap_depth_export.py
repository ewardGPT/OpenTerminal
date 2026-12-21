#!/usr/bin/env python3
"""Bookmap add-on that exports depth, trades and MBO as normalized JSONL.

The add-on talks to Bookmap through the official ``bookmap`` Python package
(https://github.com/BookmapAPI/python-api).  Every event is normalized to the
DepthEvent contract consumed by OpenTerminal's depth heatmap widget:

    {"type": "snapshot", "symbol": "ES", "ts": 1700000000000,
     "bids": [[5000.0, 12], [4999.75, 8]],
     "asks": [[5000.25, 10], [5000.5, 5]]}
    {"type": "update", "symbol": "ES", "ts": 1700000000001,
     "side": "bid", "price": 5000.0, "size": 12}
    {"type": "trade", "symbol": "ES", "ts": 1700000000002,
     "price": 5000.25, "size": 3, "aggressor": "buy"}

Output goes to stdout, a file, or a TCP socket (see ``--output``).

Bookmap sends the initial order-book snapshot as a burst of ordinary depth or
MBO events and the Python API does not mark where that burst ends.  The
normalizer therefore buffers book events after subscribing and emits one
snapshot once the book has been quiet for ``--settle-ms`` (default 1500 ms).
Trades received during that window are queued and flushed right after the
snapshot, so no event is lost.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_SETTLE_MS = 1500
DEFAULT_OUTPUT = "stdout"
DEFAULT_BOOK_SOURCE = "auto"
DEFAULT_TRADE_PRICE_MODE = "level"

_SIDES = {True: "bid", False: "ask"}


def now_ms() -> int:
    """Current wall-clock time in epoch milliseconds."""
    return int(time.time() * 1000)


def _clean_size(value: float) -> Any:
    """Round float noise away; emit ints for whole sizes."""
    value = round(float(value), 10)
    if value.is_integer():
        return int(value)
    return value


def _clean_price(value: float) -> float:
    return round(float(value), 10)


@dataclass
class _InstrumentState:
    alias: str
    pips: float
    size_multiplier: float
    source: str
    trade_price_mode: str
    bids: Dict[int, int] = field(default_factory=dict)
    asks: Dict[int, int] = field(default_factory=dict)
    # MBO: order id -> (is_bid, price level, size level)
    orders: Dict[str, Tuple[bool, int, int]] = field(default_factory=dict)
    warming: bool = True
    last_book_ms: int = 0
    pending_trades: List[dict] = field(default_factory=list)

    def price(self, price_level: float) -> float:
        return _clean_price(price_level * self.pips)

    def size(self, size_level: int) -> Any:
        return _clean_size(size_level / self.size_multiplier)


class Normalizer:
    """Converts raw Bookmap callbacks into DepthEvent dicts.

    Pure Python: no Bookmap runtime is needed, which is what the unit tests
    exercise.  All methods return a list of events ready for JSON
    serialization.  ``ts_ms`` is optional and defaults to the current clock;
    tests pass it explicitly.
    """

    def __init__(self, settle_ms: int = DEFAULT_SETTLE_MS,
                 trade_price_mode: str = DEFAULT_TRADE_PRICE_MODE) -> None:
        if trade_price_mode not in ("level", "raw"):
            raise ValueError("trade_price_mode must be 'level' or 'raw'")
        self.settle_ms = settle_ms
        self.trade_price_mode = trade_price_mode
        self._instruments: Dict[str, _InstrumentState] = {}

    # -- lifecycle ---------------------------------------------------------
    def instrument(self, alias: str, pips: float, size_multiplier: float,
                   source: str = "auto", ts_ms: Optional[int] = None) -> List[dict]:
        """Start (or restart) tracking one Bookmap instrument.

        ``source`` is ``"depth"``, ``"mbo"`` or ``"auto"``.  With ``"auto"``
        the first book event received decides which feed feeds the book, so
        subscribing to both feeds cannot double count.
        """
        if source not in ("depth", "mbo", "auto"):
            raise ValueError("source must be 'depth', 'mbo' or 'auto'")
        ts = now_ms() if ts_ms is None else ts_ms
        self._instruments[alias] = _InstrumentState(
            alias=alias,
            pips=pips if pips and pips > 0 else 1.0,
            size_multiplier=size_multiplier if size_multiplier and size_multiplier > 0 else 1.0,
            source=source,
            trade_price_mode=self.trade_price_mode,
            last_book_ms=ts,
        )
        return []

    def remove_instrument(self, alias: str) -> List[dict]:
        self._instruments.pop(alias, None)
        return []

    # -- book feeds --------------------------------------------------------
    def depth(self, alias: str, is_bid: bool, price_level: int,
              size_level: int, ts_ms: Optional[int] = None) -> List[dict]:
        state = self._instruments.get(alias)
        if state is None:
            return []
        if state.source == "auto":
            state.source = "depth"
        if state.source != "depth":
            return []
        ts = now_ms() if ts_ms is None else ts_ms
        state.last_book_ms = ts

        levels = state.bids if is_bid else state.asks
        old = levels.get(price_level, 0)
        if size_level:
            levels[price_level] = size_level
        else:
            levels.pop(price_level, None)

        if state.warming or old == size_level:
            return []
        return [self._update(state, is_bid, price_level, size_level, ts)]

    def mbo(self, alias: str, event_type: str, order_id: str,
            price_level: int, size_level: int,
            ts_ms: Optional[int] = None) -> List[dict]:
        state = self._instruments.get(alias)
        if state is None:
            return []
        if state.source == "auto":
            state.source = "mbo"
        if state.source != "mbo":
            return []
        ts = now_ms() if ts_ms is None else ts_ms
        state.last_book_ms = ts

        touched: Dict[Tuple[bool, int], None] = {}

        def touch(is_bid: bool, price: int) -> None:
            touched[(is_bid, price)] = None

        def add(is_bid: bool, price: int, size: int) -> None:
            levels = state.bids if is_bid else state.asks
            levels[price] = levels.get(price, 0) + size

        def remove(is_bid: bool, price: int, size: int) -> None:
            levels = state.bids if is_bid else state.asks
            remaining = levels.get(price, 0) - size
            if remaining > 0:
                levels[price] = remaining
            else:
                levels.pop(price, None)

        def drop(order: Tuple[bool, int, int]) -> None:
            is_bid, price, size = order
            touch(is_bid, price)
            remove(is_bid, price, size)

        if event_type in ("BID_NEW", "ASK_NEW"):
            is_bid = event_type == "BID_NEW"
            existing = state.orders.get(order_id)
            if existing is not None:
                drop(existing)
            if size_level > 0:
                state.orders[order_id] = (is_bid, price_level, size_level)
                touch(is_bid, price_level)
                add(is_bid, price_level, size_level)
        elif event_type == "REPLACE":
            existing = state.orders.get(order_id)
            if existing is None:
                # We never saw this order (e.g. attached mid-stream).
                return []
            drop(existing)
            if size_level > 0:
                is_bid = existing[0]
                state.orders[order_id] = (is_bid, price_level, size_level)
                touch(is_bid, price_level)
                add(is_bid, price_level, size_level)
            else:
                del state.orders[order_id]
        elif event_type == "CANCEL":
            existing = state.orders.get(order_id)
            if existing is None:
                return []
            drop(existing)
            del state.orders[order_id]
        else:
            raise ValueError("unknown MBO event type: %r" % (event_type,))

        if state.warming:
            return []
        events = []
        for is_bid, price in touched:
            levels = state.bids if is_bid else state.asks
            events.append(self._update(state, is_bid, price, levels.get(price, 0), ts))
        return events

    # -- trades ------------------------------------------------------------
    def trade(self, alias: str, price: float, size_level: int,
              is_bid_aggressor: bool, ts_ms: Optional[int] = None) -> List[dict]:
        state = self._instruments.get(alias)
        if state is None:
            return []
        ts = now_ms() if ts_ms is None else ts_ms
        # The Python API README documents trade price as a price level
        # (multiply by pips).  Some feeds appear to hand over a real price
        # already, hence the configurable "raw" mode.
        normalized_price = state.price(price) if state.trade_price_mode == "level" else _clean_price(price)
        event = {
            "type": "trade",
            "symbol": alias,
            "ts": ts,
            "price": normalized_price,
            "size": state.size(size_level),
            "aggressor": "buy" if is_bid_aggressor else "sell",
        }
        if state.warming:
            state.pending_trades.append(event)
            return []
        return [event]

    # -- timer -------------------------------------------------------------
    def tick(self, ts_ms: Optional[int] = None) -> List[dict]:
        """Close warm-up windows whose snapshot burst has gone quiet."""
        now = now_ms() if ts_ms is None else ts_ms
        events: List[dict] = []
        for state in self._instruments.values():
            if state.warming and now - state.last_book_ms >= self.settle_ms:
                state.warming = False
                events.append(self._snapshot(state, now))
                events.extend(state.pending_trades)
                state.pending_trades.clear()
        return events

    # -- helpers -----------------------------------------------------------
    def _snapshot(self, state: _InstrumentState, ts: int) -> dict:
        return {
            "type": "snapshot",
            "symbol": state.alias,
            "ts": ts,
            "bids": [[state.price(price), state.size(size)]
                     for price, size in sorted(state.bids.items(), reverse=True)],
            "asks": [[state.price(price), state.size(size)]
                     for price, size in sorted(state.asks.items())],
        }

    def _update(self, state: _InstrumentState, is_bid: bool, price_level: int,
                size_level: int, ts: int) -> dict:
        return {
            "type": "update",
            "symbol": state.alias,
            "ts": ts,
            "side": _SIDES[is_bid],
            "price": state.price(price_level),
            "size": state.size(size_level),
        }


class JsonlSink:
    """Writes one compact JSON object per line to stdout, a file or TCP.

    Targets: ``stdout`` / ``-``, ``file:/path`` (or a bare path), and
    ``tcp:host:port``.  Files are truncated when the add-on starts.
    """

    def __init__(self, target: str) -> None:
        self._lock = threading.Lock()
        self._mode, self._value = self._parse(target)
        self._file = None
        self._socket: Optional[socket.socket] = None
        if self._mode == "file":
            self._file = open(self._value, "w", encoding="utf-8")
        elif self._mode == "tcp":
            self._connect()

    @staticmethod
    def _parse(target: str) -> Tuple[str, Any]:
        if target in ("stdout", "-"):
            return "stdout", None
        if target.startswith("tcp:"):
            host, _, port = target[4:].rpartition(":")
            if not host or not port:
                raise ValueError("TCP target must be tcp:host:port, got %r" % target)
            return "tcp", (host.strip("[]"), int(port))
        if target.startswith("file:"):
            return "file", target[5:]
        return "file", target

    def _connect(self) -> None:
        host, port = self._value
        self._socket = socket.create_connection((host, port), timeout=5)
        self._socket.settimeout(None)

    def write(self, event: dict) -> None:
        line = json.dumps(event, separators=(",", ":"), ensure_ascii=False) + "\n"
        with self._lock:
            if self._mode == "stdout":
                sys.stdout.write(line)
                sys.stdout.flush()
            elif self._mode == "file":
                self._file.write(line)
                self._file.flush()
            else:
                data = line.encode("utf-8")
                try:
                    self._socket.sendall(data)
                except OSError:
                    # The consumer restarted: reconnect once for this line.
                    self._connect()
                    self._socket.sendall(data)

    def close(self) -> None:
        with self._lock:
            if self._file is not None:
                self._file.close()
                self._file = None
            if self._socket is not None:
                self._socket.close()
                self._socket = None


def resolve_book_source(requested: str, supported_features: Dict[str, Any]) -> str:
    """Pick the book feed to subscribe to for one instrument."""
    if requested in ("depth", "mbo"):
        return requested
    if supported_features.get("mbo"):
        return "mbo"
    return "depth"


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Export Bookmap depth, trades and MBO as normalized JSONL.")
    parser.add_argument(
        "port", nargs="?", type=int,
        help="Bookmap RPC port (Bookmap passes it as the first argument)")
    parser.add_argument(
        "--output", default=os.environ.get("BOOKMAP_EXPORT_OUTPUT", DEFAULT_OUTPUT),
        help="stdout, file:/path, tcp:host:port (default: %(default)s)")
    parser.add_argument(
        "--settle-ms", type=int,
        default=int(os.environ.get("BOOKMAP_EXPORT_SETTLE_MS", DEFAULT_SETTLE_MS)),
        help="quiet time that ends the initial snapshot burst (default: %(default)s)")
    parser.add_argument(
        "--book-source", choices=("auto", "depth", "mbo"),
        default=os.environ.get("BOOKMAP_EXPORT_BOOK_SOURCE", DEFAULT_BOOK_SOURCE),
        help="which book feed to consume (default: %(default)s)")
    parser.add_argument(
        "--trade-price-mode", choices=("level", "raw"),
        default=os.environ.get("BOOKMAP_EXPORT_TRADE_PRICE_MODE", DEFAULT_TRADE_PRICE_MODE),
        help="'level' multiplies trade price by pips per the Python API docs; "
             "'raw' passes it through (default: %(default)s)")
    return parser.parse_args(argv)


def run_addon(args: argparse.Namespace) -> None:
    import bookmap as bm  # imported lazily so the normalizer stays pure Python

    normalizer = Normalizer(settle_ms=args.settle_ms,
                            trade_price_mode=args.trade_price_mode)
    sink = JsonlSink(args.output)
    lock = threading.RLock()

    def emit(events: List[dict]) -> None:
        for event in events:
            sink.write(event)

    def on_subscribe_instrument(addon: Any, alias: str, full_name: str,
                                is_crypto: bool, pips: float,
                                size_multiplier: float,
                                instrument_multiplier: float,
                                supported_features: Dict[str, Any]) -> None:
        source = resolve_book_source(args.book_source, supported_features or {})
        with lock:
            emit(normalizer.instrument(alias, pips, size_multiplier, source=source))
        bm.subscribe_to_trades(addon, alias, 1)
        if source == "mbo":
            bm.subscribe_to_mbo(addon, alias, 2)
        else:
            bm.subscribe_to_depth(addon, alias, 2)

    def on_unsubscribe_instrument(addon: Any, alias: str) -> None:
        with lock:
            emit(normalizer.remove_instrument(alias))

    def on_depth(addon: Any, alias: str, is_bid: bool, price: int, size: int) -> None:
        with lock:
            emit(normalizer.depth(alias, is_bid, price, size))

    def on_mbo(addon: Any, alias: str, event_type: str, order_id: str,
               price: int, size: int) -> None:
        with lock:
            emit(normalizer.mbo(alias, event_type, order_id, price, size))

    def on_trade(addon: Any, alias: str, price: float, size: int, is_otc: bool,
                 is_bid: bool, is_execution_start: bool, is_execution_end: bool,
                 aggressor_order_id: str, passive_order_id: str) -> None:
        with lock:
            emit(normalizer.trade(alias, price, size, is_bid))

    stop = threading.Event()

    def timer_loop() -> None:
        while not stop.wait(0.1):
            with lock:
                emit(normalizer.tick())

    threading.Thread(target=timer_loop, name="bookmap-export-timer",
                     daemon=True).start()

    addon = bm.create_addon()
    bm.add_depth_handler(addon, on_depth)
    bm.add_mbo_handler(addon, on_mbo)
    bm.add_trades_handler(addon, on_trade)
    bm.start_addon(addon, on_subscribe_instrument, on_unsubscribe_instrument)
    try:
        bm.wait_until_addon_is_turned_off(addon)
    finally:
        stop.set()
        with lock:
            sink.close()


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    port = args.port
    if port is None:
        env_port = os.environ.get("BOOKMAP_PORT")
        port = int(env_port) if env_port else None
    if port is None:
        print("error: Bookmap RPC port missing; pass it as the first argument",
              file=sys.stderr)
        return 2
    # bookmap.create_addon() reads the port from sys.argv[1].
    sys.argv = [sys.argv[0], str(port)]
    run_addon(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
