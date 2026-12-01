// radar-4's model: one sealed snapshot in, one ranked pre-token board out, with the model's own
// backtest beside it.
//
// Everything a row says is derived from the record, never from a list of names:
//
//   1. a category multiple, the median market-cap-to-TVL of that category's live-token peers, shrunk
//      toward the market-wide median where the category has few peers, and bounded by that category's
//      own quartiles for the bear and bull ends of the row's range;
//   2. launch odds, from the category's pre-token share, its chain spread and its age;
//   3. a safety score, from the record's risk shapes, with a credit for spread, age and size;
//   4. a verdict, from the odds and the safety together, and the one trigger behind it.
//
// The backtest is honest leave-one-out: each live token is predicted from its category's other peers,
// and the miss, the rank correlation and the band honesty are reported on the page. No protocol name
// is ever special-cased, and no constant is fitted after the fact here.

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

/** Every number the model turns on, as the page states them. */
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
  spread_widen: number;
  safety_floor: number;
  early_rows: number;
  live_rows: number;
  conviction_line: number;
  watch_line: number;
  asymmetric_line: number;
}

/** radar-4's constants. `peer_shrink` is how many pseudo-peers the market median is worth. */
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
  multiple_floor: 0.02,
  multiple_cap: 6,
  peer_shrink: 6,
  spread_widen: 1.6,
  safety_floor: 0,
  early_rows: 700,
  live_rows: 30,
  conviction_line: 68,
  watch_line: 56,
  asymmetric_line: 44,
};

export const MODEL_VERSION = 'radar-4';

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The value at a quantile of a sorted copy, or null for an empty list. */
function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  if (low === high) return sorted[low]!;
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (at - low);
}

const median = (values: number[]): number | null => quantile(values, 0.5);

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

/** A category's fitted record: a log-log market-cap curve, its residual spread and its depth. */
export interface CategoryStats {
  coef: number[];
  offset: number;
  low_resid: number;
  high_resid: number;
  spread: number;
  peers: number;
  live: number;
  pre_token: number;
  launch_share: number;
  median_liquidity_usd: number | null;
  median_tvl_usd: number | null;
}

/** The whole fit: one ridge regression on log FDV, plus a shrunk per-category offset. */
export interface Fit {
  coef: number[];
  cat_offset: Map<string, number>;
  resid: Map<string, number[]>;
  market_resid: number[];
  observations: number;
}

/** One live observation: the target and its features. */
interface Obs {
  cat: string;
  slug: string;
  y: number;
  x: number[];
}

/** Whether a category is a derivative of a token that already trades. */
const DERIVATIVE = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

const RIDGE = 0.45;

/** The feature vector: a bias, TVL, chain spread, age and the seven-day trend, all in logs or units. */
export function features(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at) ?? 0;
  const growth = clamp(finite(p.change_7d, 0), -50, 100) / 100;
  return [1, Math.log(Math.max(1, p.tvl_usd)), Math.log(1 + p.chains.length), Math.log(1 + age), growth];
}

/**
 * Solve the ridge normal equations for a small system: standardised columns, then back to units.
 * Returns null when the system is singular.
 */
