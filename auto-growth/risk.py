"""Accounting and market-order sizing for an isolated, simulated long."""
from decimal import Decimal
from math import floor, isfinite


def size(contract, entry, stop, cash, budget, fee, leverage, ask_quantity):
    filters = {item["filterType"]: item for item in contract["filters"]}
    lot = filters["MARKET_LOT_SIZE"]
    lot_step = Decimal(lot["stepSize"])
    if lot_step <= 0:
        lot_step = Decimal(filters["LOT_SIZE"]["stepSize"])
    if lot_step <= 0 or budget <= 0:
        return 0
    notional = min(
        cash * 0.25 * leverage,
        cash / (1 / leverage + fee),
        budget / (1 - stop / entry + 2 * fee + 0.001),
    )
    quantity = float(floor(Decimal(str(min(notional / entry, ask_quantity, float(lot["maxQty"])))) / lot_step) * lot_step)
    notional_filter = filters["MIN_NOTIONAL"]
    minimum = float(notional_filter["notional"])
    if quantity < float(lot["minQty"]) or quantity * entry < minimum:
        return 0
    return quantity


def liquidation_price(position, fee):
    quantity = position["quantity"]
    collateral = position["margin"] - position["entry_fee"] - position["funding"]
    return max(0, (position["entry"] - collateral / quantity) /
               (1 - position["maintenance"] - position["liquidation_fee"] - fee))


def settlement(position, price, fee, liquidated=False):
    quantity = position["quantity"]
    exit_fee = quantity * price * (fee + (position["liquidation_fee"] if liquidated else 0))
    net = quantity * (price - position["entry"]) - position["entry_fee"] - exit_fee - position["funding"]
    if liquidated:
        net = max(net, -position["margin"])
    return net, exit_fee


def positive(value):
    number = float(value)
    if not isfinite(number) or number <= 0:
        raise ValueError("Cours ou quantité invalide")
    return number
