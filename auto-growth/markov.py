"""Estimate four-bar outcomes from transitions between 15-minute return bands."""
from bisect import bisect_right
from itertools import pairwise
from math import isfinite

BANDS = (-0.004, -0.001, 0.001, 0.004)
STATES = len(BANDS) + 1
BAR_MS = 900_000
HORIZON = 4


def forecast(rows, now_ms):
    closed = sorted((int(row[6]), float(row[4])) for row in rows if int(row[6]) < now_ms)
    if len(closed) < 201 or not 0 < now_ms - closed[-1][0] <= BAR_MS:
        return None
    if any(not isfinite(price) or price <= 0 for _, price in closed):
        return None
    if any(end - start != BAR_MS for (start, _), (end, _) in pairwise(closed)):
        return None
    changes = [right / left - 1 for (_, left), (_, right) in pairwise(closed)]
    states = [bisect_right(BANDS, change) for change in changes]
    counts = [[0] * STATES for _ in range(STATES)]
    returns = [[] for _ in range(STATES)]
    for state, change in zip(states, changes):
        returns[state].append(change)
    for previous, following in pairwise(states):
        counts[previous][following] += 1
    current = states[-1]
    observations = sum(counts[current])
    if observations < 20:
        return None
    # One empirical draw per row shrinks rare transitions toward the observed market distribution.
    probabilities = [
        [(count + len(returns[j]) / len(changes)) / (sum(row) + 1)
         for j, count in enumerate(row)]
        for row in counts
    ]
    gross = [1 + (sum(group) / len(group) if group else 0) for group in returns]
    outcomes = {(current, 1.0): 1.0}
    for _ in range(HORIZON):
        following = {}
        for (state, factor), weight in outcomes.items():
            for j, probability in enumerate(probabilities[state]):
                key = (j, factor * gross[j])
                following[key] = following.get(key, 0) + weight * probability
        outcomes = following
    return dict(close_time=closed[-1][0], observations=observations,
                expected=sum((factor - 1) * weight for (_, factor), weight in outcomes.items()),
                probability_up=sum(weight for (_, factor), weight in outcomes.items() if factor > 1))


def net_edge(signal, bid, ask, fee, slippage):
    proceeds = bid * (1 - slippage) * (1 - fee) * (1 + signal["expected"])
    cost = ask * (1 + slippage) * (1 + fee)
    return proceeds / cost - 1