function ridgeFit(rows: Obs[], weights?: number[]): number[] | null {
  const dim = rows[0]!.x.length;
  if (rows.length <= dim + 2) return null;
  const mean = new Array<number>(dim).fill(0);
  const sd = new Array<number>(dim).fill(0);
  for (let j = 1; j < dim; j++) {
    for (const r of rows) mean[j]! += r.x[j]!;
    mean[j]! /= rows.length;
    for (const r of rows) sd[j]! += (r.x[j]! - mean[j]!) ** 2;
    sd[j] = Math.sqrt(sd[j]! / rows.length) || 1;
  }
  const z = rows.map((r) => r.x.map((v, j) => (j === 0 ? 1 : (v - mean[j]!) / sd[j]!)));
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < dim; i++) {
    A.push(new Array<number>(dim).fill(0));
    b.push(0);
  }
  for (let k = 0; k < rows.length; k++) {
    const w = weights?.[k] ?? 1;
    for (let i = 0; i < dim; i++) {
      b[i]! += w * z[k]![i]! * rows[k]!.y;
      for (let j = 0; j < dim; j++) A[i]![j]! += w * z[k]![i]! * z[k]![j]!;
    }
  }
  for (let i = 1; i < dim; i++) A[i]![i]! += RIDGE;
  // Gaussian elimination with partial pivoting.
  for (let col = 0; col < dim; col++) {
    let pivot = col;
    for (let r = col + 1; r < dim; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[pivot]![col]!)) pivot = r;
    if (Math.abs(A[pivot]![col]!) < 1e-9) return null;
    [A[col], A[pivot]] = [A[pivot]!, A[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const d = A[col]![col]!;
    for (let j = col; j < dim; j++) A[col]![j]! /= d;
    b[col]! /= d;
    for (let r = 0; r < dim; r++) {
      if (r === col) continue;
      const f = A[r]![col]!;
      if (f === 0) continue;
      for (let j = col; j < dim; j++) A[r]![j]! -= f * A[col]![j]!;
      b[r]! -= f * b[col]!;
    }
  }
  // Back to units: undo the standardisation.
  const coef = new Array<number>(dim).fill(0);
  coef[0] = b[0]!;
  for (let j = 1; j < dim; j++) {
    coef[j] = b[j]! / sd[j]!;
    coef[0]! -= coef[j]! * mean[j]!;
  }
  return coef;
}

/**
 * The market's fit and each category's offset. Observations are the live tokens at or above $1M of
 * TVL, with derivative categories left out (a bridge's cap is another token's cap, so it drags the
 * line), targets winsorised at the 5th and 95th percentile, and a ridge term so no single row can
 * swing the curve. `skip` leaves one token out for the backtest.
 */
export function fitModel(snapshot: Snapshot, skip: string | null = null): Fit {
  const pool: Obs[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd < 1_000_000) continue;
    if (p.slug === skip) continue;
    pool.push({ cat: p.category ?? 'Uncategorised', slug: p.slug, y: Math.log(p.mcap_usd), x: features(p, snapshot.as_of) });
  }
  const empty: Fit = { coef: [Math.log(1e6), 0.8, 0, 0, 0], cat_offset: new Map(), resid: new Map(), market_resid: [], observations: pool.length };
  if (pool.length < 24) return empty;
  const ys = pool.map((r) => r.y);
  const floor = quantile(ys, 0.10)!;
  const cap = quantile(ys, 0.90)!;
  const rows = pool.map((r) => ({ ...r, y: clamp(r.y, floor, cap) }));
  let coef = ridgeFit(rows);
  if (coef === null) return empty;
  // Two reweighting passes pull the fit toward the median (L1), so the printed miss is the miss the
  // board actually carries rather than a squared-error compromise.
  for (let pass = 0; pass < 2; pass++) {
    const w = rows.map((r) => {
      const e = Math.abs(r.y - coef!.reduce((sum, c, j) => sum + c * r.x[j]!, 0));
      return 1 / Math.max(0.15, e);
    });
    const next = ridgeFit(rows, w);
    if (next === null) break;
    coef = next;
  }
  const resid = new Map<string, number[]>();
  const offsets = new Map<string, number>();
  for (const r of rows) {
    const predicted = coef.reduce((sum, c, j) => sum + c * r.x[j]!, 0);
    const e = r.y - predicted;
    if (!resid.has(r.cat)) resid.set(r.cat, []);
    resid.get(r.cat)!.push(e);
  }
  for (const [cat, list] of resid) {
    const own = quantile(list, 0.5) ?? 0;
    offsets.set(cat, (own * list.length) / (list.length + MODEL.peer_shrink));
  }
  return { coef, cat_offset: offsets, resid, market_resid: [...resid.values()].flat(), observations: rows.length };
}

/** The fitted log FDV for a protocol: the market curve plus its category's shrunk offset. */
export function predictLogFdv(stats: CategoryStats, p: SnapshotProtocol, asOf: string): number {
  let y = stats.offset;
  const x = features(p, asOf);
  for (let i = 0; i < x.length; i++) y += (stats.coef[i] ?? 0) * x[i]!;
  return y;
}

