import { useEffect, useState } from "react";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { ABI, DEP, pub } from "./chain";

export const ANSWER_UPDATED = BigInt(keccak256(toHex("AnswerUpdated(int256,uint256,uint256)")));
export const OPS = ["exists", ">", "≥", "<", "≤", "="] as const;

export type Market = {
  id: number;
  question: string;
  status: "Open" | "Closed" | "Resolved";
  outcome?: "YES" | "NO";
  deadline: number;
  createdAt: number;
  resolvedAt: number;
  yesPrice: number; // 0..1
  liquidity: number; // tUSD in the pool (min side)
  orderDelay: number;
  spec: { chainId: number; source: Address; topic0: bigint; topic1: bigint; field: number; op: number; threshold: bigint };
  resolution?: { originChainId: number; originTxHash: Hex; originLogIndex: number; originBlock: number };
  yesId: bigint;
  noId: bigint;
  conditionId: Hex;
  pool: { yes: bigint; no: bigint; lpSupply: bigint; feePool: bigint };
};

type RawMarket = {
  status: number;
  outcome: number;
  deadline: bigint;
  createdAt: bigint;
  resolvedAt: bigint;
  conditionId: Hex;
  yesId: bigint;
  noId: bigint;
  yesReserve: bigint;
  noReserve: bigint;
  lpSupply: bigint;
  feePool: bigint;
  orderDelay: number;
};

const QKEY = `lastcall.questions.${DEP?.unichain.hub ?? "none"}`;
const questions = new Map<number, string>();
try {
  const saved = JSON.parse(localStorage.getItem(QKEY) || "{}") as Record<string, string>;
  for (const [k, v] of Object.entries(saved)) questions.set(Number(k), v);
} catch {}

let head: { n: bigint; ts: number; at: number } | null = null;

/** Unichain has 1 s blocks and its public RPC caps eth_getLogs at 1,000 blocks, so find the
 * MarketCreated log by estimating its block from the market's createdAt timestamp. */
async function loadQuestion(id: number, createdAt: number) {
  if (!DEP || questions.has(id)) return;
  if (!head || Date.now() - head.at > 30_000) {
    const b = await pub.uni.getBlock();
    head = { n: b.number!, ts: Number(b.timestamp), at: Date.now() };
  }
  const guess = head.n - BigInt(Math.max(0, head.ts - createdAt));
  for (const span of [0n, 900n]) {
    const logs = await pub.uni.getContractEvents({
      address: DEP.unichain.hub,
      abi: ABI.hub,
      eventName: "MarketCreated",
      args: { marketId: BigInt(id) },
      fromBlock: (guess + 450n - span > head.n ? head.n : guess + 450n - span) - 900n,
      toBlock: guess + 450n - span > head.n ? head.n : guess + 450n - span,
    });
    const q = (logs[0]?.args as { question?: string } | undefined)?.question;
    if (q) {
      questions.set(id, q);
      try {
        localStorage.setItem(QKEY, JSON.stringify(Object.fromEntries(questions)));
      } catch {}
      return;
    }
  }
}

export async function fetchMarket(id: number): Promise<Market> {
  const hub = DEP!.unichain.hub;
  const [m, spec, res] = await Promise.all([
    pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "getMarket", args: [BigInt(id)] }) as Promise<RawMarket>,
    pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "getSpec", args: [BigInt(id)] }) as Promise<Market["spec"]>,
    pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "resolutions", args: [BigInt(id)] }) as Promise<readonly bigint[]>,
  ]);
  await loadQuestion(id, Number(m.createdAt)).catch(() => {});
  const sum = Number(m.yesReserve + m.noReserve);
  const nowS = Date.now() / 1000;
  const status = m.status === 2 ? "Resolved" : nowS >= Number(m.deadline) ? "Closed" : "Open";
  return {
    id,
    question: questions.get(id) ?? `Market #${id}`,
    status,
    outcome: m.status === 2 ? (m.outcome === 0 ? "YES" : "NO") : undefined,
    deadline: Number(m.deadline),
    createdAt: Number(m.createdAt),
    resolvedAt: Number(m.resolvedAt),
    yesPrice: sum ? Number(m.noReserve) / sum : 0.5,
    liquidity: Number(m.yesReserve < m.noReserve ? m.yesReserve : m.noReserve) / 1e6,
    orderDelay: Number(m.orderDelay),
    spec: { ...spec, chainId: Number(spec.chainId) },
    resolution: m.status === 2 && res ? { originChainId: Number(res[0]), originTxHash: toHex(res[1], { size: 32 }), originLogIndex: Number(res[2]), originBlock: Number(res[3]) } : undefined,
    yesId: m.yesId,
    noId: m.noId,
    conditionId: m.conditionId,
    pool: { yes: m.yesReserve, no: m.noReserve, lpSupply: m.lpSupply, feePool: m.feePool },
  };
}

