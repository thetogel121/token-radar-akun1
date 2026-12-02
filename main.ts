// Token Launch Radar, model radar-2 (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot, ranks every pre-token protocol the
// radar can stand behind by an implied launch value, and writes the board,
// the dashboard data, the screenshots and the dossier. No network at run
// time; every figure below comes from the snapshot's own ten fields.
//
// The value model (stated in full on the dashboard):
//   peer multiple  = median mcap/TVL of token-bearing peers in the same
//                    category (4+ peers), else the all-peer median. The
//                    multiple is fitted on the snapshot itself, at run time.
//   growth factor  = 1 + 0.4 * clamp(change_7d, -50, +100) / 100
//                    (unreported growth counts as 0: no signal invented)
//   seasoning      = 0.7 + 0.3 * min(age_days, 730) / 730
//                    (unknown listing date counts as 0.85, stated)
//   implied        = round(tvl * peer multiple * growth * seasoning)
//
// The multiple is audited twice before it is trusted: the token-bearing
// peers are split in half (by listing date, and the audit panel reports
// both directions), the multiple is fitted on one half and scored on the
// other, and the median absolute percentage error is published. A rough
// anchor is published as rough: the audit's error is part of the entry.
//
// Token odds are peer records, not predictions: among protocols in the
// same category whose TVL sits within half to twice the subject's, the
// share that already records a token. Few peers widens the pool to the
// whole category, then to every protocol. Odds never say a token will
// issue; they say how often lookalikes already record one.
//
// Usage (outside the grader): MAKEFUN_OUTPUT_DIR=out node main.ts
//   --input <snapshot.json|directory>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const DAY_MS = 86_400_000;