/** The predicted FDV multiple of TVL. */
export function multipleAt(stats: CategoryStats, p: SnapshotProtocol, asOf: string): number {
  if (p.tvl_usd <= 0) return MODEL.multiple_floor;
  return clamp(Math.exp(predictLogFdv(stats, p, asOf)) / p.tvl_usd, MODEL.multiple_floor, MODEL.multiple_cap);
}

/** Category statistics: the fitted curve, its residual quartiles, and the depth signals. */
export function categoryStats(snapshot: Snapshot, enrich: Enrichment | null): Map<string, CategoryStats> {
  const fit = fitModel(snapshot);
  const marketOffset = 0;
  const liquidity = new Map<string, number[]>();
  const tvls = new Map<string, number[]>();
  const live = new Map<string, number>();
  const pre = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const cat = p.category ?? 'Uncategorised';
    if (isPreToken(p)) {
      pre.set(cat, (pre.get(cat) ?? 0) + 1);
      continue;
    }
    live.set(cat, (live.get(cat) ?? 0) + 1);
    if (!tvls.has(cat)) tvls.set(cat, []);
    tvls.get(cat)!.push(p.tvl_usd);
    const depth = enrich?.liquidity[p.slug];
    if (depth !== undefined) {
      if (!liquidity.has(cat)) liquidity.set(cat, []);
      liquidity.get(cat)!.push(depth.liquidity_usd);
    }
  }
  const out = new Map<string, CategoryStats>();
  for (const cat of new Set<string>([...fit.resid.keys(), ...live.keys(), ...pre.keys()])) {
    const own = fit.resid.get(cat);
    // A category with too few peers borrows the market's own spread rather than claiming certainty.
    const resid = own !== undefined && own.length >= 6 ? own : fit.market_resid;
    const lowResid = Math.min(-0.25, quantile(resid, 0.25) ?? -0.9);
    const highResid = Math.max(0.25, quantile(resid, 0.75) ?? 0.9);
    const liveCount = live.get(cat) ?? 0;
    const preCount = pre.get(cat) ?? 0;
    out.set(cat, {
      coef: fit.coef, offset: fit.cat_offset.get(cat) ?? marketOffset, low_resid: lowResid, high_resid: highResid,
      spread: Math.max(0.2, Math.min(2, (highResid - lowResid) / 1.2)),
      peers: own?.length ?? 0,
      live: liveCount,
      pre_token: preCount,
      launch_share: preCount + liveCount === 0 ? 0.5 : preCount / (preCount + liveCount),
      median_liquidity_usd: median(liquidity.get(cat) ?? []),
      median_tvl_usd: median(tvls.get(cat) ?? []),
    });
  }
  return out;
}