const settled = new Map<number, Market>();

async function fetchCached(id: number) {
  const hit = settled.get(id);
  if (hit && questions.has(id)) return { ...hit, question: questions.get(id)! };
  const m = await fetchMarket(id);
  if (m.status === "Resolved") settled.set(id, m);
  return m;
}

/* One shared poller for every component that needs the market list, so pages don't multiply RPC load. */
const store: { markets: Market[] | null; error: string | null; subs: Set<() => void>; timer?: ReturnType<typeof setInterval>; busy: boolean } = {
  markets: null,
  error: null,
  subs: new Set(),
  busy: false,
};
const emit = () => store.subs.forEach((f) => f());

async function pollMarkets() {
  if (!DEP || store.busy) return;
  store.busy = true;
  try {
    const count = Number(await pub.uni.readContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "marketCount" }));
    const ids = Array.from({ length: Math.min(count, 120) }, (_, i) => count - i);
    const prev = new Map((store.markets ?? []).map((m) => [m.id, m]));
    const got = await Promise.allSettled(ids.map(fetchCached));
    const ms = got.map((r, i) => (r.status === "fulfilled" ? r.value : prev.get(ids[i]))).filter((m): m is Market => !!m);
    const rank = { Open: 0, Closed: 1, Resolved: 2 } as const;
    ms.sort((a, b) => rank[a.status] - rank[b.status] || b.id - a.id);
    store.markets = ms;
    store.error = ms.length || !count ? null : "Couldn't reach Unichain RPC";
  } catch (e) {
    if (!store.markets) store.error = (e as Error).message.split("\n")[0];
  } finally {
    store.busy = false;
    emit();
  }
}

export function useMarkets(_pollMs = 8000) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!DEP) {
      store.markets = [];
      return;
    }
    const f = () => force((x) => x + 1);
    store.subs.add(f);
    if (!store.timer) {
      pollMarkets();
      store.timer = setInterval(pollMarkets, 8000);
    }
    return () => {
      store.subs.delete(f);
      if (!store.subs.size && store.timer) {
        clearInterval(store.timer);
        store.timer = undefined;
      }
    };
  }, []);
  return { markets: store.markets, error: store.error };
}