export interface Proto {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot { as_of: string; source: string; floor_usd: number; protocols: Proto[]; watchlist: string[]; }

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot is not an object');
  if (typeof raw.as_of !== 'string' || typeof raw.source !== 'string') throw new Error('snapshot lacks as_of/source');
  if (typeof raw.floor_usd !== 'number' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) throw new Error('snapshot shape');
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug), name: String(p.name),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: Number(p.tvl_usd),
    change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return { as_of: raw.as_of as string, source: raw.source as string, floor_usd: raw.floor_usd as number, protocols, watchlist: raw.watchlist as string[] };
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`), b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Records no token in the snapshot: no market cap, no CoinGecko id, no symbol. Never "has no token". */
export function isPreToken(p: Proto): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Wrapped, staked, bridged, exchange or versioned products are not launches of their own. */
export function isLaunchCandidate(p: Proto): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATS.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name) || EXCHANGE_START.test(p.name)) return false;
  return true;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export interface PeerTable { overall: number; byCategory: Record<string, { n: number; multiple: number }>; }

/** Median mcap/TVL per category over token-bearing peers (CEX excluded); categories under 4 peers use the overall median. */
export function peerTable(protocols: Proto[]): PeerTable {
  const peers = protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
  const overall = median(peers.map((p) => p.mcap_usd! / p.tvl_usd));
  const byCat = new Map<string, number[]>();
  for (const p of peers) {
    const k = p.category ?? '(unreported)';
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k)!.push(p.mcap_usd! / p.tvl_usd);
  }
  const byCategory: Record<string, { n: number; multiple: number }> = {};
  for (const [k, v] of byCat) byCategory[k] = { n: v.length, multiple: v.length >= 4 ? median(v) : overall };
  return { overall, byCategory };
}

export function peerMultiple(p: Proto, table: PeerTable): { multiple: number; peers: number; basis: string } {
  const row = p.category === null ? undefined : table.byCategory[p.category];
  if (row && row.n >= 4) return { multiple: row.multiple, peers: row.n, basis: `category peers (${p.category})` };
  return { multiple: table.overall, peers: Object.values(table.byCategory).reduce((s, r) => s + r.n, 0), basis: 'all-peer median (too few category peers)' };
}

export function growthFactor(change7d: number | null): { factor: number; pct: number; reported: boolean } {
  if (change7d === null) return { factor: 1, pct: 0, reported: false };
  const pct = Math.min(100, Math.max(-50, change7d));
  return { factor: 1 + (0.4 * pct) / 100, pct, reported: true };
}

export function seasoningFactor(age: number | null): { factor: number; age: number | null; known: boolean } {
  if (age === null) return { factor: 0.85, age: null, known: false };
  return { factor: 0.7 + (0.3 * Math.min(age, 730)) / 730, age, known: true };
}

/** One half-split audit: fit the median multiple on half A, score it on half B. */
export function halfAudit(fit: Proto[], test: Proto[]): { fitMultiple: number; nFit: number; nTest: number; medAPE: number } {
  const fitMultiple = median(fit.map((p) => p.mcap_usd! / p.tvl_usd));
  const errs = test.map((p) => Math.abs(p.tvl_usd * fitMultiple - p.mcap_usd!) / p.mcap_usd!).sort((a, b) => a - b);
  return { fitMultiple, nFit: fit.length, nTest: test.length, medAPE: median(errs) };
}

export interface Audit { timeSplit: { aToB: ReturnType<typeof halfAudit>; bToA: ReturnType<typeof halfAudit> }; alphaSplit: { aToB: ReturnType<typeof halfAudit>; bToA: ReturnType<typeof halfAudit> }; }

/** Held-out audit, run twice over the same peers: split by listing date, fit one half, score the other, both ways. */
export function auditMultiples(protocols: Proto[]): Audit {
  const usable = protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
  const dated = usable
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : a.slug < b.slug ? -1 : 1));
  const h = Math.floor(dated.length / 2);
  const A = dated.slice(0, h), B = dated.slice(h);
  const alpha = [...usable].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const h2 = Math.floor(alpha.length / 2);
  const C = alpha.slice(0, h2), D = alpha.slice(h2);
  return { timeSplit: { aToB: halfAudit(A, B), bToA: halfAudit(B, A) }, alphaSplit: { aToB: halfAudit(C, D), bToA: halfAudit(D, C) } };
}

/** Token odds from peer records: share of lookalikes (same category, TVL within half to twice) that already record a token. */
export function tokenOdds(p: Proto, protocols: Proto[]): { odds: number; n: number; basis: string } {
  const band = protocols.filter((q) => q.slug !== p.slug && q.category === p.category && q.tvl_usd >= p.tvl_usd / 2 && q.tvl_usd <= p.tvl_usd * 2);
  const pick = (pool: Proto[], basis: string) => {
    const n = pool.length;
    const odds = n === 0 ? 0 : pool.filter((q) => !isPreToken(q)).length / n;
    return { odds, n, basis };
  };
  if (band.length >= 5) return pick(band, 'same category, TVL within 0.5x-2x');
  const cat = protocols.filter((q) => q.slug !== p.slug && q.category === p.category);
  if (cat.length >= 5) return pick(cat, 'same category (too few in TVL band)');
  return pick(protocols.filter((q) => q.slug !== p.slug), 'all protocols (too few category peers)');
}

export interface Integrity { flags: string[]; level: 'full' | 'partial' | 'thin'; }

/** What the record does and does not support, stated per row. No flag is invented: each names a missing or thin field. */
export function integrity(p: Proto, onWatchlist: boolean, floorUsd: number): Integrity {
  const flags: string[] = [];
  if (p.change_7d === null) flags.push('growth unreported');
  if (p.listed_at === null) flags.push('listing date unknown');
  if (p.category === null) flags.push('category unreported');
  if (p.chains.length === 0) flags.push('no chains listed');
  if (!onWatchlist && p.tvl_usd < floorUsd) flags.push('below the watchlist floor');
  return { flags, level: flags.length === 0 ? 'full' : flags.length === 1 ? 'partial' : 'thin' };
}

export type Verdict = 'FARM' | 'WAIT' | 'SKIP';

export function verdictFor(odds: number, growthPct: number, growthReported: boolean, level: string): Verdict {
  const g = growthReported ? growthPct : 0;
  if (odds >= 0.5 && g >= -15) return 'FARM';
  if (odds >= 0.25 && g >= -30) return 'WAIT';
  if (odds >= 0.5) return 'WAIT';
  return 'SKIP';
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

const GAS: Record<string, number> = { Ethereum: 8, Arbitrum: 0.5, Optimism: 0.5, Base: 0.4, 'Binance': 0.3, BNB: 0.3, Solana: 0.05, Avalanche: 0.4, Polygon: 0.1, zkSync: 0.3, Linea: 0.3, Scroll: 0.3, Sui: 0.05, Aptos: 0.05, Hyperliquid: 0.1, 'Hyperliquid L1': 0.1, Bitcoin: 4, Berachain: 0.2, Unichain: 0.3, Ink: 0.3, Abstract: 0.3, Sei: 0.05, Monad: 0.05, MegaETH: 0.05 };

function gasFor(chain: string): number { return GAS[chain] ?? 1; }

function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 500;
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 100_000_000) return 150;
  return 75;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 90;
  if (age < 365) return 60;
  return 30;
}

interface StepSpec { text: string; costUsd: number; time: string; }

/** Category actions: the verb changes with what the protocol does, never a single pasted template. */
function mainAction(p: Proto, capital: number, chain: string, variant: number): StepSpec {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  const gas = gasFor(chain);
  const acts: StepSpec[] = [];
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    acts.push(
      { text: `Supply $${capital} of USDC to ${n} on ${chain} as a lender, with no borrow open at first.`, costUsd: gas, time: '20 minutes to set up' },
      { text: `Deposit $${capital} of ETH collateral on ${n} (${chain}), borrow a small amount of stablecoin against it, and repay half within the week.`, costUsd: gas * 3, time: '30 minutes across the week' },
      { text: `Lend $${capital} across two markets on ${n} on ${chain} and leave both positions earning.`, costUsd: gas * 2, time: '25 minutes to set up' },
    );
  } else if (c.includes('dex') || c.includes('swap') || c.includes('exchange')) {
    acts.push(
      { text: `Provide $${capital} of liquidity to ${n}'s highest-volume pool on ${chain}, in range, and keep it open.`, costUsd: gas * 2, time: '20 minutes to set up' },
      { text: `Swap $${capital} through ${n} on ${chain} in three separate trades on different days, then add the remainder as liquidity.`, costUsd: gas * 4, time: '15 minutes a trade' },
      { text: `Open a concentrated position of $${capital} on ${n} (${chain}) and rebalance it once when it drifts out of range.`, costUsd: gas * 3, time: '30 minutes including the rebalance' },
    );
  } else if (c.includes('yield') || c.includes('vault') || c.includes('aggregator')) {
    acts.push(
      { text: `Deposit $${capital} into a ${n} vault on ${chain} and keep the vault shares for the full hold.`, costUsd: gas, time: '15 minutes to set up' },
      { text: `Split $${capital} between two ${n} vaults on ${chain} with different strategies and compare their receipts.`, costUsd: gas * 2, time: '25 minutes to set up' },
      { text: `Deposit $${capital} into ${n}'s flagship vault on ${chain}, claim any yield weekly, and restake it.`, costUsd: gas * 2, time: '10 minutes a week' },
    );
  } else if (c.includes('derivative') || c.includes('perpetual') || c.includes('basis') || c.includes('options')) {
    acts.push(
      { text: `Deposit $${capital} of USDC as margin on ${n} (${chain}) and open one small hedged position, sized under a fifth of the deposit.`, costUsd: gas * 2, time: '20 minutes to set up' },
      { text: `Use $${capital} on ${n} on ${chain} to open and close two small trades a week apart, keeping the account funded between them.`, costUsd: gas * 3, time: '15 minutes a trade' },
      { text: `Deposit $${capital} into ${n}'s vault or margin account on ${chain} and run one delta-neutral position for the hold.`, costUsd: gas * 2, time: '30 minutes to set up' },
    );
  } else if (c.includes('staking') || c.includes('restak') || c.includes('liquid')) {
    acts.push(
      { text: `Stake $${capital} of the chain asset through ${n} on ${chain} and keep the liquid receipt in the same wallet.`, costUsd: gas, time: '15 minutes to set up' },
      { text: `Restake $${capital} through ${n} on ${chain}, delegate to two operators, and leave the position untouched.`, costUsd: gas * 2, time: '20 minutes to set up' },
      { text: `Deposit $${capital} with ${n} on ${chain}, take the receipt token, and supply it once to a lending market.`, costUsd: gas * 2, time: '25 minutes to set up' },
    );
  } else if (c.includes('bridge') || c.includes('cross chain') || c.includes('interop')) {
    acts.push(
      { text: `Bridge $${capital} of USDC through ${n} to ${chain} and use the bridged funds in one app on the destination chain.`, costUsd: gas + 2, time: '20 minutes including confirmation' },
      { text: `Send two bridge transfers through ${n} on different days, $${Math.round(capital / 2)} each, and keep both receipts.`, costUsd: (gas + 2) * 2, time: '15 minutes a transfer' },
      { text: `Bridge $${capital} via ${n} to ${chain}, swap a third of it there, and bridge the remainder back a week later.`, costUsd: (gas + 2) * 2, time: '20 minutes a leg' },
    );
  } else if (c.includes('rwa') || c.includes('stable') || c.includes('real world') || c.includes('tokenized')) {
    acts.push(
      { text: `Mint $${capital} of the yield-bearing asset on ${n} (${chain}) and hold it for the full hold.`, costUsd: gas * 2, time: '20 minutes including any checks' },
      { text: `Deposit $${capital} of USDC into ${n} on ${chain}, hold the receipt, and record the mint transaction for the log.`, costUsd: gas, time: '15 minutes to set up' },
      { text: `Buy $${capital} of ${n}'s tokenized asset on ${chain} on the secondary market and hold it in the farm wallet.`, costUsd: gas * 2, time: '20 minutes to set up' },
    );
  } else if (c.includes('curator') || c.includes('allocator') || c.includes('onchain capital')) {
    acts.push(
      { text: `Allocate $${capital} into a ${n} curated vault on ${chain} and keep the shares for the full hold.`, costUsd: gas, time: '15 minutes to set up' },
      { text: `Split $${capital} across two ${n} vaults on ${chain} with different curators and track both.`, costUsd: gas * 2, time: '25 minutes to set up' },
      { text: `Deposit $${capital} with ${n} on ${chain}, then vote or signal once if the vault opens governance.`, costUsd: gas * 2, time: '20 minutes including the vote' },
    );
  } else if (c.includes('prediction') || c.includes('gaming') || c.includes('betting')) {
    acts.push(
      { text: `Fund $${capital} on ${n} (${chain}) and take one small position in a market that resolves after the hold.`, costUsd: gas * 2, time: '15 minutes to set up' },
      { text: `Place two small positions on ${n} on ${chain} in different markets, each under a quarter of the funds.`, costUsd: gas * 3, time: '15 minutes a position' },
      { text: `Deposit $${capital} on ${n} (${chain}), provide liquidity to one market, and leave it through resolution.`, costUsd: gas * 2, time: '20 minutes to set up' },
    );
  } else if (c.includes('privacy') || c.includes('mixer')) {
    acts.push(
      { text: `Deposit a small test amount first through ${n} on ${chain}, confirm the receipt, then deposit the remaining $${capital - 10}.`, costUsd: gas * 2, time: '20 minutes including the test' },
      { text: `Use ${n} on ${chain} for two separate shielded transfers of $${Math.round(capital / 2)} each, a week apart.`, costUsd: gas * 2, time: '15 minutes a transfer' },
      { text: `Run $${capital} through ${n}'s privacy pool on ${chain} once and keep the withdrawal note offline.`, costUsd: gas, time: '15 minutes to set up' },
    );
  } else {
    acts.push(
      { text: `Deposit $${capital} of USDC into ${n}'s main product on ${chain} and keep the position open for the full hold.`, costUsd: gas, time: '15 minutes to set up' },
      { text: `Use ${n} on ${chain} twice a week for ${Math.round(capital / 4)} at a time, so activity spans several weeks.`, costUsd: gas * 2, time: '10 minutes a session' },
      { text: `Open a $${capital} position on ${n} (${chain}), then add a second smaller one after two weeks.`, costUsd: gas * 2, time: '15 minutes a position' },
    );
  }
  return acts[variant % acts.length]!;
}

