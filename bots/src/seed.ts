// One-time setup after deploy: fund the sniper account, set approvals, open showcase markets.
import { erc20Abi, keccak256, maxUint256, parseEther, toHex, type Hex } from "viem";
import { abis, base, dep, deployer, sniper, uni } from "./env";

const ANSWER_UPDATED = BigInt(keccak256(toHex("AnswerUpdated(int256,uint256,uint256)")));
const CHAINLINK_ETH_USD_PROXY_BASE_SEPOLIA = "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1" as Hex;

async function send(p: Promise<Hex>, label: string) {
  const hash = await p;
  const r = await uni.pub.waitForTransactionReceipt({ hash });
  console.log(`${label}: ${r.status} ${hash}`);
  return r;
}

async function main() {
  const hub = dep.unichain.hub;
  const usd = dep.unichain.tusd;

  // Sniper gets gas + collateral on Unichain.
  const sBal = await uni.pub.getBalance({ address: sniper.address });
  if (sBal < parseEther("0.004")) {
    await send(uni.wallet.sendTransaction({ to: sniper.address, value: parseEther("0.008") }), "fund sniper ETH");
  }
  await send(
    uni.wallet.writeContract({ address: usd, abi: erc20Abi, functionName: "transfer", args: [sniper.address, 50_000_000_000n] }),
    "fund sniper tUSD",
  );
  for (const [w, who] of [[uni.wallet, "deployer"], [uni.sniper, "sniper"]] as const) {
    await send(w.writeContract({ address: usd, abi: erc20Abi, functionName: "approve", args: [hub, maxUint256] }), `${who} approve tUSD`);
    await send(
      w.writeContract({ address: dep.unichain.ctf, abi: abis.ctf, functionName: "setApprovalForAll", args: [hub, true] }),
      `${who} approve CTF`,
    );
  }

  const nowS = BigInt(Math.floor(Date.now() / 1000));
  const price = (await base.pub.readContract({ address: dep.base.demoFeed, abi: abis.feed, functionName: "latestAnswer" })) as bigint;

  // Showcase 1: demo feed, judges can fire the answer from the app.
  const target = ((price * 105n) / 100n / 100_000_000n) * 100_000_000n;
  await send(
    uni.wallet.writeContract({
      address: hub,
      abi: abis.hub,
      functionName: "createMarket",
      args: [
        { chainId: 84532n, source: dep.base.demoFeed, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: 2, threshold: target },
        nowS + 3n * 86400n,
        1_000_000_000n,
        5,
        `Will the demo ETH/USD feed on Base print $${Number(target / 100_000_000n).toLocaleString()} or more in the next 3 days?`,
      ],
    }),
    "market: demo feed",
  );

  // Showcase 2: the real Chainlink ETH/USD aggregator on Base Sepolia.
  try {
    const agg = (await base.pub.readContract({
      address: CHAINLINK_ETH_USD_PROXY_BASE_SEPOLIA,
      abi: [{ type: "function", name: "aggregator", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }],
      functionName: "aggregator",
    })) as Hex;
    const live = (await base.pub.readContract({
      address: CHAINLINK_ETH_USD_PROXY_BASE_SEPOLIA,
      abi: [{ type: "function", name: "latestAnswer", inputs: [], outputs: [{ type: "int256" }], stateMutability: "view" }],
      functionName: "latestAnswer",
    })) as bigint;
    const up = ((live * 103n) / 100n / 100_000_000n) * 100_000_000n;
    await send(
      uni.wallet.writeContract({
        address: hub,
        abi: abis.hub,
        functionName: "createMarket",
        args: [
          { chainId: 84532n, source: agg, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: 2, threshold: up },
          nowS + 4n * 86400n,
          1_000_000_000n,
          5,
          `Will Chainlink ETH/USD on Base Sepolia print $${Number(up / 100_000_000n).toLocaleString()} or more within 4 days?`,
        ],
      }),
      `market: Chainlink aggregator ${agg}`,
    );
  } catch (e) {
    console.log("Chainlink market skipped:", (e as Error).message.split("\n")[0]);
  }
  console.log("deployer", deployer.address, "sniper", sniper.address);
}

main();
