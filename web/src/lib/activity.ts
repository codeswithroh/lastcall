import { useEffect, useState } from "react";
import { parseAbi, type Address, type Hex } from "viem";
import { DEP, pub } from "./chain";
import type { Market } from "./markets";

/** Hub events shown in the activity feeds. The Unichain public RPC caps eth_getLogs at 1,000
 * blocks (~16 min at 1 s blocks), so the live feed walks forward in windows of at most 999. */
const EVENTS = parseAbi([
  "event Trade(uint256 indexed marketId, address indexed trader, uint8 outcome, bool isBuy, uint256 collateralAmount, uint256 tokenAmount, uint256 yesPriceE6)",
  "event OrderQueued(uint256 indexed orderId, uint256 indexed marketId, address indexed trader, uint8 outcome, bool isBuy, uint256 amount, uint64 executableAt)",
  "event OrderFilled(uint256 indexed orderId, uint256 indexed marketId, uint256 amountOut)",
  "event OrderRefunded(uint256 indexed orderId, uint256 indexed marketId, uint8 reason)",
  "event MarketResolved(uint256 indexed marketId, uint8 outcome, uint256 originChainId, uint256 originTxHash, uint256 originLogIndex, uint256 originBlock)",
  "event MarketCreated(uint256 indexed marketId, address indexed creator, uint256 sourceChainId, address source, uint256 topic0, uint256 topic1, uint8 field, uint8 op, int256 threshold, uint64 deadline, bytes32 conditionId, string question)",
]);

export type ActKind = "Trade" | "Queued" | "Filled" | "Refunded" | "Resolved" | "Created";
export type Act = {
  key: string;
  kind: ActKind;
  marketId: number;
  block: number;
  ts: number;
  tx?: Hex; // absent for entries rebuilt from market state
  trader?: Address;
  outcome?: number;
  isBuy?: boolean;
  amount?: number; // tUSD for buys, shares for sells
  orderId?: number;
  reason?: number; // 1 answer landed first, 2 deadline, 3 slippage
  executableAt?: number;
  yesPrice?: number; // 0..1, pool price after a fill
};

/** Adds opens and closes from market state (createdAt, resolvedAt) so the feed still shows
 * the latest closes when the last hour of logs holds no trades. Log entries win on overlap. */
export function withMarketEvents(acts: Act[], markets: Market[] | null, maxMarkets = 12): Act[] {
  if (!markets) return acts;
  const have = new Set(acts.filter((a) => a.kind === "Created" || a.kind === "Resolved").map((a) => `${a.kind}:${a.marketId}`));
  const extra: Act[] = [];
  const recent = [...markets].sort((a, b) => Math.max(b.createdAt, b.resolvedAt) - Math.max(a.createdAt, a.resolvedAt)).slice(0, maxMarkets);
  for (const m of recent) {
    if (!have.has(`Created:${m.id}`)) extra.push({ key: `m${m.id}c`, kind: "Created", marketId: m.id, block: 0, ts: m.createdAt });
    if (m.status === "Resolved" && m.resolvedAt && !have.has(`Resolved:${m.id}`))
      extra.push({ key: `m${m.id}r`, kind: "Resolved", marketId: m.id, block: 0, ts: m.resolvedAt, outcome: m.outcome === "YES" ? 0 : 1 });
  }
  return [...acts, ...extra].sort((a, b) => b.ts - a.ts || b.key.localeCompare(a.key));
}

const WINDOW = 999n;
const BACKFILL = 3; // windows loaded on first view (~50 min)

type Anchor = { n: bigint; ts: number };

function toActs(logs: unknown[], at: Anchor): Act[] {
  const out: Act[] = [];
  for (const l of logs as { eventName: string; args: Record<string, unknown>; blockNumber: bigint; transactionHash: Hex; logIndex: number }[]) {
    const a = l.args;
    const base = {
      key: `${l.transactionHash}:${l.logIndex}`,
      marketId: Number(a.marketId as bigint),
      block: Number(l.blockNumber),
      ts: at.ts - Number(at.n - l.blockNumber), // Unichain Sepolia: 1 s blocks
      tx: l.transactionHash,
    };
    switch (l.eventName) {
      case "Trade":
        out.push({ ...base, kind: "Trade", trader: a.trader as Address, outcome: Number(a.outcome), isBuy: a.isBuy as boolean, amount: Number((a.isBuy ? a.collateralAmount : a.tokenAmount) as bigint) / 1e6, yesPrice: Number(a.yesPriceE6 as bigint) / 1e6 });
        break;
      case "OrderQueued":
        out.push({ ...base, kind: "Queued", trader: a.trader as Address, outcome: Number(a.outcome), isBuy: a.isBuy as boolean, amount: Number(a.amount as bigint) / 1e6, orderId: Number(a.orderId as bigint), executableAt: Number(a.executableAt as bigint) });
        break;
      case "OrderFilled":
        out.push({ ...base, kind: "Filled", orderId: Number(a.orderId as bigint), amount: Number(a.amountOut as bigint) / 1e6 });
        break;
      case "OrderRefunded":
        out.push({ ...base, kind: "Refunded", orderId: Number(a.orderId as bigint), reason: Number(a.reason) });
        break;
      case "MarketResolved":
        out.push({ ...base, kind: "Resolved", outcome: Number(a.outcome) });
        break;
      case "MarketCreated":
        out.push({ ...base, kind: "Created", trader: a.creator as Address });
        break;
    }
  }
  return out;
}

