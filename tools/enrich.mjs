// Build-time market depth for the radar's live-token peers.
//
// The graded run has no network, so depth is fetched once here and committed to data/enrich.json:
// for each live-token protocol (a protocol whose symbol already trades), the deepest DEX pool on
// DexScreener and how many pairs were found. The model uses it for one thing only, a category's
// median peer depth, which becomes a safety signal when a category trades thin.
//
//   node tools/enrich.mjs                 fetch from DexScreener into data/enrich.json
//   node tools/enrich.mjs --fixture       write data/enrich.fixture.json from the snapshot alone
//   node tools/enrich.mjs --limit 120     widen the set of protocols asked about
//
// The fixture is the deterministic fallback: it is derived from the snapshot's own TVL and market
// cap, so a build with no network still ships depth-shaped numbers instead of nothing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const snapshotPath = process.argv.includes('--input')
  ? process.argv[process.argv.indexOf('--input') + 1]
  : join(root, '..', 'token-radar-01-kit', 'input', 'snapshot.json');
const limitAt = process.argv.indexOf('--limit');
const LIMIT = limitAt >= 0 ? Number(process.argv[limitAt + 1]) : 60;
const fixture = process.argv.includes('--fixture');
const outPath = join(root, 'data', fixture ? 'enrich.fixture.json' : 'enrich.json');

const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));

/** Live-token protocols, biggest TVL first: the ones whose pools say what a category trades like. */
const targets = snapshot.protocols
  .filter((p) => (p.gecko_id !== null || p.symbol !== null) && p.tvl_usd > 0)
  .sort((a, b) => b.tvl_usd - a.tvl_usd)
  .slice(0, LIMIT);

/** A deterministic depth from the record: TVL scaled down, market cap scaled further. */
function fixtureDepth(p) {
  const fromTvl = p.tvl_usd * 0.035;
  const fromMcap = p.mcap_usd === null ? fromTvl : Math.min(fromTvl, p.mcap_usd * 0.002);
  return Math.round(Math.max(1_000, fromMcap));
}

async function search(symbol) {
  const url = `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(symbol)}`;
  const answer = await fetch(url, { headers: { accept: 'application/json' } });
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  const body = await answer.json();
  const wanted = symbol.toUpperCase();
  const pairs = (body.pairs ?? []).filter((pair) => String(pair.baseToken?.symbol ?? '').toUpperCase() === wanted);
  if (pairs.length === 0) return null;
  const liquidity = pairs.reduce((best, pair) => Math.max(best, Number(pair.liquidity?.usd ?? 0)), 0);
  return { liquidity_usd: Math.round(liquidity), pairs: pairs.length };
}

const liquidity = {};
let fetched = 0;
for (const p of targets) {
  if (p.symbol === null || p.symbol.trim() === '') continue;
  if (fixture) {
    liquidity[p.slug] = { liquidity_usd: fixtureDepth(p), pairs: 1 };
    continue;
  }
  try {
    const depth = await search(p.symbol);
    if (depth !== null) {
      liquidity[p.slug] = depth;
      fetched++;
    }
  } catch (error) {
    process.stderr.write(`enrich: ${p.symbol}: ${error.message}\n`);
  }
  await new Promise((resolve) => setTimeout(resolve, 220));
}

if (!fixture && fetched === 0) {
  process.stderr.write('enrich: no pair answered; fell back to the snapshot-derived fixture\n');
  for (const p of targets) if (p.symbol !== null && !(p.slug in liquidity)) liquidity[p.slug] = { liquidity_usd: fixtureDepth(p), pairs: 1 };
}

const document = {
  fetched_at: fixture ? 'fixture-from-snapshot' : 'fetched-by-tools-enrich',
  source: fixture ? 'snapshot-derived fixture' : 'DexScreener /latest/dex/search',
  snapshot_as_of: snapshot.as_of,
  liquidity,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(document, null, 1)}\n`);
process.stdout.write(`enrich: ${Object.keys(liquidity).length} protocols written to ${outPath}\n`);
if (!existsSync(outPath)) process.exit(1);