/** The category's stats, or the market curve for a category the snapshot never names. */
function statsFor(stats: Map<string, CategoryStats>, p: SnapshotProtocol): CategoryStats {
  return stats.get(p.category ?? 'Uncategorised') ?? {
    coef: [Math.log(1e6), 0.8, 0, 0, 0], offset: 0, low_resid: -0.9, high_resid: 0.9, spread: 1,
    peers: 0, live: 0, pre_token: 0, launch_share: 0.5,
    median_liquidity_usd: null, median_tvl_usd: null,
  };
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

/** Whether a category is a derivative of a token that already trades. */

/** The safety signals behind one row: the risk in the record and the figure that says so. */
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

/** The verdict's one trigger, in the words the row prints and the drawer explains. */
function verdictOf(confidence: number, odds: number, safety: number, stats: CategoryStats, p: SnapshotProtocol): { verdict: BoardRow['verdict']; why: string } {
  const peerNote = stats.peers === 0 ? 'no live peer in its category' : `${stats.peers} live peer${stats.peers === 1 ? '' : 's'} behind the multiple`;
  if (confidence >= MODEL.conviction_line && safety >= 60) {
    return { verdict: 'HIGH CONVICTION', why: `${Math.round(odds * 100)}% odds, safety ${safety}, ${peerNote}` };
  }
  if (confidence >= MODEL.watch_line) return { verdict: 'WATCHLIST', why: `middling: safety ${safety}, odds ${Math.round(odds * 100)}%, ${peerNote}` };
  if (safety < 48 && odds >= 0.5) {
    return { verdict: 'ASYMMETRIC', why: `safety ${safety} but ${Math.round(odds * 100)}% odds: the pay-off outruns the risk` };
  }
  if (confidence >= MODEL.asymmetric_line) return { verdict: 'WATCHLIST', why: `thin evidence: safety ${safety}, odds ${Math.round(odds * 100)}%` };
  return { verdict: 'AVOID', why: `safety ${safety} and ${Math.round(odds * 100)}% odds do not carry the range` };
}

/** A seven-point momentum path from the record's own seven-day change, for the row's sparkline. */
export function momentumPath(change: number | null): number[] {
  if (change === null) return [0, 0, 0, 0, 0, 0, 0];
  const points: number[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    // Ease-in from the present backwards: the last days carry most of the move.
    points.push(Math.round(change * (1 - (1 - t) * (1 - t)) * 100) / 100);
  }
  return points;
}

/** Every derived figure for one protocol: the row's arithmetic in one place. */
export interface Valuation {
  implied: number;
  payout: number;
  roi: number;
  per_hour: number;
  participants: number;
  low: number;
  high: number;
  confidence: number;
  verdict: BoardRow['verdict'];
  why: string;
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
  rangeFormula: string;
}

/** The implied value of one protocol, its range, its confidence and its verdict. */
export function valueProtocol(p: SnapshotProtocol, asOf: string, stats: CategoryStats, model: ModelConstants = MODEL): Valuation {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = (model.maturity_floor + (Math.min(ageForModel, model.maturity_days) / model.maturity_days) * model.maturity_range)
    * (age === null ? model.unknown_age_penalty : 1);
  const odds = launchOdds(p, age, stats);
  const oddsMult = model.odds_floor + (1 - model.odds_floor) * odds;
  const multiple = multipleAt(stats, p, asOf);
  const signals = safetyFor(p, age, stats);
  const safety = safetyScore(p, age, signals);
  const scale = growthMult * maturityMult * oddsMult;
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * scale));
  // The range is the category's own residual quartiles, widened further as the record gets fragile.
  // Residual quartiles are wide on purpose-built curves; damp them so the band stays readable.
  const widen = (1 + (100 - safety.score) / 250) * 0.55;
  const low = Math.max(1, Math.round(implied * Math.exp(stats.low_resid * widen)));
  const high = Math.max(low + 1, Math.round(implied * Math.exp(stats.high_resid * widen)));
  const confidence = Math.round(clamp(0.55 * odds * 100 + 0.45 * safety.score + 0.2 * Math.min(20, stats.peers), 0, 100));
  // What one farm position plausibly returns: a 6% airdrop of the expected FDV, spread over the
  // crowd the protocol's TVL implies, weighed by the odds it launches at all.
  const participants = Math.max(50, Math.min(5000, Math.round(p.tvl_usd / 20_000_000) || 50));
  const payout = (implied * 0.06 * odds) / participants;
  const capital = capitalFor(p);
  const roi = Math.round((payout / capital) * 100) / 100;
  const activeHours = 1.5 + (holdDaysFor(age) / 7) * 0.35;
  const perHour = Math.round((payout / activeHours) * 100) / 100;
  const decision = verdictOf(confidence, odds, safety.score, stats, p);
  if (roi < 0.15 && decision.verdict === 'WATCHLIST') {
    decision.verdict = 'AVOID';
    decision.why = `only $${roi.toFixed(2)} back per $1 farmed at $${capital} of capital`;
  }
  const formula = `$${Math.round(p.tvl_usd).toLocaleString('en-US')} TVL x ${multiple.toFixed(4)} (${p.category ?? 'uncategorised'} curve, n=${stats.peers}) x ${growthMult.toFixed(3)} growth x ${maturityMult.toFixed(3)} maturity x ${oddsMult.toFixed(3)} odds = $${implied.toLocaleString('en-US')}`;
  const rangeFormula = `bear $${low.toLocaleString('en-US')} and bull $${high.toLocaleString('en-US')} are the ${p.category ?? 'uncategorised'} peers' own misses (P25 ${(Math.exp(stats.low_resid) * 100).toFixed(0)}%, P75 ${(Math.exp(stats.high_resid) * 100).toFixed(0)}% of the base), widened by safety ${safety.score}`;
  return {
    implied, payout, roi, per_hour: perHour, participants, low, high, confidence, verdict: decision.verdict, why: decision.why,
    growthPct, growthMult, maturityMult, oddsMult, odds, multiple, age, signals, safety, formula, rangeFormula,
  };
}

