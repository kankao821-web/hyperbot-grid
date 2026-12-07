"""Paper-only accounting; no exchange credentials or order execution."""
from dataclasses import dataclass
from math import isfinite

@dataclass
class PaperAccount:
    cash: float = 20.0
    day_start: float = 20.0
    halted: bool = False
    leverage: int = 3

    def allowed(self, margin, entry, stop, fee_rate=0.001):
        if not all(isfinite(x) for x in (margin, entry, stop, fee_rate)):
            return False
        if self.halted or not (0 < margin <= self.cash and 0 < stop < entry and 0 <= fee_rate < 1):
            return False
        risk = margin * self.leverage * ((entry-stop)/entry + 2*fee_rate)
        budget = min(0.20 + self.cash-self.day_start, self.cash-19.0)
        return risk <= budget

    def settle(self, margin, entry, exit_price, fee_rate=0.001, funding=0.0):
        if not all(isfinite(x) for x in (margin,entry,exit_price,fee_rate,funding)):
            raise ValueError("Invalid input")
        if not (0 < margin <= self.cash and entry > 0 and exit_price > 0 and 0 <= fee_rate < 1):
            raise ValueError("Invalid position")
        notional = margin*self.leverage
        pnl = notional*(exit_price/entry-1)-notional*fee_rate*(1+exit_price/entry)-funding
        self.cash += pnl
        self.halted = self.halted or self.cash <= 19 or self.cash <= self.day_start-0.20
        return pnl
