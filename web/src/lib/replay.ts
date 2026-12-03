import { parseAbi, type Hex } from "viem";
import { ABI, DEP, pub, type ChainKey } from "./chain";
import { ANSWER_UPDATED, fetchMarket, findLasnaRequest, findNear, type Market } from "./markets";
import { readField } from "./verify";

/** A replay is rebuilt from chain data only: the Base log that answered, the Lasna
 * ResolveRequested, the Unichain MarketResolved, and every order the hub saw around the close. */

export type RKind = "answer" | "cron" | "react" | "close" | "queued" | "filled" | "refunded" | "deadline";
export type REvent = {
  key: string;
  lane: ChainKey;
  kind: RKind;
  ts: number; // block timestamp (s)
  t: number; // position on the replay clock (s); events in the same second keep causal order
  block?: number;
  tx?: Hex;
  title: string;
  detail?: string;
  orderId?: number;
};
export type Tick = { lane: ChainKey; block: number; ts: number };
export type Replay = {
  market: Market;
  start: number;
  end: number;
  zero: number; // the moment the answer existed (YES) or the deadline passed (NO)
  events: REvent[];
  ticks: Tick[];
  ghosts: { orderId: number; at: number; refunded: boolean }[]; // when a queued order would have filled
  closeS?: number; // answer → close, block time
};

const HUB_EVENTS = parseAbi([
  "event OrderQueued(uint256 indexed orderId, uint256 indexed marketId, address indexed trader, uint8 outcome, bool isBuy, uint256 amount, uint64 executableAt)",
  "event OrderFilled(uint256 indexed orderId, uint256 indexed marketId, uint256 amountOut)",
  "event OrderRefunded(uint256 indexed orderId, uint256 indexed marketId, uint8 reason)",
]);
const REASON = ["", "answer landed first", "deadline passed", "slippage"];
const LANE_RANK: Record<ChainKey, number> = { base: 0, lasna: 1, uni: 2 };
const BLOCK_S: Record<ChainKey, number> = { base: 2, lasna: 1.076, uni: 1 };
const GRACE = 20;

const usd = (v: bigint) => "$" + (Number(v) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 });
const cache = new Map<number, Replay>();