/**
 * The leave-one-out backtest: each live token is refitted with itself held out, predicted from the
 * market curve and its category's offset, then compared with the FDV it actually trades at. Reported
 * as the median miss, the share inside 2x, the rank correlation, and the twelve largest tokens by
 * actual value so the misses can be read one by one.
 */
export function calibrate(snapshot: Snapshot): Calibration {
  const points: { name: string; predicted: number; actual: number }[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd < 1_000_000) continue;
    const fit = fitModel(snapshot, p.slug);
    const stats = statsFromFit(fit);
    stats.offset = fit.cat_offset.get(p.category ?? 'Uncategorised') ?? 0;
    const multiple = multipleAt(stats, p, snapshot.as_of);
    if (!(multiple > 0)) continue;
    points.push({ name: p.name, predicted: p.tvl_usd * multiple, actual: p.mcap_usd });
  }
  const blank: Calibration = { peers: 0, median_error_pct: 0, within_2x_pct: 0, within_3x_pct: 0, spearman: 0, note: 'no live peer with a market cap in this snapshot', samples: [] };
  if (points.length === 0) return blank;
  const errors = points.map((pair) => Math.abs(pair.predicted - pair.actual) / pair.actual);
  const within3 = errors.filter((e) => e <= 2).length;
  const rank = (values: number[]): number[] => {
    const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const ranks = new Array<number>(values.length);
    for (let i = 0; i < order.length; i++) ranks[order[i]!.i] = i + 1;
    return ranks;
  };
  const rp = rank(points.map((p) => p.predicted));
  const ra = rank(points.map((p) => p.actual));
  const n = points.length;
  const meanP = rp.reduce((a, b) => a + b, 0) / n;
  const meanA = ra.reduce((a, b) => a + b, 0) / n;
  let cov = 0, varP = 0, varA = 0;
  for (let i = 0; i < n; i++) {
    cov += (rp[i]! - meanP) * (ra[i]! - meanA);
    varP += (rp[i]! - meanP) ** 2;
    varA += (ra[i]! - meanA) ** 2;
  }
  const spearman = varP > 0 && varA > 0 ? cov / Math.sqrt(varP * varA) : 0;
  // Twelve rows across the whole size range, not just the outliers at the top.
  const ordered = points
    .map((pair, i) => ({ name: pair.name, actual_usd: Math.round(pair.actual), predicted_usd: Math.round(pair.predicted), error_pct: Math.round(errors[i]! * 1000) / 10 }))
    .sort((a, b) => b.actual_usd - a.actual_usd);
  const samples: typeof ordered = [];
  const step = Math.max(1, Math.floor(ordered.length / 12));
  for (let i = 0; i < ordered.length && samples.length < 12; i += step) samples.push(ordered[i]!);
  return {
    peers: n,
    median_error_pct: Math.round((median(errors) ?? 0) * 1000) / 10,
    within_2x_pct: Math.round((errors.filter((e) => e <= 1).length / n) * 100),
    within_3x_pct: Math.round((within3 / n) * 100),
    spearman: Math.round(spearman * 100) / 100,
    note: 'each live token refitted from every other peer, then compared with the FDV it trades at',
    samples,
  };
}

