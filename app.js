/**
 * SolShield — Pre-Swap Solana Token Safety & Liquidity X-Ray
 * Combines live Solana Mainnet JSON-RPC (SPL Mint & Token-2022 authority inspection + zero-dep PDA ATA wallet scan)
 * with CoinGecko API v3 & CoinGecko Onchain DEX API (liquidity reserves, pool age, holder distribution, 24h buy/sell pressure).
 */

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const FALLBACK_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com"
];

const TRACKED_SPL_MINTS = [
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
  { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "RAY", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R" },
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "PYTH", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
  { symbol: "JTO", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL" },
  { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "ORCA", mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE" },
  { symbol: "JitoSOL", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn" },
  { symbol: "mSOL", mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So" }
];

// --- Pure Zero-Dependency Base58 + Ed25519 Off-Curve Check for Deterministic ATA PDA Derivation ---
const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ED_P = (1n << 255n) - 19n;

function modPow(base, exp, mod) {
  let res = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return res;
}

const ED_D = ((-121665n * modPow(121666n, ED_P - 2n, ED_P)) % ED_P + ED_P) % ED_P;
const SQRT_M1 = modPow(2n, (ED_P - 1n) / 4n, ED_P);

function b58Decode(str) {
  let n = 0n;
  for (const ch of str) {
    const idx = B58_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error(`Invalid base58 character: ${ch}`);
    n = n * 58n + BigInt(idx);
  }
  let pad = 0;
  for (const ch of str) {
    if (ch === "1") pad++;
    else break;
  }
  const targetHexLen = Math.max(0, (32 - pad) * 2);
  const hex = n === 0n ? "".padStart(targetHexLen, "0") : n.toString(16).padStart(targetHexLen, "0");
  const rawLen = hex.length / 2;
  const out = new Uint8Array(pad + rawLen);
  for (let i = 0; i < rawLen; i++) {
    out[pad + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  if (out.length !== 32) throw new Error("Expected 32-byte Solana public key");
  return out;
}

function b58Encode(bytes) {
  let pad = 0;
  for (const b of bytes) {
    if (b === 0) pad++;
    else break;
  }
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  const chars = [];
  while (n > 0n) {
    const rem = Number(n % 58n);
    n = n / 58n;
    chars.push(B58_ALPHABET[rem]);
  }
  return "1".repeat(pad) + chars.reverse().join("");
}

function isOnEd25519Curve(bytes32) {
  let y = 0n;
  for (let i = 0; i < 32; i++) {
    y |= BigInt(bytes32[i]) << BigInt(8 * i);
  }
  y &= (1n << 255n) - 1n;
  if (y >= ED_P) return false;
  const y2 = (y * y) % ED_P;
  const u = (y2 - 1n + ED_P) % ED_P;
  const v = (ED_D * y2 + 1n) % ED_P;
  const x2 = (u * modPow(v, ED_P - 2n, ED_P)) % ED_P;
  if (x2 === 0n) return (bytes32[31] >> 7) === 0;
  let x = modPow(x2, (ED_P + 3n) / 8n, ED_P);
  if ((x * x) % ED_P !== x2) {
    x = (x * SQRT_M1) % ED_P;
    if ((x * x) % ED_P !== x2) return false;
  }
  return true;
}

async function deriveAta(ownerB58, mintB58) {
  const owner = b58Decode(ownerB58);
  const tokenProg = b58Decode(TOKEN_PROGRAM_ID);
  const mint = b58Decode(mintB58);
  const ataProg = b58Decode(ATA_PROGRAM_ID);
  const pdaMarker = new TextEncoder().encode("ProgramDerivedAddress");

  for (let bump = 255; bump >= 0; bump--) {
    const buf = new Uint8Array(32 + 32 + 32 + 1 + 32 + pdaMarker.length);
    buf.set(owner, 0);
    buf.set(tokenProg, 32);
    buf.set(mint, 64);
    buf[96] = bump;
    buf.set(ataProg, 97);
    buf.set(pdaMarker, 129);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
    if (!isOnEd25519Curve(digest)) {
      return b58Encode(digest);
    }
  }
  throw new Error("Unable to derive ATA");
}

function fmtUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  if (n >= 1) return "$" + n.toFixed(4);
  if (n > 0) return "$" + n.toPrecision(4);
  return "$0.00";
}

function fmtNum(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function shortAddr(addr) {
  if (!addr || addr.length < 12) return addr || "None";
  return addr.slice(0, 5) + "..." + addr.slice(-4);
}

function setStatus(msg, isError = false) {
  const el = document.getElementById("statusBanner");
  if (!msg) {
    el.style.display = "none";
    return;
  }
  el.style.display = "block";
  el.style.borderColor = isError ? "#f43f5e" : "#29437a";
  el.style.color = isError ? "#fecdd3" : "#bfdbfe";
  el.textContent = msg;
}

async function solanaRpcCall(method, params) {
  const userRpc = document.getElementById("rpcInput").value.trim();
  const candidates = [userRpc, ...FALLBACK_RPCS.filter((r) => r !== userRpc)].filter(Boolean);
  let lastErr = null;

  for (const url of candidates) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
      const data = await resp.json();
      if (data.error) throw new Error(data.error.message || "RPC error");
      return data.result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("All Solana RPC endpoints failed");
}

function cgHeaders() {
  const key = document.getElementById("cgKeyInput").value.trim();
  const headers = { Accept: "application/json" };
  if (key) headers["x-cg-demo-api-key"] = key;
  return headers;
}

function computeSafetyVerdict(onchain, market, info) {
  let score = 100;
  const reasons = [];
  const isRegulatedStable = ["USDC", "USDT", "PYUSD", "USDG"].includes((market.symbol || "").toUpperCase());

  if (onchain.mintAuthority) {
    if (isRegulatedStable) {
      score -= 5;
      reasons.push(`Regulated issuer mint authority is active (${shortAddr(onchain.mintAuthority)}), standard for fiat-backed stablecoins like ${market.symbol}.`);
    } else {
      score -= 35;
      reasons.push(`CRITICAL: Mint Authority is ACTIVE (${shortAddr(onchain.mintAuthority)}) — the creator can print unlimited new tokens and dilute holders.`);
    }
  } else {
    reasons.push("Mint Authority is revoked on-chain — total token supply cannot be inflated.");
  }

  if (onchain.freezeAuthority) {
    if (isRegulatedStable) {
      score -= 5;
      reasons.push(`Freeze Authority is retained by issuer (${shortAddr(onchain.freezeAuthority)}) for regulatory compliance.`);
    } else {
      score -= 25;
      reasons.push(`WARNING: Freeze Authority is ACTIVE (${shortAddr(onchain.freezeAuthority)}) — the creator can freeze your token account so you cannot sell.`);
    }
  } else {
    reasons.push("Freeze Authority is revoked on-chain — nobody can freeze your wallet balance.");
  }

  if (onchain.riskyExtensions && onchain.riskyExtensions.length > 0) {
    score -= 25;
    reasons.push(`Token-2022 extension alert: ${onchain.riskyExtensions.join(", ")} detected on-chain.`);
  }

  const reserve = Number(market.totalReserveUsd || 0);
  if (reserve < 10000) {
    score -= 30;
    reasons.push(`Very thin DEX liquidity (${fmtUsd(reserve)} across pools) — even a $100 swap will suffer heavy price impact or slippage.`);
  } else if (reserve < 100000) {
    score -= 12;
    reasons.push(`Moderate DEX liquidity (${fmtUsd(reserve)}) — keep individual swaps under ${fmtUsd(reserve * 0.01)} to stay ≤1% pool impact.`);
  } else {
    reasons.push(`Deep DEX pool liquidity (${fmtUsd(reserve)} reserve) supporting low-slippage swaps up to ${fmtUsd(reserve * 0.01)}.`);
  }

  const ageDays = market.oldestPoolDays;
  if (ageDays !== null && !isRegulatedStable) {
    if (ageDays < 1) {
      score -= 20;
      reasons.push("Brand-new liquidity pool (<24 hours old) — highest rug-pull window.");
    } else if (ageDays < 7) {
      score -= 10;
      reasons.push(`Young liquidity pool (${ageDays.toFixed(1)} days old) — monitor liquidity changes closely.`);
    } else {
      reasons.push(`Seasoned market history: oldest active Solana DEX pool has traded for ${Math.floor(ageDays)} days.`);
    }
  } else if (isRegulatedStable) {
    reasons.push(`Established regulated stablecoin across ${fmtNum(info.holderCount)} Solana wallets.`);
  }

  const top10Pct = info.top10Pct;
  if (top10Pct !== null) {
    if (top10Pct > 80 && !isRegulatedStable) {
      score -= 15;
      reasons.push(`High top-10 wallet concentration (${top10Pct.toFixed(1)}% of supply, including any treasury/custody/LP vaults).`);
    } else {
      reasons.push(`Top-10 addresses hold ${top10Pct.toFixed(1)}% of supply across ${fmtNum(info.holderCount)} total Solana holders.`);
    }
  }

  if (market.sellRatio !== null && market.sellRatio > 0.68) {
    score -= 10;
    reasons.push(`Elevated 24h sell pressure: ${(market.sellRatio * 100).toFixed(0)}% of top-pool swaps in the past 24h were sells.`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  let label = "LOW RISK / ESTABLISHED";
  let cssClass = "verdict-safe";
  let pillBg = "#064e3b";
  let pillColor = "#34d399";

  if (score < 55) {
    label = "HIGH RUG / EXECUTION RISK";
    cssClass = "verdict-danger";
    pillBg = "#4c0519";
    pillColor = "#fb7185";
  } else if (score < 80) {
    label = "MODERATE CAUTION";
    cssClass = "verdict-warn";
    pillBg = "#451a03";
    pillColor = "#fbbf24";
  }

  return { score, label, cssClass, pillBg, pillColor, reasons };
}

async function inspectToken(mint) {
  const cleanMint = mint.trim();
  if (!cleanMint) return;

  setStatus(`Querying live Solana Mainnet RPC + CoinGecko API for ${cleanMint}...`);
  try {
    const [acctRes, cgSimpleRes, gtTokenRes, gtPoolsRes, gtInfoRes] = await Promise.all([
      solanaRpcCall("getAccountInfo", [cleanMint, { encoding: "jsonParsed" }]),
      fetch(
        `https://api.coingecko.com/api/v3/simple/token_price/solana?contract_addresses=${encodeURIComponent(cleanMint)}&vs_currencies=usd&include_24hr_vol=true&include_24hr_change=true&include_market_cap=true`,
        { headers: cgHeaders() }
      ).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch(
        `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${encodeURIComponent(cleanMint)}?include=top_pools`,
        { headers: { Accept: "application/json" } }
      ).then((r) => {
        if (!r.ok) throw new Error(`CoinGecko Onchain API returned HTTP ${r.status}`);
        return r.json();
      }),
      fetch(
        `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${encodeURIComponent(cleanMint)}/pools?sort=h24_volume_usd_desc&page=1`,
        { headers: { Accept: "application/json" } }
      ).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(
        `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${encodeURIComponent(cleanMint)}/info`,
        { headers: { Accept: "application/json" } }
      ).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    ]);

    if (!acctRes || !acctRes.value) {
      throw new Error("Account not found on Solana Mainnet. Double-check the SPL token mint address.");
    }

    const parsed = acctRes.value.data?.parsed;
    if (!parsed || parsed.type !== "mint") {
      throw new Error("Provided Solana address is not an SPL Token Mint account.");
    }

    const mintInfo = parsed.info;
    const ownerProg = acctRes.value.owner;
    const riskyExtensions = [];
    if (Array.isArray(mintInfo.extensions)) {
      for (const ext of mintInfo.extensions) {
        if (["permanentDelegate", "nonTransferable", "transferHook"].includes(ext.extension)) {
          riskyExtensions.push(ext.extension);
        }
        if (ext.extension === "transferFeeConfig") {
          const bps = ext.state?.newerTransferFee?.transferFeeBasisPoints || 0;
          if (bps > 0) riskyExtensions.push(`TransferFee (${(bps / 100).toFixed(2)}%)`);
        }
      }
    }

    const decimals = Number(mintInfo.decimals || 0);
    const uiSupply = Number(mintInfo.supply || 0) / Math.pow(10, decimals);

    const onchain = {
      program: ownerProg === TOKEN_2022_PROGRAM_ID ? "Token-2022" : "SPL Token",
      mintAuthority: mintInfo.mintAuthority || null,
      freezeAuthority: mintInfo.freezeAuthority || null,
      decimals,
      uiSupply,
      riskyExtensions
    };

    const tokAttrs = gtTokenRes.data?.attributes || {};
    const rawPools = (gtPoolsRes?.data && gtPoolsRes.data.length > 0)
      ? gtPoolsRes.data
      : (gtTokenRes.included || []).filter((item) => item.type === "pool");
    const pools = [...rawPools].sort((a, b) => {
      const volDiff = Number(b.attributes?.volume_usd?.h24 || 0) - Number(a.attributes?.volume_usd?.h24 || 0);
      if (volDiff !== 0) return volDiff;
      return Number(b.attributes?.reserve_in_usd || 0) - Number(a.attributes?.reserve_in_usd || 0);
    });
    const cgEntry = cgSimpleRes[cleanMint] || cgSimpleRes[cleanMint.toLowerCase()] || {};

    const priceUsd = Number(cgEntry.usd ?? tokAttrs.price_usd ?? 0);
    const change24h = cgEntry.usd_24h_change !== undefined
      ? Number(cgEntry.usd_24h_change)
      : Number(pools[0]?.attributes?.price_change_percentage?.h24 ?? 0);
    const totalReserveUsd = Number(tokAttrs.total_reserve_in_usd || 0);
    const fdvUsd = Number(tokAttrs.fdv_usd || (priceUsd * uiSupply) || 0);
    const vol24h = Number(tokAttrs.volume_usd?.h24 ?? cgEntry.usd_24h_vol ?? 0);

    let oldestCreatedMs = null;
    for (const p of pools) {
      const created = p.attributes?.pool_created_at ? Date.parse(p.attributes.pool_created_at) : NaN;
      if (Number.isFinite(created) && (oldestCreatedMs === null || created < oldestCreatedMs)) {
        oldestCreatedMs = created;
      }
    }
    const oldestPoolDays = oldestCreatedMs ? (Date.now() - oldestCreatedMs) / 86400000 : null;

    const topPoolTx = pools[0]?.attributes?.transactions?.h24 || null;
    const buys24h = topPoolTx ? Number(topPoolTx.buys || 0) : 0;
    const sells24h = topPoolTx ? Number(topPoolTx.sells || 0) : 0;
    const totalSwaps = buys24h + sells24h;
    const sellRatio = totalSwaps > 0 ? sells24h / totalSwaps : null;

    const infoAttrs = gtInfoRes?.data?.attributes || {};
    const holderCount = infoAttrs.holders?.count ?? null;
    const top10Pct = infoAttrs.holders?.distribution_percentage?.top_10
      ? Number(infoAttrs.holders.distribution_percentage.top_10)
      : null;

    const market = {
      name: tokAttrs.name || "Unknown Token",
      symbol: tokAttrs.symbol || "SPL",
      imageUrl: tokAttrs.image_url || infoAttrs.image_url || "",
      priceUsd,
      change24h,
      totalReserveUsd,
      fdvUsd,
      vol24h,
      oldestPoolDays,
      buys24h,
      sells24h,
      buyers24h: topPoolTx?.buyers ?? null,
      sellers24h: topPoolTx?.sellers ?? null,
      sellRatio
    };

    const info = { holderCount, top10Pct, gtScore: infoAttrs.gt_score ?? null };
    const verdict = computeSafetyVerdict(onchain, market, info);

    renderTokenReport(cleanMint, onchain, market, info, pools, verdict);
    const url = new URL(window.location.href);
    url.searchParams.set("mint", cleanMint);
    window.history.replaceState({}, "", url.toString());
    setStatus("");
  } catch (err) {
    setStatus(`Error checking token: ${err.message}`, true);
  }
}

function renderTokenReport(mint, onchain, market, info, pools, verdict) {
  document.getElementById("resultsRoot").style.display = "block";
  const card = document.getElementById("verdictCard");
  card.className = `verdict-card ${verdict.cssClass}`;

  const logo = document.getElementById("tokenLogo");
  if (market.imageUrl && market.imageUrl !== "missing.png") {
    logo.src = market.imageUrl;
    logo.style.display = "block";
  } else {
    logo.style.display = "none";
  }

  document.getElementById("tokenTitle").textContent = `${market.name} (${market.symbol})`;
  document.getElementById("tokenMintDisplay").textContent = `Solana Mint: ${mint}`;

  const pill = document.getElementById("scorePill");
  pill.style.background = verdict.pillBg;
  pill.style.color = verdict.pillColor;
  document.getElementById("scoreNum").textContent = `${verdict.score}/100`;
  document.getElementById("scoreLabel").textContent = verdict.label;

  const ul = document.getElementById("reasonsList");
  ul.innerHTML = "";
  for (const r of verdict.reasons) {
    const li = document.createElement("li");
    li.textContent = r;
    ul.appendChild(li);
  }

  document.getElementById("mProgram").textContent = onchain.program;
  const mintEl = document.getElementById("mMintAuth");
  mintEl.textContent = onchain.mintAuthority ? `Active (${shortAddr(onchain.mintAuthority)})` : "Revoked (Immutable)";
  mintEl.className = `metric-val ${onchain.mintAuthority ? "tag-warn" : "tag-ok"}`;

  const freezeEl = document.getElementById("mFreezeAuth");
  freezeEl.textContent = onchain.freezeAuthority ? `Active (${shortAddr(onchain.freezeAuthority)})` : "Revoked (Safe)";
  freezeEl.className = `metric-val ${onchain.freezeAuthority ? "tag-warn" : "tag-ok"}`;

  document.getElementById("mSupply").textContent = `${fmtNum(onchain.uiSupply)} (${onchain.decimals} dec)`;
  document.getElementById("mHolders").textContent = info.top10Pct !== null
    ? `${info.top10Pct.toFixed(1)}% (${fmtNum(info.holderCount)} holders)`
    : "—";

  document.getElementById("mPrice").textContent = fmtUsd(market.priceUsd);
  const chgEl = document.getElementById("mChange24h");
  chgEl.textContent = `${market.change24h >= 0 ? "+" : ""}${market.change24h.toFixed(2)}%`;
  chgEl.className = `metric-val ${market.change24h >= 0 ? "tag-ok" : "tag-bad"}`;

  document.getElementById("mReserve").textContent = fmtUsd(market.totalReserveUsd);
  document.getElementById("mVol24h").textContent = fmtUsd(market.vol24h);
  const liqFdv = market.fdvUsd > 0 ? (market.totalReserveUsd / market.fdvUsd) * 100 : 0;
  document.getElementById("mLiqFdv").textContent = market.fdvUsd > 0 ? `${liqFdv.toFixed(2)}% of FDV` : "—";

  const isRegulatedStable = ["USDC", "USDT", "PYUSD", "USDG"].includes((market.symbol || "").toUpperCase());
  if (isRegulatedStable && info.holderCount) {
    document.getElementById("mPoolAge").textContent = `Established (${fmtNum(info.holderCount)} holders)`;
  } else if (market.oldestPoolDays !== null) {
    if (market.oldestPoolDays >= 1) {
      const wholeDays = Math.floor(market.oldestPoolDays);
      document.getElementById("mPoolAge").textContent = `${wholeDays} ${wholeDays === 1 ? "day" : "days"}`;
    } else {
      document.getElementById("mPoolAge").textContent = `${(market.oldestPoolDays * 24).toFixed(1)} hours`;
    }
  } else {
    document.getElementById("mPoolAge").textContent = "—";
  }
  document.getElementById("mBuysSells").textContent = `${market.buys24h.toLocaleString()} / ${market.sells24h.toLocaleString()}`;
  document.getElementById("mSellRatio").textContent = market.sellRatio !== null
    ? `${(market.sellRatio * 100).toFixed(1)}% sells`
    : "—";
  document.getElementById("mTraders").textContent = market.buyers24h !== null
    ? `${market.buyers24h} buyers / ${market.sellers24h} sellers`
    : "—";
  document.getElementById("mMaxSafeSwap").textContent = fmtUsd(market.totalReserveUsd * 0.01);

  const tbody = document.getElementById("poolsTableBody");
  tbody.innerHTML = "";
  for (const p of pools.slice(0, 6)) {
    const a = p.attributes || {};
    const dexId = p.relationships?.dex?.data?.id || "solana-dex";
    const tx = a.transactions?.h24 || {};
    const createdDate = a.pool_created_at ? a.pool_created_at.slice(0, 10) : "—";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${a.name || "Pool"}</strong><br/><span class="token-mint">${shortAddr(a.address)}</span></td>
      <td>${dexId}</td>
      <td class="metric-val">${fmtUsd(a.reserve_in_usd)}</td>
      <td class="metric-val">${fmtUsd(a.volume_usd?.h24)}</td>
      <td class="metric-val">${tx.buys ?? 0} / ${tx.sells ?? 0}</td>
      <td>${createdDate}</td>
    `;
    tbody.appendChild(tr);
  }
}

async function scanWalletHoldings(ownerAddress) {
  const cleanOwner = ownerAddress.trim();
  if (!cleanOwner) return;
  setStatus(`Deriving Associated Token Accounts (PDAs) & querying live Solana RPC + CoinGecko API for ${shortAddr(cleanOwner)}...`);
  try {
    const currentMint = document.getElementById("mintInput").value.trim();
    const mintList = [...TRACKED_SPL_MINTS];
    if (currentMint && !mintList.some((x) => x.mint === currentMint)) {
      mintList.unshift({ symbol: "INSPECTED", mint: currentMint });
    }

    const atas = await Promise.all(mintList.map((m) => deriveAta(cleanOwner, m.mint)));
    const [balRes, ...acctResults] = await Promise.all([
      solanaRpcCall("getBalance", [cleanOwner]),
      ...atas.map((ata) => solanaRpcCall("getAccountInfo", [ata, { encoding: "jsonParsed" }]).catch(() => null))
    ]);

    const holdings = [];
    const solUi = Number(balRes?.value || 0) / 1e9;
    if (solUi > 0) {
      holdings.push({ symbol: "SOL (Native)", mint: WRAPPED_SOL_MINT, bal: solUi, isNative: true });
    }

    const acctValues = acctResults.map((r) => r?.value || null);
    acctValues.forEach((val, idx) => {
      if (!val) return;
      const amt = Number(val.data?.parsed?.info?.tokenAmount?.uiAmount || 0);
      if (amt >= 0.0001) {
        holdings.push({ symbol: mintList[idx].symbol, mint: mintList[idx].mint, bal: amt, isNative: false });
      }
    });

    const wrap = document.getElementById("walletResultsWrap");
    const tbody = document.getElementById("walletTableBody");
    tbody.innerHTML = "";
    wrap.style.display = "block";

    if (holdings.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6">No non-zero SOL or tracked SPL balances found in ${cleanOwner}.</td></tr>`;
      setStatus("");
      return;
    }

    const allMintsCsv = holdings.map((h) => h.mint).join(",");
    const [gtPriceRes, cgPriceMap] = await Promise.all([
      fetch(
        `https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${encodeURIComponent(allMintsCsv)}?include_24hr_price_change=true`,
        { headers: { Accept: "application/json" } }
      ).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(
        `https://api.coingecko.com/api/v3/simple/token_price/solana?contract_addresses=${encodeURIComponent(allMintsCsv)}&vs_currencies=usd&include_24hr_change=true`,
        { headers: cgHeaders() }
      ).then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
    ]);

    const gtPrices = gtPriceRes?.data?.attributes?.token_prices || {};
    const gtChanges = gtPriceRes?.data?.attributes?.h24_price_change_percentage || {};

    const rows = holdings.map((h) => {
      const pEntry = cgPriceMap[h.mint] || cgPriceMap[h.mint.toLowerCase()] || {};
      const usd = Number(pEntry.usd ?? gtPrices[h.mint] ?? 0);
      const rawChg = pEntry.usd_24h_change ?? gtChanges[h.mint];
      const chg = rawChg !== undefined && rawChg !== null ? Number(rawChg) : null;
      return { ...h, usd, val: h.bal * usd, chg };
    }).sort((a, b) => b.val - a.val);

    for (const r of rows) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><strong>${r.symbol}</strong><br/><span class="token-mint">${shortAddr(r.mint)}</span></td>
        <td class="metric-val">${fmtNum(r.bal)}</td>
        <td class="metric-val">${r.usd > 0 ? fmtUsd(r.usd) : "—"}</td>
        <td class="metric-val">${r.val > 0 ? fmtUsd(r.val) : "—"}</td>
        <td class="metric-val ${r.chg !== null && r.chg >= 0 ? "tag-ok" : "tag-bad"}">${r.chg !== null ? (r.chg >= 0 ? "+" : "") + r.chg.toFixed(2) + "%" : "—"}</td>
        <td>${r.isNative ? '<span class="tag-ok">Protocol Native</span>' : `<button type="button" class="chip" data-xray="${r.mint}">X-Ray Mint</button>`}</td>
      `;
      tbody.appendChild(tr);
    }

    tbody.querySelectorAll("[data-xray]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = btn.getAttribute("data-xray");
        document.getElementById("mintInput").value = m;
        inspectToken(m);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });

    setStatus("");
  } catch (err) {
    setStatus(`Wallet scan error: ${err.message}`, true);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("inspectForm");
  const mintInput = document.getElementById("mintInput");

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    inspectToken(mintInput.value);
  });

  document.querySelectorAll(".chip[data-mint]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const m = chip.getAttribute("data-mint");
      mintInput.value = m;
      inspectToken(m);
    });
  });

  document.getElementById("copyLinkBtn").addEventListener("click", async () => {
    const m = mintInput.value.trim();
    const u = new URL(window.location.href);
    if (m) u.searchParams.set("mint", m);
    await navigator.clipboard.writeText(u.toString());
    setStatus("Copied shareable SolShield token check URL to clipboard.");
  });

  document.getElementById("scanWalletBtn").addEventListener("click", () => {
    scanWalletHoldings(document.getElementById("walletInput").value);
  });

  document.getElementById("connectWalletBtn").addEventListener("click", async () => {
    const provider = window.solana || window.solflare;
    if (!provider) {
      setStatus("No injected Solana wallet (Phantom/Solflare) detected in this browser — paste any Solana address in the Wallet Portfolio X-Ray box below.", true);
      return;
    }
    try {
      const resp = await provider.connect();
      const pubkey = resp?.publicKey?.toString() || provider.publicKey?.toString();
      if (pubkey) {
        document.getElementById("connectWalletBtn").textContent = `Connected: ${shortAddr(pubkey)}`;
        document.getElementById("walletInput").value = pubkey;
        scanWalletHoldings(pubkey);
      }
    } catch (err) {
      setStatus(`Wallet connection cancelled: ${err.message}`, true);
    }
  });

  const params = new URLSearchParams(window.location.search);
  const initialMint = params.get("mint") || "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  mintInput.value = initialMint;
  inspectToken(initialMint);
});