export async function loadReplay(id: number, step: (s: string) => void = () => {}): Promise<Replay> {
  const hit = cache.get(id);
  if (hit) return hit;
  if (!DEP) throw new Error("Contracts are not deployed.");
  step("Reading the market on Unichain");
  const m = await fetchMarket(id);
  if (m.status !== "Resolved") throw new Error(m.status === "Open" ? "This market is still open. Replays exist once it closes." : "This market is closing. Try again in a few seconds.");
  const zeroHash = "0x" + "0".repeat(64);
  const yes = m.outcome === "YES" && !!m.resolution && m.resolution.originTxHash !== zeroHash;

  step("Finding the close on Unichain and the request on Lasna");
  const [cb, rq] = await Promise.all([
    findNear(pub.uni, DEP.unichain.hub, ABI.hub, "MarketResolved", { marketId: BigInt(id) }, m.resolvedAt),
    findLasnaRequest(id, m.resolvedAt).catch(() => undefined),
  ]);
  if (!cb) throw new Error("Couldn't find the close on Unichain. The public RPC may be busy; try again.");

  step(yes ? "Reading the answer log on Base" : "Reading block times");
  const [cbBlk, rqBlk, origin] = await Promise.all([
    pub.uni.getBlock({ blockNumber: cb.blockNumber }),
    rq ? pub.lasna.getBlock({ blockNumber: rq.blockNumber }) : undefined,
    yes
      ? pub.base.getTransactionReceipt({ hash: m.resolution!.originTxHash }).then(async (rc) => {
          const log = rc.logs.find((l) => l.logIndex === m.resolution!.originLogIndex) ?? rc.logs[0];
          const b = await pub.base.getBlock({ blockNumber: rc.blockNumber });
          return { block: Number(rc.blockNumber), ts: Number(b.timestamp), log };
        })
      : undefined,
  ]);

  const events: REvent[] = [];
  const closeTs = Number(cbBlk.timestamp);
  const reqOutcome = (rq as unknown as { args?: { outcome?: number; attempt?: number } } | undefined)?.args;

  if (origin) {
    const s = m.spec;
    const v = origin.log ? readField(s.field, origin.log.topics as string[], origin.log.data) : null;
    const price = s.topic0 === ANSWER_UPDATED && s.field === 1;
    events.push({
      key: "answer",
      lane: "base",
      kind: "answer",
      ts: origin.ts,
      t: origin.ts,
      block: origin.block,
      tx: m.resolution!.originTxHash,
      title: price && v !== null ? `Feed prints ${usd(v)}` : "Answer log lands",
      detail: price ? `Rule: ${["exists", ">", "≥", "<", "≤", "="][s.op]} ${usd(s.threshold)}` : `log #${m.resolution!.originLogIndex}`,
    });
  } else {
    events.push({ key: "deadline", lane: "uni", kind: "deadline", ts: m.deadline, t: m.deadline, title: "Deadline passes", detail: `No matching log. Grace ${GRACE} s` });
  }
  if (rq && rqBlk) {
    const ts = Number(rqBlk.timestamp);
    events.push({
      key: "react",
      lane: "lasna",
      kind: yes ? "react" : "cron",
      ts,
      t: ts,
      block: Number(rq.blockNumber),
      tx: rq.transactionHash,
      title: yes ? "react() matches the rule" : "Cron tick finds it expired",
      detail: `ResolveRequested(${reqOutcome?.outcome === 1 ? "NO" : "YES"})${reqOutcome?.attempt && Number(reqOutcome.attempt) > 1 ? `, attempt ${reqOutcome.attempt}` : ""}`,
    });
  }
  events.push({
    key: "close",
    lane: "uni",
    kind: "close",
    ts: closeTs,
    t: closeTs,
    block: Number(cb.blockNumber),
    tx: cb.transactionHash,
    title: `Market closes ${m.outcome}`,
    detail: "Callback → resolve() → CTF payouts",
  });

  step("Collecting orders around the close");
  // Orders around the close. The Unichain public RPC caps eth_getLogs at 1,000 blocks.
  const cbN = cb.blockNumber;
  const logs = await pub.uni
    .getLogs({ address: DEP.unichain.hub, events: HUB_EVENTS, args: { marketId: BigInt(id) } as never, fromBlock: cbN - 300n, toBlock: cbN + 600n })
    .catch(() => []);
  const tsOf = (b: bigint) => closeTs + Number(b - cbN) * BLOCK_S.uni;
  const queued = new Map<number, { at: number; executableAt: number }>();
  const ghosts: Replay["ghosts"] = [];
  for (const l of logs as unknown as { eventName: string; args: Record<string, bigint | number | boolean>; blockNumber: bigint; transactionHash: Hex; logIndex: number }[]) {
    const a = l.args;
    const oid = Number(a.orderId);
    const ts = tsOf(l.blockNumber);
    if (l.eventName === "OrderQueued") {
      const side = Number(a.outcome) === 0 ? "YES" : "NO";
      queued.set(oid, { at: ts, executableAt: Number(a.executableAt) });
      events.push({ key: `q${oid}`, lane: "uni", kind: "queued", ts, t: ts, block: Number(l.blockNumber), tx: l.transactionHash, orderId: oid, title: `Order #${oid} queued`, detail: `${a.isBuy ? "Buy" : "Sell"} ${side}, ${(Number(a.amount) / 1e6).toFixed(0)} tUSD, fills at +${Number(a.executableAt) - ts} s` });
    } else if (l.eventName === "OrderFilled") {
      events.push({ key: `f${oid}`, lane: "uni", kind: "filled", ts, t: ts, block: Number(l.blockNumber), tx: l.transactionHash, orderId: oid, title: `Order #${oid} filled`, detail: `${(Number(a.amountOut) / 1e6).toFixed(2)} shares` });
    } else if (l.eventName === "OrderRefunded") {
      events.push({ key: `r${oid}`, lane: "uni", kind: "refunded", ts, t: ts, block: Number(l.blockNumber), tx: l.transactionHash, orderId: oid, title: `Order #${oid} refunded`, detail: REASON[Number(a.reason)] ?? "refunded" });
    }
  }
  for (const [oid, q] of queued) ghosts.push({ orderId: oid, at: q.executableAt, refunded: events.some((e) => e.kind === "refunded" && e.orderId === oid) });

  // Keep only orders that belong to this close: queued within a minute before it.
  const zero = origin ? origin.ts : m.deadline;
  const keepIds = new Set([...queued].filter(([, q]) => q.at >= zero - 60).map(([oid]) => oid));
  const kept = events.filter((e) => e.orderId === undefined || keepIds.has(e.orderId));
  const ghostKept = ghosts.filter((g) => keepIds.has(g.orderId));

  // Causal order inside one second: Base, then Lasna, then Unichain, then by block.
  kept.sort((a, b) => a.ts - b.ts || LANE_RANK[a.lane] - LANE_RANK[b.lane] || (a.block ?? 0) - (b.block ?? 0));
  let lastSec = -1;
  let k = 0;
  for (const e of kept) {
    k = e.ts === lastSec ? k + 1 : 0;
    lastSec = e.ts;
    e.t = e.ts + Math.min(0.85, k * 0.3);
  }

  const settle = kept.filter((e) => e.kind === "filled" || e.kind === "refunded").map((e) => e.t);
  const firstOrder = kept.filter((e) => e.kind === "queued").map((e) => e.t);
  const start = Math.min(zero, ...firstOrder) - 3;
  const lastCore = Math.max(closeTs, ...ghostKept.map((g) => g.at), ...settle.filter((t) => t <= closeTs + 30));
  const end = lastCore + 2.5;
  // Events far after the window (a refund settled minutes later) are pulled to the end so they still play.
  for (const e of kept) if (e.t > end - 0.5) e.t = end - 0.5;

  step("Lining up blocks on three chains");
  const ticks = await blockTicks(start, end, {
    base: origin ? { n: origin.block, ts: origin.ts } : undefined,
    lasna: rq && rqBlk ? { n: Number(rq.blockNumber), ts: Number(rqBlk.timestamp) } : undefined,
    uni: { n: Number(cbN), ts: closeTs },
  });

  const r: Replay = { market: m, start, end, zero, events: kept, ticks, ghosts: ghostKept, closeS: origin ? closeTs - origin.ts : undefined };
  cache.set(id, r);
  return r;
}