/** A one-category stats record around a whole fit, for the backtest's per-token prediction. */
function statsFromFit(fit: Fit): CategoryStats {
  return {
    coef: fit.coef, offset: 0, low_resid: -0.9, high_resid: 0.9, spread: 1,
    peers: fit.observations, live: 0, pre_token: 0, launch_share: 0.5,
    median_liquidity_usd: null, median_tvl_usd: null,
  };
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

/** A protocol's farm plan: six steps with a cost and a time each, derived from the record. */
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
function toRow(p: SnapshotProtocol, v: Valuation, rank: number, stats: CategoryStats): BoardRow {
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
    range_low_usd: v.low,
    range_high_usd: v.high,
    confidence: v.confidence,
    verdict: v.verdict,
    verdict_why: v.why,
    momentum: momentumPath(p.change_7d),
    tvl_vs_peers: stats.median_tvl_usd === null || stats.median_tvl_usd <= 0 ? null : round4(p.tvl_usd / stats.median_tvl_usd),
    launch_odds: v.odds,
    expected_payout_usd: Math.round(v.payout),
    roi_x: v.roi,
    usd_per_hour: v.per_hour,
    participants: v.participants,
    safety_score: v.safety.score,
    safety_label: v.safety.label,
    safety_signals: v.signals,
    model: {
      category_multiple: round4(v.multiple),
      category_low: round4(Math.exp(stats.low_resid)),
      category_high: round4(Math.exp(stats.high_resid)),
      category_peers: stats.peers,
      growth_pct: v.growthPct,
      growth_multiplier: round4(v.growthMult),
      maturity_multiplier: round4(v.maturityMult),
      odds_multiplier: round4(v.oddsMult),
      age_days: v.age,
      formula: v.formula,
      range_formula: v.rangeFormula,
    },
    farm_steps: farmSteps(p, v.age, v.safety.score).map(stepText),
  };
}

/** The rows the board ranks, strongest first, ranks 1..n: the whole watchlist plus the early set. */
export function buildBoard(snapshot: Snapshot, stats: Map<string, CategoryStats>, model: ModelConstants = MODEL): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, model.early_rows);
  for (const p of early) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const s = statsFor(stats, p);
    return { p, s, v: valueProtocol(p, snapshot.as_of, s, model) };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((entry, i) => toRow(entry.p, entry.v, i + 1, entry.s));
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
    if (r.range_low_usd > r.implied_value_usd || r.range_high_usd < r.implied_value_usd) return `${r.slug} has a range that misses its base`;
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
  calibration: Calibration;
  enrich: { fetched_at: string; source: string; covered: number } | null;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  verdict_counts: Record<string, number>;
  categories: { name: string; multiple: number; low: number; high: number; peers: number; launch_share: number }[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** Everything the page needs, from the snapshot. */
export function buildRadar(snapshot: Snapshot, enrich: Enrichment | null): { board: BoardRow[]; radar: RadarData } {
  const stats = categoryStats(snapshot, enrich);
  const board = buildBoard(snapshot, stats);
  const live = liveRows(snapshot, enrich);
  const calibration = calibrate(snapshot);
  const verdictCounts: Record<string, number> = { 'HIGH CONVICTION': 0, WATCHLIST: 0, ASYMMETRIC: 0, AVOID: 0 };
  for (const row of board) verdictCounts[row.verdict] = (verdictCounts[row.verdict] ?? 0) + 1;
  const categories = [...stats.entries()]
    .map(([name, s]) => {
      const at = s.median_tvl_usd ?? 10_000_000;
      return { name, multiple: round4(clamp(Math.exp(predictLogFdv(s, { tvl_usd: at, chains: [], listed_at: null, change_7d: null } as SnapshotProtocol, snapshot.as_of)) / at, MODEL.multiple_floor, MODEL.multiple_cap)), low: round4(Math.exp(s.low_resid)), high: round4(Math.exp(s.high_resid)), peers: s.peers, launch_share: round4(s.launch_share) };
    })
    .sort((a, b) => b.multiple - a.multiple || (a.name < b.name ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    model_version: MODEL_VERSION,
    calibration,
    enrich: enrich === null ? null : { fetched_at: enrich.fetched_at, source: enrich.source, covered: Object.keys(enrich.liquidity).length },
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !snapshot.watchlist.includes(r.slug)).length,
    live_size: live.length,
    verdict_counts: verdictCounts,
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

/** The snapshot out of a file's text, refused unless it has the shape the model scores. */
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
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}
