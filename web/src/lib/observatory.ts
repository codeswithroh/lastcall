import { useEffect, useState } from "react";
import { createPublicClient, decodeEventLog, formatEther, http, type Address, type Hex } from "viem";
import { ABI, DEP, lasna, pub } from "./chain";
import type { Market } from "./markets";

/** Everything the Observatory shows comes from chain data read in the browser:
 * resolver logs and historical balances on Lasna, MarketResolved state on Unichain,
 * and origin block times on Base. */

const LASNA_SPAN = 20_000n; // Lasna's eth_getLogs range cap
export const HOURS = 24;

async function retry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
    }
  }
}

export type ResolverEvent = { name: string; block: number; ts: number; tx: Hex; args: Record<string, unknown> };
export type Sample = { ts: number; resolver: number; autopilot: number };
export type Receipt = { marketId: number; outcome: number; firstAt: number; attempts: number; ackAt?: number; gaveUp?: boolean; tx: Hex };
export type FineSpan = { from: number; to: number };

export type Observatory = {
  from: number;
  to: number;
  blockSeconds: number;
  events: ResolverEvent[];
  samples: Sample[];
  receipts: Receipt[];
  fine: FineSpan[];
  fineOn: boolean;
  burn: { resolver: number; autopilot: number; resolverRecent: number }; // lREACT per day
  heads: { base?: number; lasna?: number; uni?: number }; // seconds between wall clock and the head block, when read
};

// Log scans take 8 to 11 s each on the public RPC. A client without JSON-RPC batching lets
// them run side by side instead of as one huge batch.
const lasnaLogs = createPublicClient({ chain: lasna, transport: http("https://lasna-rpc.rnk.dev/", { retryCount: 2 }) });

const plain = (args: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));

type Cache = { resolver: string; head: number; events: ResolverEvent[] };
const CKEY = "lastcall.obs.events";

async function resolverEvents(head: bigint, headTs: number, blocks: bigint) {
  const resolver = DEP!.lasna.resolver;
  const old = await pub.lasna.getBlock({ blockNumber: head - LASNA_SPAN });
  const blockSeconds = (headTs - Number(old.timestamp)) / Number(LASNA_SPAN);
  const floor = head - blocks;
  let cache: Cache | null = null;
  try {
    cache = JSON.parse(localStorage.getItem(CKEY) || "null") as Cache | null;
    if (cache?.resolver !== resolver || BigInt(cache.head) < floor) cache = null;
  } catch {}
  const start = cache ? BigInt(cache.head) + 1n : floor;
  const ranges: [bigint, bigint][] = [];
  for (let to = head; to >= start; to -= LASNA_SPAN) ranges.push([to - LASNA_SPAN + 1n < start ? start : to - LASNA_SPAN + 1n, to]);
  const chunks = await Promise.all(ranges.map(([f, t]) => retry(() => lasnaLogs.getLogs({ address: resolver, fromBlock: f, toBlock: t }))));
  const out: ResolverEvent[] = (cache?.events ?? []).filter((e) => e.block >= Number(floor));
  for (const logs of chunks)
    for (const l of logs) {
      try {
        const d = decodeEventLog({ abi: ABI.resolver, data: l.data, topics: l.topics }) as unknown as { eventName: string; args?: Record<string, unknown> };
        out.push({ name: d.eventName, block: Number(l.blockNumber), ts: headTs - (Number(head) - Number(l.blockNumber)) * blockSeconds, tx: l.transactionHash!, args: plain(d.args) });
      } catch {}
    }
  out.sort((a, b) => a.block - b.block);
  try {
    localStorage.setItem(CKEY, JSON.stringify({ resolver, head: Number(head), events: out } satisfies Cache));
  } catch {}
  return { events: out, blockSeconds };
}

async function balanceSamples(head: bigint, headTs: number, blockSeconds: number) {
  const pilot = DEP!.lasna.autopilot;
  const step = BigInt(Math.round(3600 / blockSeconds));
  const blocks = Array.from({ length: HOURS + 1 }, (_, i) => head - BigInt(HOURS - i) * step);
  const res: Sample[] = [];
  for (let i = 0; i < blocks.length; i += 13) {
    const part = await Promise.all(blocks.slice(i, i + 13).map(async (b) => {
      const [r, a] = await Promise.all([
        retry(() => pub.lasna.getBalance({ address: DEP!.lasna.resolver, blockNumber: b })),
        pilot ? retry(() => pub.lasna.getBalance({ address: pilot, blockNumber: b })) : Promise.resolve(0n),
      ]);
      return { ts: headTs - Number(head - b) * blockSeconds, resolver: Number(formatEther(r)), autopilot: Number(formatEther(a)) };
    }));
    res.push(...part);
  }
  return res;
}