async function logsIn(from: bigint, to: bigint, at: Anchor) {
  if (!DEP || to < from) return [];
  const logs = await pub.uni.getLogs({ address: DEP.unichain.hub, events: EVENTS, fromBlock: from < 0n ? 0n : from, toBlock: to });
  return toActs(logs, at);
}

/* ------------------------------------------------------------ shared live feed */

const store: { acts: Act[]; last: bigint | null; loading: boolean; error: string | null; subs: Set<() => void>; timer?: ReturnType<typeof setInterval>; busy: boolean } = {
  acts: [],
  last: null,
  loading: true,
  error: null,
  subs: new Set(),
  busy: false,
};
const emit = () => store.subs.forEach((f) => f());

function merge(next: Act[]) {
  const seen = new Set(store.acts.map((a) => a.key));
  const add = next.filter((a) => !seen.has(a.key));
  if (!add.length) return;
  store.acts = [...add, ...store.acts].sort((a, b) => b.block - a.block || b.key.localeCompare(a.key)).slice(0, 400);
}

async function poll() {
  if (!DEP || store.busy) return;
  store.busy = true;
  try {
    const head = await pub.uni.getBlock();
    const at = { n: head.number!, ts: Number(head.timestamp) };
    if (store.last === null) {
      for (let i = 0; i < BACKFILL; i++) {
        const to = at.n - BigInt(i) * (WINDOW + 1n);
        merge(await logsIn(to - WINDOW, to, at));
      }
    } else {
      let from = store.last + 1n;
      while (from <= at.n) {
        const to = from + WINDOW > at.n ? at.n : from + WINDOW;
        merge(await logsIn(from, to, at));
        from = to + 1n;
      }
    }
    store.last = at.n;
    store.error = null;
  } catch (e) {
    store.error = (e as Error).message.split("\n")[0];
  } finally {
    store.loading = false;
    store.busy = false;
    emit();
  }
}

/** One poller for every feed on screen. */
export function useActivity() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    store.subs.add(f);
    if (!store.timer) {
      poll();
      store.timer = setInterval(poll, 6000);
    }
    return () => {
      store.subs.delete(f);
      if (!store.subs.size && store.timer) {
        clearInterval(store.timer);
        store.timer = undefined;
      }
    };
  }, []);
  return { acts: store.acts, loading: store.loading, error: store.error };
}

/* ------------------------------------------------------------ one market's history */

const marketCache = new Map<number, Act[]>();

/** Loads the windows where a market's activity happens: its first ~16 min, and the minutes
 * around its close (where late orders get refunded). Live events come from the shared feed. */
export function useMarketActivity(id: number, createdAt?: number, resolvedAt?: number) {
  const live = useActivity();
  const [hist, setHist] = useState<Act[] | null>(marketCache.get(id) ?? null);
  useEffect(() => {
    if (!DEP || !createdAt) return;
    if (marketCache.has(id) && (!resolvedAt || marketCache.get(id)!.some((a) => a.kind === "Resolved"))) return setHist(marketCache.get(id)!);
    let on = true;
    (async () => {
      const head = await pub.uni.getBlock();
      const at = { n: head.number!, ts: Number(head.timestamp) };
      const blk = (t: number) => at.n - BigInt(Math.max(0, at.ts - t));
      const ranges: [bigint, bigint][] = [[blk(createdAt) - 5n, blk(createdAt) + WINDOW - 5n]];
      if (resolvedAt) ranges.push([blk(resolvedAt) - 700n, blk(resolvedAt) + 299n]);
      const got: Act[] = [];
      for (const [f, t] of ranges) got.push(...(await logsIn(f, t > at.n ? at.n : t, at)));
      const mine = got.filter((a) => a.marketId === id);
      const uniq = [...new Map(mine.map((a) => [a.key, a])).values()].sort((a, b) => b.block - a.block);
      marketCache.set(id, uniq);
      if (on) setHist(uniq);
    })().catch(() => on && setHist((h) => h ?? []));
    return () => {
      on = false;
    };
  }, [id, createdAt, resolvedAt]);
  const fromLive = live.acts.filter((a) => a.marketId === id);
  const all = [...new Map([...fromLive, ...(hist ?? [])].map((a) => [a.key, a])).values()].sort((a, b) => b.block - a.block || b.key.localeCompare(a.key));
  return { acts: all, loading: hist === null && live.loading };
}
