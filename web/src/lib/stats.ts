import runsJson from "../data/runs.json";

export type Run = {
  round: number;
  marketId: number;
  delay: number;
  error?: string;
  txs?: { origin: string; reactive?: string; callback: string };
  chainTs?: { origin: number; reactive: number; callback: number; snipe: number };
  blocks?: { origin: number; reactive?: number; callback: number };
  latency?: { chainOriginToReactiveS: number; chainReactiveToCallbackS: number; chainLoopS: number; wallLoopMs: number; wallSniperSendMs: number };
  snipe?: { outcome: "filled" | "refunded" | "reverted"; lpLoss: number; tx: string; settleTx?: string; reason?: number };
};

export const runs = (runsJson as Run[]).filter((r) => !r.error && r.latency);
export const failed = (runsJson as Run[]).filter((r) => r.error);

export function pct(xs: number[], p: number) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

const loops = runs.map((r) => r.latency!.chainLoopS);
const wall = runs.map((r) => r.latency!.wallLoopMs / 1000);

/** Old Reactive blocks were ~7 s vs ~1 s now. Only the Reactive leg is rescaled; a lower bound. */
export const LEGACY_EXTRA_S = 6;

export const stats = {
  n: runs.length,
  failed: failed.length,
  p50: pct(loops, 50),
  p90: pct(loops, 90),
  p99: pct(loops, 99),
  wallP50: pct(wall, 50),
  wallP90: pct(wall, 90),
  legs: {
    toReactive: pct(runs.map((r) => r.latency!.chainOriginToReactiveS), 50),
    toCallback: pct(runs.map((r) => r.latency!.chainReactiveToCallbackS), 50),
  },
  instant: summarize(runs.filter((r) => r.delay === 0)),
  guarded: summarize(runs.filter((r) => r.delay > 0)),
};

function summarize(rs: Run[]) {
  const s = rs.map((r) => r.snipe!).filter(Boolean);
  return {
    rounds: rs.length,
    filled: s.filter((x) => x.outcome === "filled").length,
    refunded: s.filter((x) => x.outcome === "refunded").length,
    reverted: s.filter((x) => x.outcome === "reverted").length,
    lpLoss: s.reduce((a, x) => a + (x.lpLoss || 0), 0) / 1e6,
  };
}

/** Histogram of full-loop latency in whole seconds. */
export function histogram() {
  const bins = new Map<number, number>();
  for (const x of loops) bins.set(x, (bins.get(x) ?? 0) + 1);
  const max = Math.max(6, ...loops);
  return Array.from({ length: max + 1 }, (_, s) => ({ s, n: bins.get(s) ?? 0 }));
}
