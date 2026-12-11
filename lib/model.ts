// Token Launch Radar — valuation model and board builder.
// Written for token-radar-01. Reads only the sealed snapshot, derives every
// number from its own figures, and writes a deterministic ranked board.
//
// The value model (all three inputs come from the snapshot):
//   implied_value_usd = TVL x category multiple x growth factor x age factor
//   - category multiple: the median mcap/TVL of the token-bearing protocols
//     in the same category (at least 5 comparables), else the whole-field
//     median. Token-bearing protocols are the yardstick; they are never
//     ranked, and the board says so on its face.
//   - growth factor: 1 + 0.6 x clamp(change_7d, -30, +30) / 100, so a
//     protocol's own seven-day move bends its value by at most +/-18%.
//     change_7d null counts as 0. The +4448% outlier is clamped, not chased.
//   - age factor: 1 + min(age_days, 1500) / 1500 x 0.5, so a protocol that
//     has run longer with no token carries more pent-up launch value, capped
//     at +50%. listed_at null takes the watchlist's median age.
// The board ranks every launch candidate (198 on this snapshot): every
// watchlist protocol plus the pre-token protocols below the floor that pass
// the same rule. Ranks are 1..N, implied value never rises with rank, and
// each row carries two drivers — the snapshot facts that put it there.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number;
  multiple: number;
  growth_factor: number;
  age_factor: number;
  on_watchlist: boolean;
  drivers: string[];
  est_cost_usd: number;
  est_minutes: number;
}

export interface Radar {
  as_of: string;
  floor_usd: number;
  overall_multiple: number;
  category_multiples: Record<string, number>;
  rows: RadarRow[];
  early_size: number;
  live_size: number;
}

