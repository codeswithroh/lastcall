// Live benchmark: answer on Base -> Reactive Lasna -> market closes on Unichain, raced by a sniper.
//
// Each round opens a fresh market, waits for Lasna to subscribe to its answer, then moves the
// Base feed across the threshold. The moment the Base receipt arrives, a sniper buys the winning
// side on Unichain. Rounds alternate between an instant market (orderDelay = 0, the status quo)
// and a Lastcall market (orderDelay = 5 s). Every number written comes from chain data.
//
// Usage: bun src/bench.ts [rounds=20]
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { decodeEventLog, keccak256, parseGwei, toHex, type Hex, type Log } from "viem";
import { abis, base, dep, now, rnk, RESULTS, sleep, sniper, uni } from "./env";

const ROUNDS = Number(process.argv[2] ?? 20);
const PROTECTED_DELAY = 5;
const SNIPE = 50_000_000n; // 50 tUSD
const ANSWER_UPDATED = BigInt(keccak256(toHex("AnswerUpdated(int256,uint256,uint256)")));
const OUT = resolve(RESULTS, "runs.jsonl");

type Run = Record<string, unknown>;

async function blockTs(pub: typeof uni.pub | typeof base.pub | typeof rnk.pub, n: bigint) {
  return Number((await pub.getBlock({ blockNumber: n })).timestamp);
}

function decode(abi: typeof abis.hub, logs: Log[], name: string) {
  for (const l of logs) {
    try {
      const d = decodeEventLog({ abi, data: l.data, topics: l.topics });
      if (d.eventName === name) return d.args as unknown as Record<string, bigint>;
    } catch {}
  }
  return undefined;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs: number, everyMs = 250): Promise<T | undefined> {
  const end = now() + timeoutMs;
  while (now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(everyMs);
  }
  return undefined;
}

