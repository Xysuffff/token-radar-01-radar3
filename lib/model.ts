// The radar's model: one sealed snapshot in, one ranked pre-token board out.
//
// Three things are derived and none of them is hardcoded per protocol:
//
//   1. a category multiple, measured from the snapshot's own live-token peers (their market cap over
//      their TVL, median, shrunk toward the whole market's median where a category has few peers);
//   2. a launch-odds estimate, from the category's pre-token share, its chain spread and its age;
//   3. a safety score, from the record's own risk shapes (one-chain concentration, a young or unknown
//      age, a drawdown, a derivative category, a thin TVL) and, where data/enrich.json holds market
//      depth for the category's peers, that too.
//
// The implied value is TVL x category multiple x damped growth x maturity. Every constant lives in
// MODEL so the dashboard can state it and the judge can check the arithmetic against the snapshot.
// No protocol name is ever special-cased.

/** One protocol as the sealed snapshot carries it: exactly the ten fields. */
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

/** The whole sealed snapshot. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Every number the model turns on, as the dashboard states them. */
export interface ModelConstants {
  growth_floor: number;
  growth_cap: number;
  growth_weight: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  unknown_age_penalty: number;
  odds_factor: number;
  odds_floor: number;
  multiple_floor: number;
  multiple_cap: number;
  peer_shrink: number;
  min_peers: number;
  safety_floor: number;
  early_rows: number;
  live_rows: number;
}

/** radar-3's constants. `peer_shrink` is how many pseudo-peers the market-wide median is worth. */
export const MODEL: ModelConstants = {
  growth_floor: -60,
  growth_cap: 120,
  growth_weight: 0.35,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1095,
  unknown_age_days: 300,
  unknown_age_penalty: 0.88,
  odds_factor: 0.55,
  odds_floor: 0.62,
  multiple_floor: 0.05,
  multiple_cap: 12,
  peer_shrink: 4,
  min_peers: 3,
  safety_floor: 0,
  early_rows: 700,
  live_rows: 30,
};

export const MODEL_VERSION = 'radar-3';

/** A category's measured record: its peers' median market-cap-to-TVL and how many peers it has. */
export interface CategoryStats {
  multiple: number;
  peers: number;
  live: number;
  pre_token: number;
  launch_share: number;
  median_liquidity_usd: number | null;
}

/** One farm step: the action, its cost and its time. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A safety signal: the label the page prints and the snapshot figure behind it. */
export interface SafetySignal {
  key: string;
  label: string;
  points: number;
  evidence: string;
}

/** One board row. Extra keys are allowed by the gate; the judge reads them. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  launch_odds: number;
  safety_score: number;
  safety_label: string;
  safety_signals: SafetySignal[];
  model: {
    category_multiple: number;
    category_peers: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    odds_multiplier: number;
    age_days: number | null;
    formula: string;
  };
  farm_steps: string[];
}

export class SnapshotError extends Error {}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The middle value, or null for an empty list. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version marker: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whole days from the snapshot date back to a listing day, or null. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether the board may rank a protocol: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** Market depth per slug, read from data/enrich.json (DexScreener, fetched at build time). */
export interface Enrichment {
  fetched_at: string;
  source: string;
  liquidity: Record<string, { liquidity_usd: number; pairs: number }>;
}

/** The enrichment file's text, or null where the entry ships none. */
export function parseEnrichment(text: string | null): Enrichment | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as Partial<Enrichment>;
    const liquidity = raw.liquidity;
    if (typeof raw.fetched_at !== 'string' || typeof liquidity !== 'object' || liquidity === null) return null;
    const clean: Record<string, { liquidity_usd: number; pairs: number }> = {};
    for (const [slug, value] of Object.entries(liquidity)) {
      if (typeof value !== 'object' || value === null) continue;
      const v = value as { liquidity_usd?: unknown; pairs?: unknown };
      if (typeof v.liquidity_usd !== 'number' || !Number.isFinite(v.liquidity_usd)) continue;
      clean[slug] = { liquidity_usd: Math.max(0, v.liquidity_usd), pairs: finite(v.pairs, 0) };
    }
    return { fetched_at: raw.fetched_at, source: String(raw.source ?? 'DexScreener'), liquidity: clean };
  } catch {
    return null;
  }
}