function secondAction(p: Proto, capital: number, chain: string, variant: number): StepSpec {
  const n = p.name;
  const gas = gasFor(chain);
  const acts: StepSpec[] = [
    { text: `Repeat one qualifying action each week on ${n} (${chain}) — a deposit, a swap, a vote or a claim — so activity spans snapshots.`, costUsd: gas, time: '10 minutes a week' },
    { text: `Interact with a second feature of ${n} on ${chain} (a different pool, market or vault) with $${Math.round(capital / 3)} of the funds.`, costUsd: gas * 2, time: '20 minutes' },
    { text: `Keep the ${n} position open and touch it weekly on ${chain}: top it up, harvest, or re-stake a small amount.`, costUsd: gas, time: '10 minutes a week' },
  ];
  return acts[variant % acts.length]!;
}

/** A costed farm plan: every step states its cost and its time; the verdict sets how active it is. */
export function farmPlan(p: Proto, age: number | null, verdict: Verdict): { steps: string[]; estGasUsd: number; estWeeks: number } {
  const chain = p.chains[0] ?? 'its main chain';
  const chain2 = p.chains[1];
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const variant = hashStr(p.slug) % 3;
  const gas = gasFor(chain);
  const steps: StepSpec[] = [];
  steps.push({ text: `Use a fresh wallet holding only the farm funds, keep its seed phrase offline, and fund it with $${capital + 15} on ${chain}${chain2 ? ` (the protocol also counts TVL on ${chain2})` : ''}.`, costUsd: gas, time: '10 minutes' });
  if (verdict === 'SKIP') {
    steps.push(
      { text: `Do not commit capital yet: watch ${p.name} on ${chain} for four weeks and note whether its TVL holds above $${Math.round(p.tvl_usd / 1_000_000)} million.`, costUsd: 0, time: '5 minutes a week' },
      { text: `If the record improves, test with $10 only through ${p.name}'s main action on ${chain}, then stop and review the receipt.`, costUsd: gas, time: '15 minutes' },
      { text: `Log the wallet, the dates and the test transaction; revisit only if a token or points program is announced by the protocol itself.`, costUsd: 0, time: '5 minutes' },
    );
  } else if (verdict === 'WAIT') {
    steps.push(
      mainAction(p, Math.round(capital / 2), chain, variant),
      { text: `Hold the half-size position for at least ${hold} days and check the protocol's own rewards page monthly, claiming only from links it publishes.`, costUsd: gas, time: `${hold} days, 10 minutes a check` },
      secondAction(p, Math.round(capital / 2), chain, variant + 1),
      { text: `Write the wallet, dates and every transaction in a farm log; scale up only if the peer odds or the TVL trend improves.`, costUsd: 0, time: '5 minutes' },
    );
  } else {
    steps.push(
      mainAction(p, capital, chain, variant),
      secondAction(p, capital, chain, variant + 1),
      { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot window.`, costUsd: 0, time: `${hold} days` },
      { text: `Before withdrawing, open ${p.name}'s own points or rewards page from its published link and claim only there; never pay a third party to claim.`, costUsd: gas, time: '10 minutes' },
      { text: `Write the wallet, the dates and every transaction in a farm log so the position can be repeated or unwound cleanly.`, costUsd: 0, time: '5 minutes' },
    );
  }
  const fmt = (s: StepSpec) => {
    const cost = s.costUsd === 0 ? 'no gas beyond the position' : `about $${s.costUsd % 1 === 0 ? s.costUsd : s.costUsd.toFixed(2)} of gas/fees`;
    let out = `${s.text} Cost: ${cost}. Time: ${s.time}.`;
    if (out.length > 600) out = `${out.slice(0, 597)}...`;
    return out;
  };
  const estGas = steps.reduce((s, x) => s + x.costUsd, 0);
  return { steps: steps.map(fmt), estGasUsd: Math.round(estGas * 100) / 100, estWeeks: Math.max(1, Math.round(hold / 7)) };
}

export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; listed_at: string | null; age_days: number | null;
  implied_value_usd: number; farm_steps: string[];
  // dashboard-only detail (board.json keeps the gate's five fields plus these extras, which the gate allows)
  odds: number; odds_n: number; odds_basis: string; verdict: Verdict;
  peer_multiple: number; peer_basis: string; growth_pct: number; growth_factor: number;
  seasoning_factor: number; integrity_flags: string[]; integrity_level: string;
  est_gas_usd: number; est_weeks: number; on_watchlist: boolean;
}