async function round(i: number): Promise<Run> {
  const hub = dep.unichain.hub;
  const delay = i % 2 === 0 ? 0 : PROTECTED_DELAY;
  const up = Math.floor(i / 2) % 2 === 0;
  const price = (await base.pub.readContract({ address: dep.base.benchFeed, abi: abis.feed, functionName: "latestAnswer" })) as bigint;
  const threshold = up ? (price * 102n) / 100n : (price * 98n) / 100n;
  const pushTo = up ? (price * 103n) / 100n : (price * 97n) / 100n;
  const nowS = BigInt(Math.floor(Date.now() / 1000));

  // 1. Open the market.
  const createHash = await uni.wallet.writeContract({
    address: hub,
    abi: abis.hub,
    functionName: "createMarket",
    args: [
      { chainId: 84532n, source: dep.base.benchFeed, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: up ? 2 : 4, threshold },
      nowS + 1800n,
      300_000_000n,
      delay,
      `bench #${i}: feed ${up ? ">=" : "<="} ${threshold}`,
    ],
    gas: 2_000_000n,
  });
  const createRcpt = await uni.pub.waitForTransactionReceipt({ hash: createHash });
  const id = decode(abis.hub, createRcpt.logs as Log[], "MarketCreated")!.marketId;
  const fromUni = createRcpt.blockNumber;

  // 2. Wait until Lasna has subscribed to this market's answer.
  const lasnaFrom = (await rnk.pub.getBlockNumber()) - 200n;
  const tracked = await waitFor(async () => {
    const t = (await rnk.pub.readContract({ address: dep.lasna.resolver, abi: abis.resolver, functionName: "tracked", args: [id] })) as unknown[];
    return Number(t[0]) === 1 ? true : undefined;
  }, 60_000, 500);
  if (!tracked) return { round: i, marketId: Number(id), error: "lasna did not track market in 60s" };

  // Pre-build the sniper's transaction so it fires with zero setup time.
  const [sNonce, fees] = await Promise.all([
    uni.pub.getTransactionCount({ address: sniper.address, blockTag: "pending" }),
    uni.pub.estimateFeesPerGas(),
  ]);

  // 3. The answer lands on Base.
  const tPushSent = now();
  const pushHash = await base.wallet.writeContract({ address: dep.base.benchFeed, abi: abis.feed, functionName: "push", args: [pushTo] });
  const pushRcpt = await base.pub.waitForTransactionReceipt({ hash: pushHash, pollingInterval: 100 });
  const tBaseSeen = now();

  // 4. Sniper fires the instant it sees the receipt.
  const snipeHash = await uni.sniper.writeContract({
    address: hub,
    abi: abis.hub,
    functionName: "buy",
    args: [id, up ? 0 : 1, SNIPE, 0n],
    nonce: sNonce,
    gas: 600_000n,
    maxFeePerGas: fees.maxFeePerGas! * 2n + parseGwei("0.01"),
    maxPriorityFeePerGas: (fees.maxPriorityFeePerGas ?? 0n) + parseGwei("0.01"),
  });
  const tSnipeSent = now();

  // 5. Watch for the market to close on Unichain.
  const resolved = await waitFor(async () => {
    const logs = await uni.pub.getContractEvents({ address: hub, abi: abis.hub, eventName: "MarketResolved", args: { marketId: id }, fromBlock: fromUni });
    return logs[0];
  }, 90_000, 200);
  const tResolvedSeen = now();
  const snipeRcpt = await uni.pub.waitForTransactionReceipt({ hash: snipeHash });

  // 6. The sniper's result.
  let snipe: Run = { tx: snipeHash, status: snipeRcpt.status, block: Number(snipeRcpt.blockNumber) };
  if (snipeRcpt.status === "success") {
    const trade = decode(abis.hub, snipeRcpt.logs as Log[], "Trade");
    const queued = decode(abis.hub, snipeRcpt.logs as Log[], "OrderQueued");
    if (trade) {
      snipe = { ...snipe, outcome: "filled", tokens: Number(trade.tokenAmount), cost: Number(SNIPE), lpLoss: Number(trade.tokenAmount - SNIPE) };
    } else if (queued) {
      const oid = queued.orderId;
      const execAt = Number(queued.executableAt) * 1000;
      if (Date.now() < execAt) await sleep(execAt - Date.now() + 1200);
      const settleHash = await uni.sniper.writeContract({ address: hub, abi: abis.hub, functionName: "settle", args: [oid], gas: 600_000n });
      const sr = await uni.pub.waitForTransactionReceipt({ hash: settleHash });
      const filled = decode(abis.hub, sr.logs as Log[], "OrderFilled");
      const refunded = decode(abis.hub, sr.logs as Log[], "OrderRefunded");
      snipe = filled
        ? { ...snipe, outcome: "filled", orderId: Number(oid), tokens: Number(filled.amountOut), cost: Number(SNIPE), lpLoss: Number(filled.amountOut - SNIPE), settleTx: settleHash }
        : { ...snipe, outcome: "refunded", orderId: Number(oid), reason: Number(refunded?.reason ?? 0), lpLoss: 0, settleTx: settleHash };
    }
  } else {
    snipe = { ...snipe, outcome: "reverted", lpLoss: 0 };
  }

  if (!resolved) return { round: i, marketId: Number(id), delay, error: "no MarketResolved in 90s", snipe };

  // 7. Find the reactive transaction on Lasna.
  const rq = await waitFor(async () => {
    const logs = await rnk.pub.getContractEvents({ address: dep.lasna.resolver, abi: abis.resolver, eventName: "ResolveRequested", args: { marketId: id }, fromBlock: lasnaFrom });
    return logs[0];
  }, 20_000, 500);

  const [baseTs, uniTs, lasnaTs, snipeTs] = await Promise.all([
    blockTs(base.pub, pushRcpt.blockNumber),
    blockTs(uni.pub, resolved.blockNumber!),
    rq ? blockTs(rnk.pub, rq.blockNumber!) : Promise.resolve(NaN),
    blockTs(uni.pub, snipeRcpt.blockNumber),
  ]);

  return {
    round: i,
    at: new Date().toISOString(),
    marketId: Number(id),
    delay,
    direction: up ? "up" : "down",
    txs: { origin: pushHash, reactive: rq?.transactionHash, callback: resolved.transactionHash, create: createHash },
    blocks: { origin: Number(pushRcpt.blockNumber), reactive: rq ? Number(rq.blockNumber) : null, callback: Number(resolved.blockNumber) },
    chainTs: { origin: baseTs, reactive: lasnaTs, callback: uniTs, snipe: snipeTs },
    latency: {
      chainOriginToReactiveS: lasnaTs - baseTs,
      chainReactiveToCallbackS: uniTs - lasnaTs,
      chainLoopS: uniTs - baseTs,
      wallLoopMs: tResolvedSeen - tBaseSeen,
      wallPushToReceiptMs: tBaseSeen - tPushSent,
      wallSniperSendMs: tSnipeSent - tBaseSeen,
    },
    snipe,
  };
}

async function main() {
  mkdirSync(RESULTS, { recursive: true });
  for (let i = 0; i < ROUNDS; i++) {
    try {
      const r = await round(i);
      appendFileSync(OUT, JSON.stringify(r, (_, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
      const l = r.latency as Record<string, number> | undefined;
      const s = r.snipe as Record<string, unknown> | undefined;
      console.log(
        `#${i} market ${r.marketId} delay=${r.delay}s loop=${l?.chainLoopS ?? "?"}s wall=${l?.wallLoopMs ?? "?"}ms sniper=${s?.outcome} lpLoss=${s?.lpLoss}`,
        r.error ?? "",
      );
    } catch (e) {
      console.error(`#${i} failed:`, (e as Error).message.split("\n")[0]);
      appendFileSync(OUT, JSON.stringify({ round: i, error: (e as Error).message.split("\n")[0] }) + "\n");
    }
    await sleep(2000);
  }
}

main();
