// Opens long-running demo-feed markets around the current price for the Race lab.
import { keccak256, toHex } from "viem";
import { abis, base, dep, uni } from "./env";

const ANSWER_UPDATED = BigInt(keccak256(toHex("AnswerUpdated(int256,uint256,uint256)")));
const price = (await base.pub.readContract({ address: dep.base.demoFeed, abi: abis.feed, functionName: "latestAnswer" })) as bigint;
const nowS = BigInt(Math.floor(Date.now() / 1000));
const usd = (x: bigint) => "$" + Number(x / 100_000_000n).toLocaleString("en-US");

const plans = [
  { pct: 104n, op: 2, days: 7n, text: (t: bigint) => `Will the demo ETH/USD feed on Base print ${usd(t)} or more this week?` },
  { pct: 110n, op: 2, days: 7n, text: (t: bigint) => `Will the demo ETH/USD feed on Base hit ${usd(t)} before next Tuesday?` },
  { pct: 95n, op: 4, days: 7n, text: (t: bigint) => `Will the demo ETH/USD feed on Base drop to ${usd(t)} or less this week?` },
  { pct: 90n, op: 4, days: 10n, text: (t: bigint) => `Will the demo ETH/USD feed on Base fall to ${usd(t)} within 10 days?` },
];

for (const p of plans.filter((_, i) => !process.argv[2] || process.argv[2].split(",").includes(String(i)))) {
  const t = ((price * p.pct) / 100n / 100_000_000n) * 100_000_000n;
  const h = await uni.wallet.writeContract({
    address: dep.unichain.hub,
    abi: abis.hub,
    functionName: "createMarket",
    args: [
      { chainId: 84532n, source: dep.base.demoFeed, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: p.op, threshold: t },
      nowS + p.days * 86400n,
      1_000_000_000n,
      5,
      p.text(t),
    ],
    gas: 2_000_000n,
  });
  console.log(h);
  const r = await uni.pub.waitForTransactionReceipt({ hash: h });
  console.log(r.status, p.text(t));
}
console.log("current price", usd(price));
