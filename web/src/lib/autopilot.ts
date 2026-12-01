import { useEffect, useState } from "react";
import { formatEther, type Address } from "viem";
import { ABI, DEP, pub } from "./chain";

/** State of the Lasna Autopilot and its Unichain maker, polled by one shared timer. */
export type Round = {
  id: number;
  up: boolean;
  price: number; // USD, the Chainlink print the round opened on
  threshold: number; // USD
  openedAt: number;
  deadline: number;
  recycled: boolean;
};

export type Print = { round: number; price: number; at: number };

export type Autopilot = {
  pilot: Address;
  maker: Address;
  lastPrice: number;
  lastPriceAt: number;
  prints: number;
  openRounds: number;
  pending: number;
  requested: number;
  closed: number;
  maxOpen: number;
  everyTicks: number;
  listening: boolean;
  paused: boolean;
  makerPaused: boolean;
  fuel: number; // lREACT on the Autopilot
  bank: number; // tUSD held by the maker
  bandBps: number;
  duration: number;
  liquidity: number;
  rounds: Round[]; // newest first
  history: Print[]; // Chainlink prints, oldest first
};

export const autopilotDeployed = !!DEP?.lasna.autopilot && !!DEP?.unichain.autopilotMaker;

// Read through the public proxy: the aggregator itself rejects contract callers such as Multicall3.
const AGG_ABI = [
  {
    type: "function",
    name: "latestRoundData",
    inputs: [],
    outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getRoundData",
    inputs: [{ type: "uint80" }],
    outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }],
    stateMutability: "view",
  },
] as const;

const HISTORY = 72; // Chainlink prints on the chart (a few hours: Base Sepolia prints every few minutes)

const store: { v: Autopilot | null; error: string | null; subs: Set<() => void>; timer?: ReturnType<typeof setInterval>; busy: boolean } = {
  v: null,
  error: null,
  subs: new Set(),
  busy: false,
};
const roundCache = new Map<number, Round>();
const printCache = new Map<number, Print>();

async function readHistory(proxy: Address): Promise<Print[]> {
  const [latestId] = await pub.base.readContract({ address: proxy, abi: AGG_ABI, functionName: "latestRoundData" });
  // Proxy round ids carry the phase in the top bits; rounds within a phase are consecutive.
  const phase = latestId >> 64n;
  const latest = Number(latestId & 0xffffffffffffffffn);
  const want = Array.from({ length: HISTORY }, (_, i) => latest - i).filter((r) => r > 0 && !printCache.has(r));
  const got = await Promise.allSettled(want.map((r) => pub.base.readContract({ address: proxy, abi: AGG_ABI, functionName: "getRoundData", args: [(phase << 64n) | BigInt(r)] })));
  got.forEach((g, i) => {
    if (g.status !== "fulfilled") return;
    const [, answer, , updatedAt] = g.value;
    if (updatedAt > 0n) printCache.set(want[i], { round: want[i], price: Number(answer) / 1e8, at: Number(updatedAt) });
  });
  return [...printCache.values()].filter((p) => p.round > latest - HISTORY).sort((a, b) => a.round - b.round);
}

async function poll() {
  if (!autopilotDeployed || store.busy) return;
  store.busy = true;
  const pilot = DEP!.lasna.autopilot!;
  const maker = DEP!.unichain.autopilotMaker!;
  try {
    const p = (fn: string) => pub.lasna.readContract({ address: pilot, abi: ABI.autopilot, functionName: fn });
    const m = (fn: string, args?: unknown[]) => pub.uni.readContract({ address: maker, abi: ABI.maker, functionName: fn, args } as never);
    const [lastPrice, lastPriceAt, prints, openRounds, pending, requested, closed, maxOpen, everyTicks, listening, paused, fuel] = await Promise.all([
      p("lastPrice"),
      p("lastPriceAt"),
      p("prints"),
      p("openRounds"),
      p("pending"),
      p("requested"),
      p("closed"),
      p("maxOpen"),
      p("everyTicks"),
      p("listening"),
      p("paused"),
      pub.lasna.getBalance({ address: pilot }),
    ]);
    const [ids, bandBps, duration, liquidity, makerPaused, bank] = await Promise.all([
      m("allRounds") as Promise<readonly bigint[]>,
      m("bandBps"),
      m("duration"),
      m("liquidity"),
      m("paused"),
      pub.uni.readContract({ address: DEP!.unichain.tusd, abi: ABI.usd, functionName: "balanceOf", args: [maker] }),
    ]);
    const fresh = ids.map(Number).filter((id) => !roundCache.has(id) || !roundCache.get(id)!.recycled);
    const rows = await Promise.all(fresh.map((id) => m("rounds", [BigInt(id)]) as Promise<readonly [boolean, bigint, bigint, bigint, bigint, boolean]>));
    rows.forEach(([up, price, threshold, openedAt, deadline, recycled], i) =>
      roundCache.set(fresh[i], {
        id: fresh[i],
        up,
        price: Number(price) / 1e8,
        threshold: Number(threshold) / 1e8,
        openedAt: Number(openedAt),
        deadline: Number(deadline),
        recycled,
      }),
    );
    const feed = DEP!.base.chainlinkEthUsdProxy;
    const history = feed ? await readHistory(feed).catch(() => store.v?.history ?? []) : [];
    store.v = {
      pilot,
      maker,
      lastPrice: Number(lastPrice as bigint) / 1e8,
      lastPriceAt: Number(lastPriceAt as bigint),
      prints: Number(prints as bigint),
      openRounds: Number(openRounds),
      pending: Number(pending),
      requested: Number(requested as bigint),
      closed: Number(closed as bigint),
      maxOpen: Number(maxOpen),
      everyTicks: Number(everyTicks),
      listening: listening as boolean,
      paused: paused as boolean,
      makerPaused: makerPaused as boolean,
      fuel: Number(formatEther(fuel)),
      bank: Number(bank as bigint) / 1e6,
      bandBps: Number(bandBps),
      duration: Number(duration),
      liquidity: Number(liquidity as bigint) / 1e6,
      rounds: ids.map((id) => roundCache.get(Number(id))!).filter(Boolean).reverse(),
      history,
    };
    store.error = null;
  } catch (e) {
    store.error = (e as Error).message.split("\n")[0];
  } finally {
    store.busy = false;
    store.subs.forEach((f) => f());
  }
}

export function useAutopilot() {
  const [, force] = useState(0);
  useEffect(() => {
    if (!autopilotDeployed) return;
    const f = () => force((x) => x + 1);
    store.subs.add(f);
    if (!store.timer) {
      poll();
      store.timer = setInterval(poll, 15000);
    }
    return () => {
      store.subs.delete(f);
      if (!store.subs.size && store.timer) {
        clearInterval(store.timer);
        store.timer = undefined;
      }
    };
  }, []);
  return { ap: store.v, error: store.error };
}

/** Market ids opened by the Autopilot, for badges. Empty until the first poll lands. */
export function useAutopilotIds() {
  const { ap } = useAutopilot();
  return new Set(ap?.rounds.map((r) => r.id) ?? []);
}
