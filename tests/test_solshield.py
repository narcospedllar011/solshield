"""
Automated unit + live Solana Mainnet & CoinGecko API verification suite for SolShield.
Run: python -m unittest tests/test_solshield.py
"""
import json
import unittest
import urllib.request
import ssl


def compute_safety_verdict(onchain: dict, market: dict, info: dict) -> dict:
    score = 100
    reasons = []
    symbol = (market.get("symbol") or "").upper()
    is_regulated_stable = symbol in {"USDC", "USDT", "PYUSD", "USDG"}

    if onchain.get("mintAuthority"):
        if is_regulated_stable:
            score -= 5
            reasons.append("Regulated issuer mint authority active")
        else:
            score -= 35
            reasons.append("CRITICAL: Mint Authority is ACTIVE")
    else:
        reasons.append("Mint Authority is revoked")

    if onchain.get("freezeAuthority"):
        if is_regulated_stable:
            score -= 5
            reasons.append("Freeze Authority retained by regulated issuer")
        else:
            score -= 25
            reasons.append("WARNING: Freeze Authority is ACTIVE")
    else:
        reasons.append("Freeze Authority is revoked")

    if onchain.get("riskyExtensions"):
        score -= 25
        reasons.append("Token-2022 extension alert")

    reserve = float(market.get("totalReserveUsd") or 0)
    if reserve < 10_000:
        score -= 30
    elif reserve < 100_000:
        score -= 12

    age_days = market.get("oldestPoolDays")
    if age_days is not None:
        if age_days < 1:
            score -= 20
        elif age_days < 7:
            score -= 10

    top10 = info.get("top10Pct")
    if top10 is not None and top10 > 80 and not is_regulated_stable:
        score -= 15

    sell_ratio = market.get("sellRatio")
    if sell_ratio is not None and sell_ratio > 0.68:
        score -= 10

    score = max(0, min(100, round(score)))
    label = (
        "HIGH RUG / EXECUTION RISK"
        if score < 55
        else ("MODERATE CAUTION" if score < 80 else "LOW RISK / ESTABLISHED")
    )
    return {"score": score, "label": label, "reasons": reasons}


def sort_pools_desc(pools: list[dict]) -> list[dict]:
    return sorted(
        pools,
        key=lambda p: (
            float(p.get("attributes", {}).get("volume_usd", {}).get("h24") or 0),
            float(p.get("attributes", {}).get("reserve_in_usd") or 0),
        ),
        reverse=True,
    )


def format_pool_age(symbol: str, oldest_days: float | None, holder_count: int | None) -> str:
    if symbol.upper() in {"USDC", "USDT", "PYUSD", "USDG"} and holder_count:
        return f"Established ({holder_count:,} holders)"
    if oldest_days is None:
        return "—"
    if oldest_days >= 1:
        whole = int(oldest_days)
        return f"{whole} {'day' if whole == 1 else 'days'}"
    return f"{oldest_days * 24:.1f} hours"


class TestSolShieldScoringAndLiveAPIs(unittest.TestCase):
    def test_pool_sorting_and_singular_age_grammar(self):
        unsorted = [
            {"id": "tiny", "attributes": {"volume_usd": {"h24": "120.5"}, "reserve_in_usd": "500"}},
            {"id": "deep", "attributes": {"volume_usd": {"h24": "85000000"}, "reserve_in_usd": "42000000"}},
        ]
        ranked = sort_pools_desc(unsorted)
        self.assertEqual(ranked[0]["id"], "deep")
        self.assertEqual(format_pool_age("BONK", 1.4, 500000), "1 day")
        self.assertEqual(format_pool_age("JUP", 992.3, 825000), "992 days")
        self.assertEqual(format_pool_age("USDC", 1.8, 9690000), "Established (9,690,000 holders)")
    def test_revoked_deep_liquidity_token_scores_safe(self):
        res = compute_safety_verdict(
            {"mintAuthority": None, "freezeAuthority": None, "riskyExtensions": []},
            {"symbol": "JUP", "totalReserveUsd": 3_000_000, "oldestPoolDays": 600, "sellRatio": 0.50},
            {"top10Pct": 64.5},
        )
        self.assertEqual(res["score"], 100)
        self.assertEqual(res["label"], "LOW RISK / ESTABLISHED")

    def test_unrevoked_thin_new_token_scores_high_risk(self):
        res = compute_safety_verdict(
            {"mintAuthority": "CreatorPubkey1111", "freezeAuthority": "CreatorPubkey1111", "riskyExtensions": []},
            {"symbol": "RUG", "totalReserveUsd": 2_500, "oldestPoolDays": 0.2, "sellRatio": 0.80},
            {"top10Pct": 94.0},
        )
        self.assertLess(res["score"], 25)
        self.assertEqual(res["label"], "HIGH RUG / EXECUTION RISK")

    def test_regulated_stablecoin_nuance(self):
        res = compute_safety_verdict(
            {"mintAuthority": "CircleMint", "freezeAuthority": "CircleFreeze", "riskyExtensions": []},
            {"symbol": "USDC", "totalReserveUsd": 50_000_000, "oldestPoolDays": 900, "sellRatio": 0.50},
            {"top10Pct": 35.0},
        )
        self.assertEqual(res["score"], 90)
        self.assertEqual(res["label"], "LOW RISK / ESTABLISHED")

    def test_live_solana_rpc_and_coingecko_integration(self):
        ctx = ssl.create_default_context()
        headers = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
        mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"

        req = urllib.request.Request(
            "https://solana-rpc.publicnode.com",
            data=json.dumps(
                {"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo", "params": [mint, {"encoding": "jsonParsed"}]}
            ).encode(),
            headers={**headers, "Content-Type": "application/json"},
        )
        rpc_data = json.loads(urllib.request.urlopen(req, context=ctx, timeout=10).read().decode())
        parsed = rpc_data["result"]["value"]["data"]["parsed"]["info"]
        self.assertEqual(parsed["decimals"], 6)
        self.assertIsNone(parsed["mintAuthority"])

        url = f"https://api.geckoterminal.com/api/v2/networks/solana/tokens/{mint}?include=top_pools"
        gt_data = None
        for attempt in range(3):
            try:
                gt_data = json.loads(
                    urllib.request.urlopen(
                        urllib.request.Request(url, headers=headers),
                        context=ctx,
                        timeout=10,
                    ).read().decode()
                )
                break
            except urllib.error.HTTPError as exc:
                if exc.code == 429 and attempt < 2:
                    import time
                    time.sleep(2.5 * (attempt + 1))
                    continue
                raise
        self.assertEqual(gt_data["data"]["attributes"]["symbol"], "JUP")
        self.assertGreater(float(gt_data["data"]["attributes"]["total_reserve_in_usd"]), 100_000)


if __name__ == "__main__":
    unittest.main()
