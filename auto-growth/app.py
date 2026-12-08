"""Aster Auto Growth. Public feeds and a self-contained paper ledger."""
import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError

import market
from markov import BAR_MS, forecast, net_edge
from risk import liquidation_price, positive, settlement, size

HERE = Path(__file__).resolve().parent
CONFIG = json.loads((HERE / "config.json").read_text())
FEE = 0.0004
SLIPPAGE = 0.0005
HOUR = 3600
DAY = 86400
MIN_EDGE = 0.001
MIN_PROBABILITY = 0.55
STATE_PATH = Path(os.environ.get("PAPER_STATE_PATH") or
                  Path(os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", HERE / "data")) / "state.json")


def initial_state():
    return dict(cash=CONFIG["initialBalanceUSDT"], day=None, day_start=CONFIG["initialBalanceUSDT"],
                position=None, trades=[], curve=[], last_scan=None,
                symbols=[], decisions={}, daily_halt=False, total_halt=False, status="En attente du premier relevé", fees=0,
                funding=0, realized=0, count=0)


class Simulator:
    def __init__(self, path):
        self.path = path
        self.state = json.loads(path.read_text()) if path.exists() else initial_state()
        self.snapshot = self.state.copy()
        self.contracts = {}
        self.refresh_at = 0
        self.signal_at = 0
        self.signals = {}

    def publish(self, state):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".tmp")
        with temporary.open("w") as handle:
            json.dump(state, handle, allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(self.path)
        self.state = state
        self.snapshot = state

    def scan(self, now):
        state = json.loads(json.dumps(self.state))
        now_ms = int(now * 1000)
        position = state["position"]
        marks = {item["symbol"]: item for item in market.get_json(market.ASTER, "/fapi/v3/premiumIndex")}
        books = {item["symbol"]: item for item in market.get_json(market.ASTER, "/fapi/v3/ticker/bookTicker")}

        def quote(symbol):
            mark, book = marks[symbol], books[symbol]
            for sample in (mark, book):
                if not -10_000 <= now_ms - int(sample["time"]) <= 90_000:
                    raise ValueError("Cours périmé")
            return mark, book

        active_signal = None
        if position and position.get("signal_bar") is not None:
            active_signal = self.signals.get(position["symbol"])
            if not active_signal or now_ms - active_signal["close_time"] > BAR_MS:
                try:
                    active_signal = market_signal(position["symbol"], now_ms)
                    self.signals[position["symbol"]] = active_signal
                except (OSError, ValueError, KeyError):
                    logging.warning("Signal indisponible pour la position ouverte")
        if position:
            mark, book = quote(position["symbol"])
            mark_price = positive(mark["markPrice"])
            bid = positive(book["bidPrice"]) * (1 - SLIPPAGE)
            # Delay booking an exit while a scheduled funding settlement is unpublished.
            if position["next_funding"] <= now_ms:
                if position["next_funding"] > 0:
                    apply_funding(position, now_ms, mark_price)
                position["next_funding"] = int(mark["nextFundingTime"])
                if position["next_funding"] <= now_ms:
                    raise ValueError("Échéance de funding non actualisée")
            threshold = liquidation_price(position, FEE)
            reason = ("Liquidation simulée" if mark_price <= threshold else
                      "Stop" if bid <= position["stop"] else
                      "Objectif" if bid >= position["target"] else
                      "Signal Markov affaibli" if active_signal and (
                          active_signal["expected"] <= -2 * FEE or active_signal["probability_up"] < 0.5
                      ) else None)
            state["mark"] = mark_price
            state["liquidation"] = threshold
            if reason:
                net, fee = settlement(position, bid, FEE, reason == "Liquidation simulée")
                state["cash"] += net
                state["fees"] += position["entry_fee"] + fee
                state["funding"] += position["funding"]
                state["realized"] += net
                state["count"] += 1
                state["trades"] = ([dict(position, exit=bid, net=net, fees=position["entry_fee"] + fee,
                                          reason=reason, closed=now)] + state["trades"])[:200]
                state["position"] = None

        equity = state["cash"]
        if state["position"]:
            equity += settlement(state["position"], bid, FEE)[0]
        if state["day"] != int(now // DAY):
            state["day"] = int(now // DAY)
            state["day_start"] = equity
            state["daily_halt"] = False
        daily_left = equity - state["day_start"] + CONFIG["dailyLossLimitUSDT"]
        total_left = equity - CONFIG["initialBalanceUSDT"] + CONFIG["totalLossLimitUSDT"]
        state["daily_halt"] = state.get("daily_halt", False) or daily_left <= 0
        state["total_halt"] = state.get("total_halt", False) or total_left <= 0
        if state["position"] and (state["daily_halt"] or state["total_halt"]):
            # The position is still managed by its stop, take-profit and liquidation checks.
            state["status"] = "Seuil de risque atteint · position sous surveillance"
        else:
            state["status"] = "Simulation active"

        # Publish accounting before refreshing the universe, so ranking outages cannot undo a close.
        state.update(equity=equity, last_scan=now)
        state["curve"] = (state["curve"] + [[now, equity]])[-1440:]
        self.publish(state)

        if now >= self.refresh_at:
            self.contracts = market.universe(CONFIG["universe"]["limit"])
            if not self.contracts:
                raise ValueError("Univers Aster vide")
            self.refresh_at = now + HOUR
            self.signal_at = 0
        if now >= self.signal_at and not state["position"]:
            with ThreadPoolExecutor(max_workers=4) as pool:
                self.signals = dict(zip(self.contracts, pool.map(
                    lambda symbol: market_signal(symbol, now_ms), self.contracts)))
            self.signal_at = (int(now) // 900 + 1) * 900 + 2

        state = dict(self.state, symbols=list(self.contracts), decisions={},
                     signals={symbol: self.signals.get(symbol) for symbol in self.contracts})
        for symbol, contract in self.contracts.items():
            decisions = state["decisions"]
            decisions[symbol] = "En surveillance"
            if state["position"] or position:
                continue
            if state["daily_halt"] or state["total_halt"]:
                decisions[symbol] = "Entrées suspendues par le seuil de perte"
                continue
            signal = self.signals.get(symbol)
            if not signal or now_ms - signal["close_time"] > BAR_MS:
                decisions[symbol] = "Historique insuffisant ou signal périmé"
                continue
            close_time = signal["close_time"]
            if close_time <= state.get("last_entry_bar", 0):
                decisions[symbol] = "Bougie déjà utilisée"
                continue
            try:
                mark, book = quote(symbol)
                ask = positive(book["askPrice"])
                bid = positive(book["bidPrice"])
                if not 0 <= ask / bid - 1 <= 0.002:
                    decisions[symbol] = "Écart achat/vente excessif"
                    continue
                edge = net_edge(signal, bid, ask, FEE, SLIPPAGE)
                state["signals"][symbol] = dict(signal, net_edge=edge)
                if edge < MIN_EDGE or signal["probability_up"] < MIN_PROBABILITY:
                    decisions[symbol] = "Avantage net insuffisant"
                    continue
                entry = ask * (1 + SLIPPAGE)
                stop = entry * 0.994
                leverage = CONFIG["leverage"]
                maintenance = positive(contract["maintMarginPercent"]) / 100
                liquidation_fee = positive(contract["liquidationFee"])
                if float(contract["requiredMarginPercent"]) > 100 / leverage or maintenance + liquidation_fee + FEE >= 1:
                    decisions[symbol] = "Marge incompatible avec le levier"
                    continue
                quantity = size(contract, entry, stop, state["cash"], min(daily_left, total_left),
                                FEE, leverage, positive(book["askQty"]))
                next_funding = int(mark["nextFundingTime"])
                if next_funding <= now_ms:
                    decisions[symbol] = "Échéance de funding indisponible"
                    continue
                if not quantity:
                    decisions[symbol] = "Minimum d’ordre incompatible avec le budget de risque"
                    continue
                mark_price = positive(mark["markPrice"])
                state["position"] = dict(symbol=symbol, quantity=quantity, entry=entry, stop=stop,
                                         target=entry * 1.012, margin=entry * quantity / leverage,
                                         opened=now, signal_bar=close_time, entry_fee=entry * quantity * FEE,
                                         funding=0, next_funding=next_funding,
                                         last_funding=now_ms, maintenance=maintenance,
                                         liquidation_fee=liquidation_fee)
                state["last_entry_bar"] = close_time
                state["mark"] = mark_price
                state["liquidation"] = liquidation_price(state["position"], FEE)
                state["equity"] = state["cash"] + settlement(state["position"], bid * (1 - SLIPPAGE), FEE)[0]
                decisions[symbol] = "Long simulé ouvert"
            except (KeyError, ValueError, ZeroDivisionError):
                decisions[symbol] = "Données de marché incomplètes"
        self.publish(state)

    def run(self):
        delay = CONFIG["scanSeconds"]
        while True:
            try:
                self.scan(time.time())
                delay = CONFIG["scanSeconds"]
            except Exception as error:
                logging.exception("Relevé de marché interrompu")
                self.snapshot = dict(self.state, status="Données indisponibles · nouvelle tentative automatique")
                delay = min(900, delay * 2)
                if isinstance(error, HTTPError) and error.code in (418, 429):
                    retry = error.headers.get("Retry-After", "")
                    if retry.isdecimal():
                        delay = max(delay, int(retry))
            time.sleep(delay)



def market_signal(symbol, now_ms):
    return forecast(market.candles(symbol, limit=501), now_ms)


def apply_funding(position, now_ms, mark_price):
    rows = market.get_json(market.ASTER, "/fapi/v3/fundingRate", {
        "symbol": position["symbol"], "startTime": position["last_funding"] + 1,
        "endTime": now_ms, "limit": 1000,
    })
    events = {int(row["fundingTime"]): row for row in rows
              if position["last_funding"] < int(row["fundingTime"]) <= now_ms}
    if not events or min(events) > position["next_funding"] or len(rows) >= 1000:
        raise ValueError("Historique de funding incomplet")
    for timestamp, row in sorted(events.items()):
        rate = float(row["fundingRate"])
        if not -1 < rate < 1:
            raise ValueError("Taux de funding invalide")
        position["funding"] += position["quantity"] * positive(row.get("markPrice", mark_price)) * rate
        position["last_funding"] = timestamp


def serve():
    simulator = Simulator(STATE_PATH)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/api/state":
                body = json.dumps(simulator.snapshot).encode()
                kind = "application/json"
            elif self.path == "/health":
                body = b'{"mode":"paper"}'
                kind = "application/json"
            elif self.path == "/":
                body = (HERE / "dashboard.html").read_bytes()
                kind = "text/html; charset=utf-8"
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Handler)
    Thread(target=simulator.run, daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    serve()