/** Block marks for each lane. Base (2 s) and Unichain (1 s) have fixed block times; Lasna's
 * is calibrated from one block read. Lanes without an anchor are estimated from the head. */
async function blockTicks(start: number, end: number, anchors: Partial<Record<ChainKey, { n: number; ts: number }>>): Promise<Tick[]> {
  const out: Tick[] = [];
  for (const lane of ["base", "uni"] as const) {
    let a = anchors[lane];
    if (!a) {
      const client = lane === "base" ? pub.base : pub.uni;
      const h = await client.getBlock().catch(() => undefined);
      if (!h) continue;
      a = { n: Number(h.number) - Math.round((Number(h.timestamp) - start) / BLOCK_S[lane]), ts: start };
    }
    const s = BLOCK_S[lane];
    const first = a.n + Math.ceil((start - a.ts) / s);
    const last = a.n + Math.floor((end - a.ts) / s);
    for (let n = first; n <= last; n++) out.push({ lane, block: n, ts: a.ts + (n - a.n) * s });
  }
  const la = anchors.lasna;
  if (la) {
    // One read calibrates Lasna's block time around the anchor; tick numbers are interpolated
    // from it. Event blocks on the lanes come from the logs themselves.
    const back = Math.ceil((la.ts - start) / BLOCK_S.lasna) + 4;
    const ref = await pub.lasna.getBlock({ blockNumber: BigInt(Math.max(0, la.n - back)) }).catch(() => undefined);
    const rate = ref && la.n > Number(ref.number) && la.ts > Number(ref.timestamp) ? (la.ts - Number(ref.timestamp)) / (la.n - Number(ref.number)) : BLOCK_S.lasna;
    const first = la.n + Math.ceil((start - la.ts) / rate);
    const last = la.n + Math.floor((end - la.ts) / rate);
    for (let n = first; n <= last; n++) out.push({ lane: "lasna", block: n, ts: la.ts + (n - la.n) * rate });
  }
  return out;
}

/** Resolved markets worth replaying, newest first: ones with a sniper refunded rank first. */
export function replayable(markets: Market[] | null) {
  return (markets ?? []).filter((m) => m.status === "Resolved");
}