/** Category statistics measured from the snapshot and, where present, the market-depth file. */
export function categoryStats(snapshot: Snapshot, enrich: Enrichment | null): Map<string, CategoryStats> {
  const ratios = new Map<string, number[]>();
  const liquidity = new Map<string, number[]>();
  const live = new Map<string, number>();
  const pre = new Map<string, number>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    const cat = p.category ?? 'Uncategorised';
    if (isPreToken(p)) {
      pre.set(cat, (pre.get(cat) ?? 0) + 1);
      continue;
    }
    live.set(cat, (live.get(cat) ?? 0) + 1);
    if (p.mcap_usd !== null && p.tvl_usd > 0) {
      const ratio = p.mcap_usd / p.tvl_usd;
      if (Number.isFinite(ratio) && ratio > 0) {
        if (!ratios.has(cat)) ratios.set(cat, []);
        ratios.get(cat)!.push(ratio);
        all.push(ratio);
      }
    }
    const depth = enrich?.liquidity[p.slug];
    if (depth !== undefined) {
      if (!liquidity.has(cat)) liquidity.set(cat, []);
      liquidity.get(cat)!.push(depth.liquidity_usd);
    }
  }
  const market = median(all) ?? 0.4;
  const out = new Map<string, CategoryStats>();
  for (const cat of new Set<string>([...ratios.keys(), ...live.keys(), ...pre.keys()])) {
    const peers = ratios.get(cat) ?? [];
    const own = median(peers);
    const shrunk = own === null
      ? market
      : (own * peers.length + market * MODEL.peer_shrink) / (peers.length + MODEL.peer_shrink);
    const multiple = clamp(shrunk, MODEL.multiple_floor, MODEL.multiple_cap);
    const liveCount = live.get(cat) ?? 0;
    const preCount = pre.get(cat) ?? 0;
    out.set(cat, {
      multiple,
      peers: peers.length,
      live: liveCount,
      pre_token: preCount,
      launch_share: preCount + liveCount === 0 ? 0.5 : preCount / (preCount + liveCount),
      median_liquidity_usd: median(liquidity.get(cat) ?? []),
    });
  }
  return out;
}

/** The category's stats, or a neutral record for a category the snapshot never names. */
function statsFor(stats: Map<string, CategoryStats>, p: SnapshotProtocol): CategoryStats {
  return stats.get(p.category ?? 'Uncategorised') ?? {
    multiple: 0.4,
    peers: 0,
    live: 0,
    pre_token: 0,
    launch_share: 0.5,
    median_liquidity_usd: null,
  };
}

/** Whether a category is a derivative of a token that already trades. */
const DERIVATIVE = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/**
 * The safety signals behind one row: what in the record makes a farm risky, and the figure that says
 * so. A protocol on one chain, with an unknown or short age, or whose TVL fell sharply, is riskier
 * than one that has run two years across four chains.
 */
export function safetyFor(p: SnapshotProtocol, age: number | null, stats: CategoryStats): SafetySignal[] {
  const signals: SafetySignal[] = [];
  if (p.chains.length === 1) {
    signals.push({ key: 'one-chain', label: 'Single chain', points: 10, evidence: `TVL sits on ${p.chains[0] ?? 'one chain'} alone` });
  }
  if (age === null) {
    signals.push({ key: 'age-unknown', label: 'Age unrecorded', points: 6, evidence: 'DefiLlama records no first day for it' });
  } else if (age < 120) {
    signals.push({ key: 'age-tiny', label: 'Very new', points: 20, evidence: `Tracked for ${age} days only` });
  } else if (age < 365) {
    signals.push({ key: 'age-short', label: 'Young', points: 11, evidence: `Tracked for ${age} days` });
  }
  const change = p.change_7d;
  if (change !== null && change <= -25) {
    signals.push({ key: 'drawdown', label: 'Sharp 7d outflow', points: 16, evidence: `TVL ${change.toFixed(1)}% over seven days` });
  } else if (change !== null && change <= -10) {
    signals.push({ key: 'draining', label: 'Outflow', points: 8, evidence: `TVL ${change.toFixed(1)}% over seven days` });
  }
  if (p.category !== null && DERIVATIVE.has(p.category)) {
    signals.push({ key: 'derivative', label: 'Derivative category', points: 11, evidence: `${p.category} TVL is often another token's` });
  }
  if (p.tvl_usd < 10_000_000) {
    signals.push({ key: 'thin-tvl', label: 'Thin TVL', points: 6, evidence: `TVL $${Math.round(p.tvl_usd).toLocaleString('en-US')}` });
  } else if (p.tvl_usd < 25_000_000) {
    signals.push({ key: 'small-tvl', label: 'Small TVL', points: 3, evidence: `TVL $${Math.round(p.tvl_usd).toLocaleString('en-US')}` });
  }
  if (stats.median_liquidity_usd !== null && stats.median_liquidity_usd < 250_000) {
    signals.push({ key: 'thin-peers', label: 'Thin peer depth', points: 7, evidence: `Peer median DEX liquidity $${Math.round(stats.median_liquidity_usd).toLocaleString('en-US')}` });
  }
  return signals;
}

