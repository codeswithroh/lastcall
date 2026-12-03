// bun examples/quickstart.ts
// Reads the newest markets, quotes a trade, and re-checks a closed market from raw chain data.
import { createLastcall } from "../src";

const lc = createLastcall();

const markets = await lc.listMarkets({ limit: 5, questions: true });
for (const m of markets) {
  console.log(`#${m.id} ${m.status.padEnd(8)} YES ${(m.yesPrice * 100).toFixed(1)}¢  ${m.question ?? m.rule}`);
}

const open = markets.find((m) => m.status === "Open");
if (open) {
  const q = await lc.quoteBuy(open.id, "YES", 25);
  console.log(`\n25 tUSD on YES in #${open.id} buys ${q.shares.toFixed(2)} shares (avg ${(q.avgPrice * 100).toFixed(1)}¢), pays ${q.payoutIfWin.toFixed(2)} tUSD if YES`);
}

const e = await lc.explainResolution(12);
console.log(`\nMarket #12 closed ${e.outcome}: ${e.verdict}`);
for (const c of e.checks) console.log(`  ${c.ok ? "✓" : c.ok === null ? "?" : "✗"} ${c.label}${c.got ? `  (${c.got})` : ""}`);