const DAY_MS = 86_400_000;
const GROWTH_CAP = 30;
const GROWTH_WEIGHT = 0.6;
const AGE_CAP = 1500;
const AGE_BONUS = 0.5;
const MIN_COMPARABLES = 5;

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clampNum(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Deterministic seed from a slug, for rotating step variants. */
function slugSeed(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function daysBetween(fromDay: string, toDay: string): number {
  const [y1, m1, d1] = fromDay.split("-").map(Number);
  const [y2, m2, d2] = toDay.split("-").map(Number);
  return Math.max(0, Math.floor((Date.UTC(y2!, m2! - 1, d2!) - Date.UTC(y1!, m1! - 1, d1!)) / DAY_MS));
}

export function readSnapshot(text: string): Snapshot {
  const data = JSON.parse(text) as Snapshot;
  if (!data || typeof data.as_of !== "string" || !Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error("snapshot: unexpected shape");
  }
  return data;
}

// --- Who counts as a launch subject ---------------------------------------
// A pre-token protocol the house's own watchlist rule would not throw out:
// no token recorded, and not a wrapped, staked or bridged product of a token
// that already trades, not a version fork, and not an exchange. The snapshot
// carries no parentProtocol field, so the rule runs on the fields it does
// carry — the same fields the watchlist was built from. WBTC, Bybit,
// Bitfinex and the bridges are out on this rule: they are products of tokens
// that already trade, not launches waiting to happen.
function hasNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

const BARRED_CATEGORIES = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const EXCHANGE_PREFIXES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_TERM = /\b(wrapped|staked|staking)\b/i;

function isLaunchSubject(p: SnapshotProtocol): boolean {
  if (!hasNoToken(p)) return false;
  if (p.category !== null && BARRED_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_TERM.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

// --- The yardstick: multiples from token-bearing protocols ----------------
function buildMultiples(protocols: SnapshotProtocol[]): { overall: number; byCategory: Record<string, number> } {
  const bearing = protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0);
  const overall = medianOf(bearing.map((p) => p.mcap_usd! / p.tvl_usd));
  const grouped = new Map<string, number[]>();
  for (const p of bearing) {
    if (p.category === null) continue;
    const list = grouped.get(p.category) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    grouped.set(p.category, list);
  }
  const byCategory: Record<string, number> = {};
  for (const [cat, ratios] of grouped) {
    if (ratios.length >= MIN_COMPARABLES) byCategory[cat] = medianOf(ratios);
  }
  return { overall, byCategory };
}

// --- Farm plans ------------------------------------------------------------
interface PlanStep {
  text: string;
  cost: number;
  minutes: number;
}

const GAS_BY_CHAIN: Record<string, string> = {
  Ethereum: "ETH",
  Base: "ETH",
  Arbitrum: "ETH",
  Optimism: "ETH",
  "Binance Smart Chain": "BNB",
  BNB: "BNB",
  Polygon: "POL",
  Avalanche: "AVAX",
  Solana: "SOL",
  Fantom: "FTM",
  Gnosis: "xDAI",
  Linea: "ETH",
  Scroll: "ETH",
  zkSync: "ETH",
  Mantle: "MNT",
  Blast: "ETH",
};

function gasFor(chain: string): string {
  return GAS_BY_CHAIN[chain] ?? "ETH";
}

function setupOptions(name: string, chain: string): PlanStep[] {
  const gas = gasFor(chain);
  return [
    {
      text: `Set up a fresh wallet for ${name} farming on ${chain} and fund it with $500 in USDC plus $20 in ${gas} for fees; bridging and funding takes about 30 minutes and costs $2–$8 in gas.`,
      cost: 8,
      minutes: 30,
    },
    {
      text: `Create a dedicated wallet for ${name} on ${chain}, fund it with $300 in USDC and $15 in ${gas} for gas, and write the seed phrase down offline; setup takes 20 minutes and costs $1–$5 in gas.`,
      cost: 5,
      minutes: 20,
    },
    {
      text: `Fund a clean wallet with $400 in USDC on ${chain} for ${name}; keep farming funds separate from trading funds so the activity is easy to prove. Funding takes 20 minutes and costs $2–$6 in gas.`,
      cost: 6,
      minutes: 20,
    },
  ];
}

type PlanBuilder = (name: string, chain: string) => PlanStep[];

const PLAN_BUILDERS: Record<string, PlanBuilder> = {
  Lending: (name, chain) => [
    { text: `Deposit $300 of USDC into ${name}'s ${chain} lending market as collateral; the deposit costs about $1–$4 in gas and confirms in under 2 minutes.`, cost: 4, minutes: 5 },
    { text: `Borrow $150 against the deposit at under 60% loan-to-value; borrowing costs about $1–$4 in gas and takes 5 minutes.`, cost: 4, minutes: 5 },
    { text: `Loop the borrow once: swap the borrowed asset back into USDC and redeposit it to lift the position size; the loop costs $2–$6 in gas and about 10 minutes.`, cost: 6, minutes: 10 },
    { text: `Leave the position open for at least 30 days so the protocol records sustained usage; check the health factor weekly (5 minutes a week) and top up collateral if it falls under 1.5.`, cost: 0, minutes: 20 },
    { text: `Repay the borrow and withdraw the collateral in one session before any snapshot date the protocol announces; unwinding costs $3–$8 in gas and about 15 minutes.`, cost: 8, minutes: 15 },
  ],
  Dexs: (name, chain) => [
    { text: `Provide $400 of liquidity to ${name}'s most active ${chain} pool; the add-liquidity transaction costs $2–$6 in gas and takes about 5 minutes.`, cost: 6, minutes: 5 },
    { text: `Stake the LP receipt in ${name}'s farm or gauge to start earning points; staking costs $1–$3 in gas and takes 5 minutes.`, cost: 3, minutes: 5 },
    { text: `Route one swap a week of $25–$50 through ${name} so the account shows trading activity as well as liquidity; each swap costs $1–$3 in gas and 2 minutes.`, cost: 3, minutes: 10 },
    { text: `Harvest or compound the position's fees every 2 weeks; claiming costs $2–$5 in gas and takes 10 minutes.`, cost: 5, minutes: 10 },
    { text: `Keep the position above $200 for 60 days; withdraw in two tranches (half, then half a week later) so the exit does not look like a one-day farm.`, cost: 6, minutes: 15 },
  ],
  Yield: (name, chain) => [
    { text: `Deposit $250 into ${name}'s highest-TVL ${chain} vault; the deposit costs $1–$5 in gas and takes about 5 minutes.`, cost: 5, minutes: 5 },
    { text: `Hold the vault share for at least 45 days; the vault auto-compounds, so no weekly action is needed beyond a 5-minute balance check.`, cost: 0, minutes: 20 },
    { text: `Add a second $100 deposit from a different asset the vault accepts to show breadth; it costs $1–$5 in gas and 10 minutes.`, cost: 5, minutes: 10 },
    { text: `Track the vault's APY weekly; if it falls below the category median for 2 weeks running, move half to the vault's next-best strategy (10 minutes, $2–$6 gas).`, cost: 6, minutes: 15 },
    { text: `Exit by redeeming the vault share back to the base asset in one transaction ($2–$6 gas, 5 minutes) and keep the receipt.`, cost: 6, minutes: 5 },
  ],
  RWA: (name, chain) => [
    { text: `Complete ${name}'s allowlist or verification step for its ${chain} RWA product if one is required; verification is free and takes 1–3 days to clear.`, cost: 0, minutes: 15 },
    { text: `Buy $200 of the tokenized asset with USDC; the purchase costs $1–$5 in gas and takes about 10 minutes.`, cost: 5, minutes: 10 },
    { text: `Hold the position through at least one yield distribution (usually monthly) so the account records a full cycle; holding costs nothing.`, cost: 0, minutes: 5 },
    { text: `Reinvest the first distribution back into the same product; reinvesting costs $1–$4 in gas and 10 minutes.`, cost: 4, minutes: 10 },
    { text: `Keep records of every purchase receipt; RWA products are the most likely to ask for proof of holding at distribution time.`, cost: 0, minutes: 10 },
  ],
  CDP: (name, chain) => [
    { text: `Open a vault on ${name} on ${chain} with $300 of collateral; opening costs $2–$6 in gas and takes about 10 minutes.`, cost: 6, minutes: 10 },
    { text: `Mint $120 of the protocol's stablecoin against it (40% collateral ratio); minting costs $1–$4 in gas and 5 minutes.`, cost: 4, minutes: 5 },
    { text: `Use the minted stablecoin in the protocol's own savings or LP pool rather than selling it; deploying it costs $1–$4 in gas and 10 minutes.`, cost: 4, minutes: 10 },
    { text: `Top up collateral if the ratio falls under 150% (check weekly, 5 minutes); a liquidation would erase the position's history.`, cost: 0, minutes: 20 },
    { text: `Close the vault by repaying the minted amount plus accrued interest and withdrawing the collateral; closing costs $3–$8 in gas and 15 minutes.`, cost: 8, minutes: 15 },
  ],
  "Risk Curators": (name, chain) => [
    { text: `Deposit $200 into a ${name} curator vault on ${chain}; the deposit costs $1–$5 in gas and takes about 5 minutes.`, cost: 5, minutes: 5 },
    { text: `Split the deposit across two curator vaults with different risk profiles ($100 each) to show deliberate allocation; the second deposit costs $1–$5 in gas and 10 minutes.`, cost: 5, minutes: 10 },
    { text: `Leave both vaults untouched for 60 days; curator vaults reward sticky capital, and moving funds resets the clock.`, cost: 0, minutes: 5 },
    { text: `Read the curator's monthly allocation report (15 minutes) and shift $50 toward the vault whose strategy performed best if the reports support it.`, cost: 5, minutes: 15 },
    { text: `Withdraw one transaction per vault when exiting ($2–$5 gas each, 10 minutes total).`, cost: 10, minutes: 10 },
  ],
  Derivatives: (name, chain) => [
    { text: `Open a $100 position on ${name}'s ${chain} market at 2x leverage or less; opening costs $1–$5 in gas and takes about 5 minutes.`, cost: 5, minutes: 5 },
    { text: `Keep margin above 300% of maintenance to avoid liquidation; check the position twice a week (5 minutes each).`, cost: 0, minutes: 40 },
    { text: `Close and reopen a fresh $100 position every 2 weeks to show repeated usage; each round trip costs $2–$8 in gas and 15 minutes.`, cost: 8, minutes: 15 },
    { text: `Provide $100 of liquidity to the protocol's market-making vault if one exists; it costs $1–$5 in gas and 10 minutes.`, cost: 5, minutes: 10 },
    { text: `Never hold a position through a major expiry or funding spike; set a stop at -20% and accept the loss rather than the liquidation.`, cost: 0, minutes: 5 },
  ],
};

function genericPlan(name: string, chain: string): PlanStep[] {
  return [
    { text: `Deposit $200 into ${name} on ${chain} through its main product; the first transaction costs $1–$5 in gas and takes about 5 minutes.`, cost: 5, minutes: 5 },
    { text: `Use the product at least once a week for 6 weeks ($25–$50 per use); each use costs $1–$4 in gas and 5–10 minutes.`, cost: 4, minutes: 45 },
    { text: `Hold a balance above $150 for 60 days so the account reads as a real user, not a one-day visitor.`, cost: 0, minutes: 5 },
    { text: `Join ${name}'s official announcements channel and complete any profile or verification step it offers; setup takes 15 minutes and is free.`, cost: 0, minutes: 15 },
    { text: `Screenshot every transaction receipt and keep a simple log (date, amount, tx hash); the log takes 5 minutes a week and is the proof of activity.`, cost: 0, minutes: 30 },
  ];
}

function buildFarmPlan(p: SnapshotProtocol, chain: string): PlanStep[] {
  const options = setupOptions(p.name, chain);
  const core = (p.category !== null && PLAN_BUILDERS[p.category] !== undefined ? PLAN_BUILDERS[p.category]! : genericPlan)(p.name, chain);
  // The setup line rotates by protocol; the core steps stay in their logical
  // order (deposit first, exit last) so the plan reads as a plan.
  const steps: PlanStep[] = [options[slugSeed(p.slug) % options.length]!, ...core];
  steps.push({
    text: `Keep a weekly log of every ${p.name} transaction (date, amount, tx hash) and check the protocol's announcements for snapshot or points news; the log takes 5 minutes a week and costs nothing.`,
    cost: 0,
    minutes: 20,
  });
  return steps;
}

// --- Rank drivers: the snapshot facts that put a row where it is -----------
function compactUsd(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

function rankDrivers(r: RadarRow, topTvlByCategory: Map<string, number>): string[] {
  const out: string[] = [];
  if (r.rank <= 3) out.push("One of the three largest implied values on the board.");
  const top = topTvlByCategory.get(r.category ?? "");
  if (top !== undefined && r.tvl_usd >= top) out.push(`Largest TVL in ${r.category ?? "its category"}.`);
  if (r.change_7d !== null && r.change_7d >= 10) out.push(`7-day TVL growth of +${r.change_7d.toFixed(1)}% — among the fastest on the board.`);
  if (r.age_days >= 1000) out.push(`${r.age_days} days with no token recorded — one of the longest tokenless runs.`);
  if (out.length < 2) {
    out.push(`Valued at the ${r.category ?? "whole-field"} multiple of ×${r.multiple.toFixed(3)} on ${compactUsd(r.tvl_usd)} of TVL.`);
  }
  return out.slice(0, 2);
}

// --- Scoring ----------------------------------------------------------------
export function scoreBoard(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const watchlist = new Set(snapshot.watchlist);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const { overall, byCategory } = buildMultiples(snapshot.protocols);

  // Default age for a missing listed_at: the watchlist's median age.
  const watchlistAges = snapshot.watchlist
    .map((slug) => bySlug.get(slug))
    .filter((p): p is SnapshotProtocol => !!p && p.listed_at !== null)
    .map((p) => daysBetween(p.listed_at!, snapshot.as_of));
  const defaultAge = watchlistAges.length > 0 ? medianOf(watchlistAges) : 365;

  const scored: RadarRow[] = [];
  for (const p of snapshot.protocols) {
    if (!isLaunchSubject(p)) continue;
    const multiple = p.category !== null && byCategory[p.category] !== undefined ? byCategory[p.category]! : overall;
    const change = p.change_7d ?? 0;
    const growthFactor = 1 + (GROWTH_WEIGHT * clampNum(change, -GROWTH_CAP, GROWTH_CAP)) / 100;
    const ageDays = p.listed_at === null ? defaultAge : daysBetween(p.listed_at, snapshot.as_of);
    const ageFactor = 1 + (Math.min(ageDays, AGE_CAP) / AGE_CAP) * AGE_BONUS;
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor * ageFactor));
    const chain = p.chains.length > 0 ? p.chains[0]! : "Ethereum";
    const steps = buildFarmPlan(p, chain);
    scored.push({
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: implied,
      farm_steps: steps.map((s) => s.text),
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: ageDays,
      multiple,
      growth_factor: growthFactor,
      age_factor: ageFactor,
      on_watchlist: watchlist.has(p.slug),
      drivers: [],
      est_cost_usd: steps.reduce((sum, s) => sum + s.cost, 0),
      est_minutes: steps.reduce((sum, s) => sum + s.minutes, 0),
    });
  }

  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  scored.forEach((r, i) => {
    r.rank = i + 1;
  });

  const topTvlByCategory = new Map<string, number>();
  for (const r of scored) {
    const key = r.category ?? "";
    if (r.tvl_usd > (topTvlByCategory.get(key) ?? 0)) topTvlByCategory.set(key, r.tvl_usd);
  }
  for (const r of scored) r.drivers = rankDrivers(r, topTvlByCategory);

  const board: BoardRow[] = scored.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    overall_multiple: overall,
    category_multiples: byCategory,
    rows: scored,
    early_size: scored.filter((r) => !r.on_watchlist).length,
    live_size: scored.filter((r) => r.on_watchlist).length,
  };
  return { board, radar };
}

/** The dashboard's data, written to /output/data.js beside the page. */
export function pageDataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/** The gate's shape, checked before anything is written. Null means valid. */
export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, not 100–4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let prev: number | null = null;
  let allSame = true;
  const first = board[0]?.implied_value_usd;
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row names ${row.slug}, not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name || typeof row.name !== "string") return `row ${row.slug} has no name`;
    if (!Number.isInteger(row.rank) || row.rank < 1) return `row ${row.slug} has a bad rank`;
    if (ranks.has(row.rank)) return `rank ${row.rank} appears twice`;
    ranks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 100_000_000_000_000) {
      return `row ${row.slug} has a bad implied value`;
    }
    if (prev !== null && row.implied_value_usd > prev) return `implied value rises at rank ${row.rank}`;
    if (row.implied_value_usd !== first) allSame = false;
    prev = row.implied_value_usd;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} holds ${row.farm_steps?.length ?? 0} farm steps, not 3–12`;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} has a farm step of ${len} characters, not 20–600`;
    }
  }
  for (let i = 1; i <= board.length; i++) {
    if (!ranks.has(i)) return `rank ${i} is missing`;
  }
  if (board.length >= 2 && allSame) return "every implied value is the same: not a ranking";
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing`;
  }
  return null;
}