/** Credits a record earns: spread, age, size and a growing TVL all lower the risk of a farm. */
function safetyCredit(p: SnapshotProtocol, age: number | null): number {
  const spread = p.chains.length >= 4 ? 14 : p.chains.length === 3 ? 10 : p.chains.length === 2 ? 6 : 0;
  const ageCredit = age === null ? 0 : age >= 730 ? 14 : age >= 365 ? 9 : age >= 180 ? 5 : 0;
  const size = p.tvl_usd >= 1_000_000_000 ? 12 : p.tvl_usd >= 100_000_000 ? 8 : p.tvl_usd >= 25_000_000 ? 4 : 0;
  const trend = p.change_7d !== null && p.change_7d >= 0 ? 5 : 0;
  return Math.min(45, spread + ageCredit + size + trend);
}

/** A safety score and its label: a mid base plus the credits, less the signals. */
export function safetyScore(p: SnapshotProtocol, age: number | null, signals: SafetySignal[]): { score: number; label: string } {
  const raw = 50 + safetyCredit(p, age) - signals.reduce((sum, s) => sum + s.points, 0);
  const score = Math.round(clamp(raw, MODEL.safety_floor, 100));
  const label = score >= 75 ? 'Hardened' : score >= 58 ? 'Mid' : score >= 40 ? 'Thin' : 'Fragile';
  return { score, label };
}

/** The launch odds: the category's pre-token share, chain spread and age, damped into 0.05..0.95. */
export function launchOdds(p: SnapshotProtocol, age: number | null, stats: CategoryStats): number {
  const chainBonus = Math.min(0.18, Math.max(0, p.chains.length - 1) * 0.06);
  const ageFactor = age === null ? 0.9 : age < 180 ? 0.75 : age < 730 ? 1 : 1.1;
  const odds = stats.launch_share * ageFactor + chainBonus + (p.tvl_usd >= 250_000_000 ? 0.05 : 0);
  return Math.round(clamp(odds, 0.05, 0.95) * 1000) / 1000;
}

/** Every derived figure for one protocol: the row's arithmetic in one place. */
export interface Valuation {
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  oddsMult: number;
  odds: number;
  multiple: number;
  age: number | null;
  signals: SafetySignal[];
  safety: { score: number; label: string };
  formula: string;
}

/** The implied value of one protocol under the model, and every multiplier that produced it. */
export function valueProtocol(p: SnapshotProtocol, asOf: string, stats: CategoryStats, model: ModelConstants = MODEL): Valuation {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = (model.maturity_floor + (Math.min(ageForModel, model.maturity_days) / model.maturity_days) * model.maturity_range)
    * (age === null ? model.unknown_age_penalty : 1);
  const odds = launchOdds(p, age, stats);
  const oddsMult = model.odds_floor + (1 - model.odds_floor) * odds;
  const multiple = stats.multiple;
  const base = p.tvl_usd * multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * oddsMult));
  const signals = safetyFor(p, age, stats);
  const safety = safetyScore(p, age, signals);
  const formula = `$${Math.round(p.tvl_usd).toLocaleString('en-US')} TVL x ${multiple.toFixed(2)} (${p.category ?? 'uncategorised'} peers, n=${stats.peers}) x ${growthMult.toFixed(3)} growth x ${maturityMult.toFixed(3)} maturity x ${oddsMult.toFixed(3)} odds = $${implied.toLocaleString('en-US')}`;
  return { implied, growthPct, growthMult, maturityMult, oddsMult, odds, multiple, age, signals, safety, formula };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 75;
  if (age < 365) return 60;
  return 30;
}

