#!/usr/bin/env python3
"""Unit tests for the Bookmap DepthEvent normalizer.

Pure Python, no Bookmap runtime required:

    python3 test_normalizer.py
"""

import unittest

from bookmap_depth_export import Normalizer

PIPS = 0.25
SIZE_MULTIPLIER = 4.0


def snapshot(bids, asks, symbol="ES", ts=0):
    return {"type": "snapshot", "symbol": symbol, "ts": ts,
            "bids": bids, "asks": asks}


def update(side, price, size, ts=0, symbol="ES"):
    return {"type": "update", "symbol": symbol, "ts": ts,
            "side": side, "price": price, "size": size}


class DepthNormalizerTest(unittest.TestCase):
    def setUp(self):
        self.n = Normalizer(settle_ms=1000)
        self.n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="depth", ts_ms=0)

    def test_snapshot_after_settle_then_live_updates(self):
        n = self.n
        self.assertEqual([], n.depth("ES", True, 20000, 48, ts_ms=10))
        self.assertEqual([], n.depth("ES", True, 19999, 32, ts_ms=20))
        self.assertEqual([], n.depth("ES", False, 20001, 40, ts_ms=30))
        self.assertEqual([], n.depth("ES", False, 20002, 20, ts_ms=40))

        # Last book event was at 40 ms; 1000 ms of quiet is required.
        self.assertEqual([], n.tick(1039))
        self.assertEqual(
            [snapshot([[5000.0, 12], [4999.75, 8]],
                      [[5000.25, 10], [5000.5, 5]], ts=1040)],
            n.tick(1040))

        self.assertEqual(
            [update("bid", 5000.0, 5, ts=2000)],
            n.depth("ES", True, 20000, 20, ts_ms=2000))
        # Same size on a level is not a change.
        self.assertEqual([], n.depth("ES", True, 20000, 20, ts_ms=2001))
        # Size 0 deletes the level.
        self.assertEqual(
            [update("bid", 5000.0, 0, ts=2002)],
            n.depth("ES", True, 20000, 0, ts_ms=2002))
        self.assertEqual([], n.depth("ES", False, 20001, 40, ts_ms=2003))

    def test_depth_snapshot_can_be_empty(self):
        n = Normalizer(settle_ms=100)
        n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="depth", ts_ms=0)
        self.assertEqual([snapshot([], [], ts=100)], n.tick(100))

    def test_remove_instrument(self):
        n = self.n
        n.remove_instrument("ES")
        self.assertEqual([], n.depth("ES", True, 20000, 4, ts_ms=10))
        self.assertEqual([], n.tick(5000))


class TradeNormalizerTest(unittest.TestCase):
    def test_trades_queued_during_warmup_then_flushed(self):
        n = Normalizer(settle_ms=1000)
        n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="depth", ts_ms=0)
        self.assertEqual([], n.trade("ES", 20001.0, 12, True, ts_ms=10))

        events = n.tick(1010)
        self.assertEqual(snapshot([], [], ts=1010), events[0])
        self.assertEqual(
            {"type": "trade", "symbol": "ES", "ts": 10,
             "price": 5000.25, "size": 3, "aggressor": "buy"},
            events[1])
        self.assertEqual(2, len(events))

        self.assertEqual(
            [{"type": "trade", "symbol": "ES", "ts": 1020,
              "price": 5000.5, "size": 1, "aggressor": "sell"}],
            n.trade("ES", 20002.0, 4, False, ts_ms=1020))

    def test_raw_trade_price_mode(self):
        n = Normalizer(settle_ms=0, trade_price_mode="raw")
        n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="depth", ts_ms=0)
        n.tick(0)
        self.assertEqual(
            [{"type": "trade", "symbol": "ES", "ts": 1,
              "price": 5000.25, "size": 1, "aggressor": "buy"}],
            n.trade("ES", 5000.25, 4, True, ts_ms=1))

    def test_fractional_size_and_price_rounding(self):
        n = Normalizer(settle_ms=0)
        n.instrument("X", 0.01, 3.0, source="depth", ts_ms=0)
        n.depth("X", True, 12345, 1, ts_ms=0)
        self.assertEqual(
            [snapshot([[123.45, 0.3333333333]], [], symbol="X", ts=0)],
            n.tick(0))


class MboNormalizerTest(unittest.TestCase):
    def setUp(self):
        self.n = Normalizer(settle_ms=1000)
        self.n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="mbo", ts_ms=0)

    def test_mbo_snapshot_aggregates_orders_per_level(self):
        n = self.n
        n.mbo("ES", "BID_NEW", "o1", 20000, 40, ts_ms=10)
        n.mbo("ES", "BID_NEW", "o2", 20000, 8, ts_ms=20)
        n.mbo("ES", "ASK_NEW", "o3", 20001, 20, ts_ms=30)
        self.assertEqual(
            [snapshot([[5000.0, 12]], [[5000.25, 5]], ts=1030)],
            n.tick(1030))

    def test_replace_and_cancel_emit_level_updates(self):
        n = self.n
        n.mbo("ES", "BID_NEW", "o1", 20000, 40, ts_ms=10)
        n.mbo("ES", "BID_NEW", "o2", 20000, 8, ts_ms=20)
        n.mbo("ES", "ASK_NEW", "o3", 20001, 20, ts_ms=30)
        n.tick(1030)

        # o1 moves from 20000 (48 -> 8) to 19999 (0 -> 20).
        self.assertEqual(
            [update("bid", 5000.0, 2, ts=2000),
             update("bid", 4999.75, 5, ts=2000)],
            n.mbo("ES", "REPLACE", "o1", 19999, 20, ts_ms=2000))

        # Removing o2 empties the 20000 level.
        self.assertEqual(
            [update("bid", 5000.0, 0, ts=2001)],
            n.mbo("ES", "CANCEL", "o2", -1, -1, ts_ms=2001))

        # Unknown orders cannot be applied and are ignored.
        self.assertEqual([], n.mbo("ES", "CANCEL", "missing", -1, -1, ts_ms=2002))
        self.assertEqual([], n.mbo("ES", "REPLACE", "missing", 20000, 4, ts_ms=2003))

    def test_duplicate_new_replaces_previous_order(self):
        n = self.n
        n.mbo("ES", "BID_NEW", "o1", 20000, 40, ts_ms=10)
        n.mbo("ES", "BID_NEW", "o1", 19999, 8, ts_ms=20)
        self.assertEqual(
            [snapshot([[4999.75, 2]], [], ts=1020)],
            n.tick(1020))


class SourceSelectionTest(unittest.TestCase):
    def test_auto_locks_to_first_feed(self):
        n = Normalizer(settle_ms=0)
        n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="auto", ts_ms=0)
        n.depth("ES", True, 20000, 4, ts_ms=1)
        self.assertEqual([], n.mbo("ES", "BID_NEW", "o1", 20000, 4, ts_ms=2))
        self.assertEqual(
            [snapshot([[5000.0, 1]], [], ts=2)],
            n.tick(2))

    def test_configured_source_ignores_other_feed(self):
        n = Normalizer(settle_ms=0)
        n.instrument("ES", PIPS, SIZE_MULTIPLIER, source="mbo", ts_ms=0)
        self.assertEqual([], n.depth("ES", True, 20000, 4, ts_ms=1))
        n.mbo("ES", "BID_NEW", "o1", 20000, 4, ts_ms=2)
        self.assertEqual([snapshot([[5000.0, 1]], [], ts=2)], n.tick(2))


if __name__ == "__main__":
    unittest.main()