/** lREACT spent per day, from hourly balance drops. Hours with a top-up are left out. */
export function burnPerDay(samples: Sample[], key: "resolver" | "autopilot", lastHours = Infinity) {
  let spent = 0,
    hours = 0;
  const start = Math.max(1, samples.length - lastHours);
  for (let i = start; i < samples.length; i++) {
    const d = samples[i - 1][key] - samples[i][key];
    if (d < 0) continue;
    spent += d;
    hours += (samples[i].ts - samples[i - 1].ts) / 3600;
  }
  return hours ? (spent / hours) * 24 : 0;
}

function receiptsFrom(events: ResolverEvent[]) {
  const by = new Map<number, Receipt>();
  for (const e of events) {
    const id = Number(e.args.marketId);
    if (e.name === "ResolveRequested") {
      const r = by.get(id);
      if (r) r.attempts = Math.max(r.attempts, Number(e.args.attempt));
      else by.set(id, { marketId: id, outcome: Number(e.args.outcome), firstAt: e.ts, attempts: Number(e.args.attempt), tx: e.tx });
    } else if (e.name === "ResolveAcknowledged") {
      const r = by.get(id);
      if (r && r.ackAt === undefined) r.ackAt = e.ts;
    } else if (e.name === "GaveUp") {
      const r = by.get(id);
      if (r) r.gaveUp = true;
    }
  }
  return [...by.values()].sort((a, b) => b.firstAt - a.firstAt);
}

function fineSpans(events: ResolverEvent[], from: number, to: number, nowOn: boolean) {
  const flips = events.filter((e) => e.name === "FineCron");
  const spans: FineSpan[] = [];
  // State before the first flip in range is the opposite of that flip.
  let on = flips.length ? !(flips[0].args.on as boolean) : nowOn;
  let since = from;
  for (const f of flips) {
    const v = f.args.on as boolean;
    if (v === on) continue;
    if (on) spans.push({ from: since, to: f.ts });
    on = v;
    since = f.ts;
  }
  if (on) spans.push({ from: since, to });
  return spans;
}

async function load(): Promise<Observatory> {
  const head = await pub.lasna.getBlock();
  const headTs = Number(head.timestamp);
  const lag = (blk: { timestamp: bigint }) => Math.max(0, Date.now() / 1000 - Number(blk.timestamp));
  const lasnaLag = lag(head);
  const blocks = BigInt(Math.ceil((HOURS * 3600) / 1.08));
  const samplesP = balanceSamples(head.number!, headTs, 1.08).catch(() => [] as Sample[]);
  const [{ events, blockSeconds }, fineOn, b, u] = await Promise.all([
    resolverEvents(head.number!, headTs, blocks),
    pub.lasna.readContract({ address: DEP!.lasna.resolver, abi: ABI.resolver, functionName: "fineCron" }).then((x) => x as boolean).catch(() => false),
    pub.base.getBlock().then(lag).catch(() => undefined),
    pub.uni.getBlock().then(lag).catch(() => undefined),
  ]);
  const samples = await samplesP;
  const from = headTs - HOURS * 3600;
  return {
    from,
    to: headTs,
    blockSeconds,
    events,
    samples,
    receipts: receiptsFrom(events),
    fine: fineSpans(events.filter((e) => e.ts >= from), from, headTs, fineOn),
    fineOn,
    burn: { resolver: burnPerDay(samples, "resolver"), autopilot: burnPerDay(samples, "autopilot"), resolverRecent: burnPerDay(samples, "resolver", 6) },
    heads: { base: b, lasna: lasnaLag, uni: u },
  };
}

const store: { data: Observatory | null; at: number; error: string | null; inflight: Promise<void> | null; subs: Set<() => void> } = {
  data: null,
  at: 0,
  error: null,
  inflight: null,
  subs: new Set(),
};