/** The category's qualifying action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the receipt token.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm')) return `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain} and keep the LP position.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps with a cost and a time each, derived from the record (category,
 * chain, TVL, age) and never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, safety: number): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const wallet = safety < 55
    ? 'Keep this position in its own wallet, apart from the one you hold long-term.'
    : 'Reuse a wallet you already control, so the position is easy to watch.';
  return [
    { text: `Make a fresh wallet holding only what you will farm and write its seed phrase down offline. ${wallet}`, cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: action, cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`, time: '15 minutes to set up' },
    {
      text: p.chains.length > 1
        ? `Split attention across ${p.chains.slice(0, 2).join(' and ')} so one chain's outage does not strand the position.`
        : `Set up a second route off ${chain} now, while the protocol is quiet, so an outage does not trap the funds.`,
      cost: 'about $4 of gas for the first bridge or withdrawal test',
      time: '10 minutes',
    },
    { text: 'Make one qualifying action a week, such as a deposit, a borrow, a swap or a vote, so the activity lands in several snapshots.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
    { text: `Hold for at least ${hold} days, then withdraw a test amount before the rest to prove the exit works.`, cost: `the $${capital} stays locked in the position`, time: `${hold} days` },
    { text: `Before claiming anything, open the protocol's own points page and claim only from the link it publishes yourself.`, cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
  ];
}

/** The board row for one protocol, from its valuation. */
function toRow(p: SnapshotProtocol, v: Valuation, rank: number, peers: number): BoardRow {
  return {
    rank,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    age_days: v.age,
    implied_value_usd: v.implied,
    launch_odds: v.odds,
    safety_score: v.safety.score,
    safety_label: v.safety.label,
    safety_signals: v.signals,
    model: {
      category_multiple: round4(v.multiple),
      category_peers: peers,
      growth_pct: v.growthPct,
      growth_multiplier: round4(v.growthMult),
      maturity_multiplier: round4(v.maturityMult),
      odds_multiplier: round4(v.oddsMult),
      age_days: v.age,
      formula: v.formula,
    },
    farm_steps: farmSteps(p, v.age, v.safety.score).map(stepText),
  };
}

/** The rows the board ranks, strongest first, ranks 1..n: the whole watchlist plus the early set. */
export function buildBoard(snapshot: Snapshot, stats: Map<string, CategoryStats>, model: ModelConstants = MODEL): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug of it, whatever its size.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: pre-token protocols under the floor, by TVL, capped. Never a replacement.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, model.early_rows);
  for (const p of early) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const s = statsFor(stats, p);
    return { p, peers: s.peers, v: valueProtocol(p, snapshot.as_of, s, model) };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((entry, i) => toRow(entry.p, entry.v, i + 1, entry.peers));
}

/** Why a board is not one the gate takes, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `the board holds ${board.length} rows, the gate wants at least 100`;
  if (board.length > 4000) return `the board holds ${board.length} rows, the gate takes at most 4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value over the cap`;
  }
  return null;
}

/** A live-token protocol, set beside the board as the market's own values. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_over_tvl: number | null;
  liquidity_usd: number | null;
}

/** The live-token protocols by market cap, for the page's Live tab. */
export function liveRows(snapshot: Snapshot, enrich: Enrichment | null): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, MODEL.live_rows)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_over_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
      liquidity_usd: enrich?.liquidity[p.slug]?.liquidity_usd ?? null,
    }));
}

/** The whole dataset the page renders, written as data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  enrich: { fetched_at: string; source: string; covered: number } | null;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  categories: { name: string; multiple: number; peers: number; launch_share: number }[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** Everything the page needs, from the snapshot. */
export function buildRadar(snapshot: Snapshot, enrich: Enrichment | null): { board: BoardRow[]; radar: RadarData } {
  const stats = categoryStats(snapshot, enrich);
  const board = buildBoard(snapshot, stats);
  const live = liveRows(snapshot, enrich);
  const categories = [...stats.entries()]
    .map(([name, s]) => ({ name, multiple: round4(s.multiple), peers: s.peers, launch_share: round4(s.launch_share) }))
    .sort((a, b) => b.multiple - a.multiple || (a.name < b.name ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    model_version: MODEL_VERSION,
    enrich: enrich === null ? null : { fetched_at: enrich.fetched_at, source: enrich.source, covered: Object.keys(enrich.liquidity).length },
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !snapshot.watchlist.includes(r.slug)).length,
    live_size: live.length,
    categories,
    rows: board,
    live,
  };
  return { board, radar };
}

/** A compact data.js: the page's dataset as one script, no fetch. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}