export function useHeads(pollMs = 3000) {
  const [heads, setHeads] = useState<{ base?: bigint; lasna?: bigint; uni?: bigint }>({});
  useEffect(() => {
    let on = true;
    const tick = async () => {
      const [b, l, u] = await Promise.allSettled([pub.base.getBlockNumber(), pub.lasna.getBlockNumber(), pub.uni.getBlockNumber()]);
      if (on)
        setHeads({
          base: b.status === "fulfilled" ? b.value : undefined,
          lasna: l.status === "fulfilled" ? l.value : undefined,
          uni: u.status === "fulfilled" ? u.value : undefined,
        });
    };
    tick();
    const t = setInterval(tick, pollMs);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [pollMs]);
  return heads;
}

export function describeSpec(m: Market, feedLabel: (a: Address) => string) {
  const s = m.spec;
  const op = OPS[s.op] ?? "?";
  const field = s.field === 0 ? "" : s.field <= 3 ? `topic${s.field}` : `data[${s.field - 4}]`;
  const isPrice = s.topic0 === ANSWER_UPDATED && s.field === 1;
  const thr = isPrice ? `$${(Number(s.threshold) / 1e8).toLocaleString()}` : s.threshold.toString();
  return isPrice ? `${feedLabel(s.source)} ${op} ${thr}` : `${field} ${op} ${thr}`;
}

/** Readable title for any market, including benchmark rounds whose stored question is raw. */
export function marketTitle(m: Market) {
  const bench = (DEP?.base as Record<string, string> | undefined)?.benchFeed;
  if (bench && m.spec.source.toLowerCase() === bench.toLowerCase())
    return `Benchmark round: ETH/USD ${OPS[m.spec.op]} $${(Number(m.spec.threshold) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  return m.question;
}

type Pub = typeof pub.uni | typeof pub.lasna | typeof pub.base;
const heads = new Map<Pub, { n: bigint; ts: number; at: number }>();

/** Finds one event near a unix time on a ~1 s-block chain, within public RPC log-range caps. */
export async function findNear(client: Pub, address: Address, abi: typeof ABI.hub, eventName: string, args: Record<string, unknown>, ts: number, blockSeconds = 1) {
  let h = heads.get(client);
  if (!h || Date.now() - h.at > 30_000) {
    const b = await client.getBlock();
    h = { n: b.number!, ts: Number(b.timestamp), at: Date.now() };
    heads.set(client, h);
  }
  const guess = h.n - BigInt(Math.max(0, Math.floor((h.ts - ts) / blockSeconds)));
  for (const shift of [0n, 900n, -900n]) {
    const to = guess + 450n - shift > h.n ? h.n : guess + 450n - shift;
    if (to < 0n) continue;
    const logs = await client.getContractEvents({ address, abi, eventName, args, fromBlock: to - 900n, toBlock: to } as never);
    if ((logs as unknown[]).length) return (logs as { transactionHash: Hex; blockNumber: bigint }[])[0];
  }
  return undefined;
}

/** Lasna block times drift from 1.076 s over days, so walk to the right block before reading
 * logs (Lasna allows 30,000-block log ranges). */
export async function findLasnaRequest(id: number, ts: number) {
  const head = await pub.lasna.getBlock();
  let n = Number(head.number) - Math.round((Number(head.timestamp) - ts) / 1.076);
  for (let i = 0; i < 3; i++) {
    const b = await pub.lasna.getBlock({ blockNumber: BigInt(Math.max(0, n)) });
    const off = ts - Number(b.timestamp);
    if (Math.abs(off) < 30) break;
    n += Math.round(off / 1.076);
  }
  const top = Math.min(Number(head.number), n + 600);
  const logs = await pub.lasna.getContractEvents({
    address: DEP!.lasna.resolver,
    abi: ABI.resolver,
    eventName: "ResolveRequested",
    args: { marketId: BigInt(id) },
    fromBlock: BigInt(Math.max(0, n - 2400)),
    toBlock: BigInt(top),
  } as never);
  const list = logs as unknown as { transactionHash: Hex; blockNumber: bigint; args: { outcome: number; attempt: number } }[];
  return list[list.length - 1];
}

export type ResolutionTrail = { txs: { origin?: string; reactive?: string; callback?: string }; legs: [number | undefined, number | undefined] };

export async function resolutionTrail(m: Market): Promise<ResolutionTrail | undefined> {
  if (!DEP || m.status !== "Resolved") return undefined;
  const cb = await findNear(pub.uni, DEP.unichain.hub, ABI.hub, "MarketResolved", { marketId: BigInt(m.id) }, m.resolvedAt);
  const rq = await findLasnaRequest(m.id, m.resolvedAt).catch(() => undefined);
  const zero = "0x" + "0".repeat(64);
  const origin = m.resolution && m.resolution.originTxHash !== zero ? m.resolution.originTxHash : undefined;
  const [ob, lb, ub] = await Promise.all([
    origin ? pub.base.getTransactionReceipt({ hash: origin }).then((r) => pub.base.getBlock({ blockNumber: r.blockNumber })).catch(() => undefined) : undefined,
    rq ? pub.lasna.getBlock({ blockNumber: rq.blockNumber }) : undefined,
    cb ? pub.uni.getBlock({ blockNumber: cb.blockNumber }) : undefined,
  ]);
  const t = (b?: { timestamp: bigint }) => (b ? Number(b.timestamp) : undefined);
  const leg = (a?: number, b?: number) => (a !== undefined && b !== undefined ? b - a : undefined);
  return { txs: { origin, reactive: rq?.transactionHash, callback: cb?.transactionHash }, legs: [leg(t(ob), t(lb)), leg(t(lb), t(ub))] };
}