// Show the last snapshot at once (if under 30 min old) while a fresh one loads.
const SKEY = "lastcall.obs.snapshot";
try {
  const snap = JSON.parse(localStorage.getItem(SKEY) || "null") as (Observatory & { resolver: string }) | null;
  if (snap && snap.resolver === DEP?.lasna.resolver && Date.now() / 1000 - snap.to < 1800) store.data = { ...snap, heads: {} };
} catch {}

function refresh() {
  if (!DEP || store.inflight) return;
  store.inflight = load()
    .then((d) => {
      store.data = d;
      store.at = Date.now();
      store.error = null;
      try {
        localStorage.setItem(SKEY, JSON.stringify({ ...d, events: [], resolver: DEP!.lasna.resolver }));
      } catch {}
    })
    .catch((e) => {
      store.error = (e as Error).message.split("\n")[0];
    })
    .finally(() => {
      store.inflight = null;
      store.subs.forEach((f) => f());
    });
}

/** Shared, refreshed every 2 minutes while something on screen uses it. */
export function useObservatory() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    store.subs.add(f);
    if (Date.now() - store.at > 120_000) refresh();
    const t = setInterval(refresh, 120_000);
    return () => {
      store.subs.delete(f);
      clearInterval(t);
    };
  }, []);
  return { data: store.data, error: store.error };
}

/* ------------------------------------------------------------ loop latency per market */

export type Loop = { id: number; kind: "YES" | "NO"; at: number; s: number; auto?: boolean };

const BKEY = "lastcall.baseBlockTs";
const baseTs = new Map<number, number>();
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(BKEY) || "{}") as Record<string, number>)) baseTs.set(Number(k), v);
} catch {}

/** YES: Base origin block → MarketResolved on Unichain. NO: deadline → MarketResolved (Cron path). */
export function useLoops(markets: Market[] | null) {
  const [loops, setLoops] = useState<Loop[] | null>(null);
  const key = markets?.filter((m) => m.status === "Resolved").map((m) => m.id).join(",");
  useEffect(() => {
    if (!markets) return;
    let on = true;
    const done = markets.filter((m) => m.status === "Resolved" && m.resolvedAt);
    const need = [...new Set(done.filter((m) => m.outcome === "YES" && m.resolution?.originBlock && !baseTs.has(m.resolution.originBlock)).map((m) => m.resolution!.originBlock))];
    (async () => {
      // Small groups: Base's public RPC answers 429 to big bursts. Results stay in localStorage.
      for (let i = 0; i < need.length; i += 6)
        await Promise.all(
          need.slice(i, i + 6).map((n) =>
            retry(() => pub.base.getBlock({ blockNumber: BigInt(n) }))
              .then((b) => baseTs.set(n, Number(b.timestamp)))
              .catch(() => {}),
          ),
        );
    })().then(() => {
      try {
        localStorage.setItem(BKEY, JSON.stringify(Object.fromEntries(baseTs)));
      } catch {}
      if (!on) return;
      const out: Loop[] = [];
      for (const m of done) {
        if (m.outcome === "YES") {
          const t = m.resolution && baseTs.get(m.resolution.originBlock);
          if (t !== undefined && m.resolvedAt >= t) out.push({ id: m.id, kind: "YES", at: m.resolvedAt, s: m.resolvedAt - t });
        } else out.push({ id: m.id, kind: "NO", at: m.resolvedAt, s: Math.max(0, m.resolvedAt - m.deadline) });
      }
      setLoops(out.sort((a, b) => a.at - b.at));
    });
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return loops;
}

export function quantile(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

export type Source = { key: string; chainId: number; source: Address; topic0: bigint; topic1: bigint; markets: Market[] };

export function sourcesOf(markets: Market[]) {
  const by = new Map<string, Source>();
  for (const m of markets) {
    const k = `${m.spec.chainId}:${m.spec.source.toLowerCase()}:${m.spec.topic0}:${m.spec.topic1}`;
    const s = by.get(k) ?? { key: k, chainId: m.spec.chainId, source: m.spec.source, topic0: m.spec.topic0, topic1: m.spec.topic1, markets: [] };
    s.markets.push(m);
    by.set(k, s);
  }
  return [...by.values()].sort((a, b) => b.markets.length - a.markets.length);
}
