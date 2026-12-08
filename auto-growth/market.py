"""Public market data only. No credentials or order endpoints."""
import json
from urllib.request import Request, urlopen
from urllib.parse import urlencode

def get_json(base, path, params=None):
    url = base + path + ("?" + urlencode(params) if params else "")
    with urlopen(Request(url, headers={"User-Agent": "AsterPaperResearch/1.0"}), timeout=15) as response:
        return json.load(response)

ASTER = "https://fapi.asterdex.com"
COINGECKO = "https://api.coingecko.com"

def universe(limit=10):
    info = get_json(ASTER, "/fapi/v3/exchangeInfo")
    listed = {s["symbol"]: s for s in info["symbols"] if s.get("status") == "TRADING" and s.get("contractType") == "PERPETUAL" and s.get("quoteAsset") == "USDT"}
    coins = get_json(COINGECKO, "/api/v3/coins/markets", {"vs_currency":"usd","order":"market_cap_desc","per_page":100,"page":1})
    stable = get_json(COINGECKO, "/api/v3/coins/markets", {"vs_currency":"usd","category":"stablecoins","per_page":250,"page":1})
    excluded = {c["id"] for c in stable}
    result = {}
    for coin in coins:
        symbol = coin["symbol"].upper() + "USDT"
        if coin["id"] not in excluded and symbol in listed and symbol not in result:
            result[symbol] = listed[symbol]
        if len(result) == limit:
            break
    return result

def candles(symbol, interval="15m", limit=100):
    rows = get_json(ASTER, "/fapi/v3/klines", {"symbol":symbol,"interval":interval,"limit":limit})
    return rows