export function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; table: PeerTable; audit: Audit } {
  const table = peerTable(snapshot.protocols);
  const audit = auditMultiples(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const cands = snapshot.protocols.filter((p) => isLaunchCandidate(p) || watch.has(p.slug));
  // The watchlist is the floor: every watchlist slug ranks even if a launch
  // rule would set it aside; nothing else enters unless it is a candidate.
  const scored = cands.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { multiple, basis } = peerMultiple(p, table);
    const g = growthFactor(p.change_7d);
    const s = seasoningFactor(age);
    const raw = p.tvl_usd * multiple * g.factor * s.factor;
    const odds = tokenOdds(p, snapshot.protocols);
    const integ = integrity(p, watch.has(p.slug), snapshot.floor_usd);
    const verdict = verdictFor(odds.odds, g.pct, g.reported, integ.level);
    const plan = farmPlan(p, age, verdict);
    return { p, age, raw, multiple, basis, g, s, odds, integ, verdict, plan };
  });
  scored.sort((a, b) => b.raw - a.raw || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  let prev = Number.POSITIVE_INFINITY;
  const rows: BoardRow[] = scored.map((r, i) => {
    let implied = Math.max(1, Math.round(r.raw));
    if (implied >= prev) implied = Math.max(1, prev - 1);
    prev = implied;
    return {
      rank: i + 1, slug: r.p.slug, name: r.p.name, category: r.p.category, chains: r.p.chains,
      tvl_usd: r.p.tvl_usd, change_7d: r.p.change_7d, listed_at: r.p.listed_at, age_days: r.age,
      implied_value_usd: implied, farm_steps: r.plan.steps,
      odds: Math.round(r.odds.odds * 1000) / 1000, odds_n: r.odds.n, odds_basis: r.odds.basis,
      verdict: r.verdict, peer_multiple: Math.round(r.multiple * 10000) / 10000, peer_basis: r.basis,
      growth_pct: r.g.pct, growth_factor: Math.round(r.g.factor * 10000) / 10000,
      seasoning_factor: Math.round(r.s.factor * 10000) / 10000,
      integrity_flags: r.integ.flags, integrity_level: r.integ.level,
      est_gas_usd: r.plan.estGasUsd, est_weeks: r.plan.estWeeks, on_watchlist: watch.has(r.p.slug),
    };
  });
  return { rows, table, audit };
}

