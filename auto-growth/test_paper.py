import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app import FEE, Simulator, apply_funding
from risk import liquidation_price, settlement, size

NOW = 1_800_000_000
MS = NOW * 1000
SYMBOL = "ETHUSDT"
CONTRACT = {
    "filters": [
        {"filterType": "MARKET_LOT_SIZE", "minQty": ".001", "maxQty": "100", "stepSize": ".001"},
        {"filterType": "MIN_NOTIONAL", "notional": "5"},
    ],
    "maintMarginPercent": "2.5", "requiredMarginPercent": "5", "liquidationFee": ".025",
}


def snapshot(path, params=None, *, stamp=MS, bid="100"):
    if path.endswith("premiumIndex"):
        return [dict(symbol=SYMBOL, time=stamp, markPrice=bid, nextFundingTime=MS + 28_800_000)]
    if path.endswith("bookTicker"):
        return [dict(symbol=SYMBOL, time=stamp, bidPrice=bid, askPrice=str(float(bid) + .01), askQty="10")]
    raise AssertionError(path)


class PaperTests(unittest.TestCase):
    def test_minimum_and_step_at_twenty_usdt(self):
        self.assertEqual(size(CONTRACT, 46000, 45724, 20, .2, FEE, 3, 10), 0)
        self.assertEqual(size(CONTRACT, 100, 99.4, 20, .2, FEE, 3, 10), .15)
        self.assertEqual(size(CONTRACT, 100, 99.4, 20, .2, FEE, 3, .049), 0)
        self.assertGreater(size(CONTRACT, 100, 99.4, 21, .2, FEE, 3, 10), .15)

    def test_funding_is_signed_and_deduplicated(self):
        p = dict(symbol=SYMBOL, last_funding=MS, next_funding=MS+100, funding=0, quantity=2)
        events = [dict(fundingTime=MS+100, fundingRate=".01"),
                  dict(fundingTime=MS+200, fundingRate="-.005")]
        with patch("market.get_json", return_value=events + events):
            apply_funding(p, MS+201, 100)
            self.assertAlmostEqual(p["funding"], 1)
            self.assertEqual(p["last_funding"], MS+200)

    def test_isolated_liquidation(self):
        p = dict(quantity=1, margin=100/3, entry=100, entry_fee=.04, funding=.01,
                 maintenance=.025, liquidation_fee=.025)
        threshold = liquidation_price(p, FEE)
        self.assertGreater(threshold, 100 * (1-1/3))
        self.assertLess(threshold, 90)
        self.assertEqual(settlement(p, 40, FEE, True)[0], -100/3)

    def test_open_restart_close_and_reinvest(self):
        rows = [[0, 0, "99", 0, "98", 0, MS-i*900000-1] for i in range(20, 0, -1)]
        rows.append([0, 0, "101", 0, "100", 0, MS-1])
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "state.json"
            with patch("market.universe", return_value={SYMBOL: CONTRACT}), \
                 patch("market.candles", return_value=rows), patch("market.get_json", side_effect=lambda _, p, q=None: snapshot(p, q)):
                simulator = Simulator(path)
                simulator.scan(NOW)
                self.assertEqual(simulator.state["cash"], 20)
                self.assertEqual(simulator.state["position"]["symbol"], SYMBOL)
            simulator = Simulator(path)
            with patch("market.universe", return_value={SYMBOL: CONTRACT}), \
                 patch("market.candles", return_value=rows), \
                 patch("market.get_json", side_effect=lambda _, p, q=None: snapshot(p, q, stamp=MS+60000, bid="102")):
                simulator.scan(NOW+60)
            self.assertIsNone(simulator.state["position"])
            self.assertGreater(simulator.state["cash"], 20)
            self.assertAlmostEqual(simulator.state["cash"], 20 + simulator.state["trades"][0]["net"])
            self.assertEqual(Simulator(path).state["count"], 1)

    def test_unavailable_funding_does_not_mutate_position(self):
        p = dict(symbol=SYMBOL, last_funding=MS, next_funding=MS+100, funding=0, quantity=2)
        with patch("market.get_json", return_value=[]), self.assertRaises(ValueError):
            apply_funding(p, MS+200, 100)
        self.assertEqual(p["last_funding"], MS)
