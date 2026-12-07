# SolShield — Plain-English Pre-Swap Solana Token Safety & Liquidity X-Ray

[![Data powered by CoinGecko API](https://img.shields.io/badge/Data%20powered%20by-CoinGecko%20API-8DC63F?style=for-the-badge)](https://www.coingecko.com/en/api)
[![Solana Mainnet RPC](https://img.shields.io/badge/Network-Solana%20Mainnet-14F195?style=for-the-badge)](https://solana.com)

> **Built from scratch in December 2026** for the **CoinGecko API × Superteam Long Tail Hackathon (`Consumer Apps` Track)**.
> Market, DEX pool, and holder concentration data powered by [CoinGecko API](https://www.coingecko.com/en/api).

SolShield is a zero-jargon consumer safety companion for Solana swappers. Paste any SPL token mint address (or connect Phantom / Solflare or paste any Solana wallet address) and get an instant **0–100 safety score** with plain-English explanations before you buy:

1. **Can the creator print infinite tokens or freeze my wallet?** (Live Solana Mainnet `Mint Authority`, `Freeze Authority`, and `Token-2022` `PermanentDelegate` / `TransferFee` / `TransferHook` inspection)
2. **Is there real liquidity—and how big can I swap safely?** (Live CoinGecko DEX reserve depth, Liquidity-to-FDV ratio, and `≤1%` pool impact swap size calculator)
3. **Was this pool launched 10 minutes ago, or is insiders' sell pressure spiking?** (Oldest Solana pool age, Top-10 holder concentration %, and 24h Buy vs. Sell transaction ratios)

---

## Screenshots

![SolShield JUP Live Safety Verdict](./screenshots/hero_verdict.png)

![SolShield Regulated Freeze Authority Detection on USDC](./screenshots/usdc_freeze_check.png)

![SolShield Live Solana Wallet Portfolio X-Ray](./screenshots/wallet_xray.png)

---

## How Coingecko API is used

SolShield uses **CoinGecko API v3** and **CoinGecko Onchain DEX API** (`GeckoTerminal v2`) as its market, liquidity, and holder-distribution intelligence engine:

1. **Simple Token Price & 24h Change (`/api/v3/simple/token_price/solana`)**:
   - Prices single inspected SPL tokens and batch-prices up to 15 SPL token holdings simultaneously inside the **Wallet Portfolio X-Ray** (`vs_currencies=usd`, `include_24hr_vol=true`, `include_24hr_change=true`, `include_market_cap=true`).
   - Supports optional `x-cg-demo-api-key` header in the UI bar or `.env` while working out-of-the-box on public Demo endpoints.
2. **Solana DEX Pool Liquidity, Pool Age & 24h Buy/Sell Orderflow (`/api/v2/networks/solana/tokens/{mint}?include=top_pools` & `/pools?sort=h24_volume_usd_desc&page=1`)**:
   - Retrieves `total_reserve_in_usd`, `fdv_usd`, `volume_usd.h24`, and volume-sorted active Solana DEX pools (Raydium, Orca, Meteora) so quote assets like `USDC` surface genuine `$60M+` `SOL / USDC` pools rather than thin or spoofed-reserve pairs.
   - Computes **Oldest Active Pool Age** from `pool_created_at`, **Max Safe Swap Size (`1%` of total reserve)**, and **24h Sell-Side Pressure** (`sells / (buys + sells)`) plus unique 24h buyers vs. sellers.
3. **Token Holder Concentration & Metadata (`/api/v2/networks/solana/tokens/{mint}/info`)**:
   - Extracts total Solana holder count (`holders.count`) and **Top-10 wallet supply concentration %** (`holders.distribution_percentage.top_10`) alongside `gt_score` signals.

---

## How Solana is used

SolShield queries **Solana Mainnet JSON-RPC** directly from the client (with automatic failover across `https://api.mainnet-beta.solana.com` and `https://solana-rpc.publicnode.com`):

1. **Direct On-Chain SPL Mint & Token-2022 Inspection (`getAccountInfo` with `jsonParsed`)**:
   - Verifies the account is an initialized Mint under either `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` (`SPL Token`) or `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` (`Token-2022`).
   - Reads live on-chain `mintAuthority`, `freezeAuthority`, `supply`, `decimals`, and dangerous `Token-2022` extensions (`permanentDelegate`, `nonTransferable`, `transferHook`, `transferFeeConfig`).
2. **Wallet Connection & Portfolio X-Ray (`window.solana` / `window.solflare` + `getTokenAccountsByOwner`)**:
   - Connects directly to injected Solana wallets (Phantom / Solflare) or scans any pasted Solana wallet address on-chain, cross-pricing every SPL balance via CoinGecko API with 1-click `X-Ray Mint` drilldowns.
3. **Shareable Deep-Links (`?mint=<SPL_MINT>`)**:
   - Every check generates a shareable URL (`?mint=...`) so traders and communities can share live pre-swap safety cards in one click.

---

## Quickstart (Run Locally in 10 Seconds)

No build step or secret API keys are required to run SolShield locally:

```bash
cp .env.example .env
python -m http.server 8080
```

Then open `http://localhost:8080` in any browser.

### Run Automated Unit & Live Integration Tests

```bash
python tests/test_solshield.py -v
```

---

## License

MIT License. Market data powered by [CoinGecko API](https://www.coingecko.com/en/api).