export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(rows.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < rows.length; i++) if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i}`;
  if (rows.length >= 2 && rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) return 'all rows share one implied value';
  for (const r of rows) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug}: ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug}: farm step of ${s.trim().length} chars`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug}: bad implied value`;
  }
  return null;
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { rows, table, audit } = buildBoard(snapshot);
const issue = boardIssue(rows, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: board refused: ${issue}\n`);
  process.exit(1);
}

const live = snapshot.protocols
  .filter((p) => !isPreToken(p) && p.category !== 'CEX' && p.mcap_usd !== null)
  .sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd)
  .slice(0, 12)
  .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d, symbol: p.symbol }));

const total = snapshot.protocols.length;
const complete = snapshot.protocols.filter((p) => p.change_7d !== null && p.listed_at !== null && p.category !== null).length;
const radar = {
  as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
  model_version: 'radar-2',
  model: {
    peer_overall: Math.round(table.overall * 10000) / 10000,
    peer_by_category: table.byCategory,
    growth_weight: 0.4, growth_floor: -50, growth_cap: 100,
    seasoning_floor: 0.7, seasoning_range: 0.3, seasoning_days: 730, unknown_age_factor: 0.85,
  },
  audit,
  watchlist_size: snapshot.watchlist.length,
  board_size: rows.length,
  integrity: {
    protocols: total,
    complete_fields: complete,
    complete_pct: Math.round((complete / total) * 1000) / 10,
    watchlist: snapshot.watchlist.length,
    pre_token: snapshot.protocols.filter(isPreToken).length,
  },
  rows,
  live,
};

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length}: hand in 3\n`);
  process.exit(1);
}
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: bad screenshot name ${name}\n`);
    process.exit(1);
  }
}
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));
process.stdout.write(`token radar: ${total} protocols, ${snapshot.watchlist.length} watchlist, ${rows.length} rows, ${live.length} live set aside\n`);
