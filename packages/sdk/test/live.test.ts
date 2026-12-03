import { describe, expect, test } from "bun:test";
import { maxUint256 } from "viem";
import { createLastcall, hubAbi, priceAbove, TESTNET } from "../src";

// Read-only checks against the live testnet contracts. Writes are dry-run with
// eth_call (simulateContract) from the deployer address, so nothing is sent.
const lc = createLastcall();
const DEPLOYER = "0xEEA6f52914D830dbE4b184c3e03a198fD89BecF9" as const;
const T = 60_000;

describe("live testnet (Unichain Sepolia, Lasna, Base Sepolia)", () => {
  test("market #12 is a resolved benchmark round with an origin log", async () => {
    const m = await lc.getMarket(12);
    expect(m.status).toBe("Resolved");
    expect(m.outcome).toBe("YES");
    expect(m.orderDelay).toBe(5);
    expect(m.resolution?.originChainId).toBe(84532);
    expect(m.rule).toBe("price ≥ $3,670.48");
  }, T);

  test("listMarkets returns newest first", async () => {
    const n = await lc.marketCount();
    const ms = await lc.listMarkets({ limit: 5 });
    expect(ms.length).toBe(Math.min(5, n));
    expect(ms[0]!.id).toBe(n);
    for (const m of ms) expect(m.yesPrice + m.noPrice).toBeCloseTo(1, 6);
  }, T);

  test("explainResolution verifies a YES close field by field", async () => {
    const e = await lc.explainResolution(12);
    expect(e.verdict).toBe("verified");
    expect(e.checks.length).toBeGreaterThanOrEqual(9);
    expect(e.txs.origin).toMatch(/^0x[0-9a-f]{64}$/);
    expect(e.txs.reactive).toMatch(/^0x[0-9a-f]{64}$/);
    expect(e.txs.callback).toMatch(/^0x[0-9a-f]{64}$/);
  }, T);

  test("explainResolution verifies a NO close from the Cron path", async () => {
    const e = await lc.explainResolution(49);
    expect(e.outcome).toBe("NO");
    expect(e.verdict).toBe("verified");
  }, T);

  test("events() finds the snipe on market #12: queued, then refunded", async () => {
    const m = await lc.getMarket(12, { question: false });
    const close = await lc.clients.unichain.getBlock();
    const at = close.number - BigInt(Number(close.timestamp) - m.resolvedAt);
    const evs = await lc.events(at - 60n, at + 60n, 12);
    const kinds = evs.map((e) => e.type);
    expect(kinds).toContain("OrderQueued");
    expect(kinds).toContain("MarketResolved");
    expect(kinds).toContain("OrderRefunded");
  }, T);

  test("quoteBuy and a dry-run buy work on an open market", async () => {
    const open = (await lc.listMarkets({ limit: 30, status: "Open" }))[0];
    if (!open) return console.warn("no open market right now; skipped");
    const q = await lc.quoteBuy(open.id, "YES", 10);
    expect(q.shares).toBeGreaterThan(0);
    const allowance = await lc.clients.unichain.readContract({ address: TESTNET.unichain.tusd, abi: [{ type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] }], functionName: "allowance", args: [DEPLOYER, TESTNET.unichain.hub] });
    expect(allowance).toBe(maxUint256);
    const sim = await lc.clients.unichain.simulateContract({ address: TESTNET.unichain.hub, abi: hubAbi, functionName: "buy", args: [BigInt(open.id), 0, 10_000_000n, 0n], account: DEPLOYER });
    expect(sim.result[0] > 0n || sim.result[1] > 0n).toBe(true);
  }, T);

  test("a dry-run createMarket accepts a priceAbove spec", async () => {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const sim = await lc.clients.unichain.simulateContract({
      address: TESTNET.unichain.hub,
      abi: hubAbi,
      functionName: "createMarket",
      args: [priceAbove(TESTNET.base.chainlinkEthUsd, 5000), deadline, 100_000_000n, 5, "SDK dry run"],
      account: DEPLOYER,
    });
    expect(sim.result).toBe(BigInt(await lc.marketCount()) + 1n);
  }, T);
});
