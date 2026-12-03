# @lastcall/sdk

TypeScript client for [Lastcall](https://lastcall-pink.vercel.app) markets on Unichain Sepolia, built on viem. Read markets, quote, trade, open markets on any event, stream hub events, and re-check any close against raw Base, Lasna and Unichain data.

## Install

Not on npm. Install from GitHub:

```bash
pnpm add "github:codeswithroh/lastcall#main&path:/packages/sdk" viem
```

or clone and link it:

```bash
git clone https://github.com/codeswithroh/lastcall && bun add ./lastcall/packages/sdk viem
```

## Read and quote

```ts
import { createLastcall } from "@lastcall/sdk";

const lc = createLastcall();
const [m] = await lc.listMarkets({ limit: 1, status: "Open", questions: true });
console.log(m.question, m.yesPrice);              // "Will Chainlink ETH/USD ...", 0.52

const q = await lc.quoteBuy(m.id, "YES", 25);     // 25 tUSD
console.log(q.shares, q.avgPrice);
```

## Open a market on any event

```ts
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { createLastcall, priceAbove, eventSeen, TESTNET } from "@lastcall/sdk";

const wallet = createWalletClient({ account: privateKeyToAccount(KEY), chain: unichainSepolia, transport: http() });
const lc = createLastcall({ wallet });

await lc.faucet(); // 1,000 test tUSD, once an hour

const { id } = await lc.createMarket({
  spec: priceAbove(TESTNET.base.chainlinkEthUsd, 4000),  // Chainlink ETH/USD prints > $4,000
  deadline: new Date(Date.now() + 6 * 3600_000),
  liquidity: 200,       // tUSD, split 50/50
  orderDelay: 5,        // seconds every order waits
  question: "Will ETH/USD on Base Sepolia print above $4,000 in the next 6 hours?",
});
```

The resolver on Reactive Lasna picks the market up from `MarketCreated` and subscribes to the event. No other setup.

Spec builders:

| Builder | YES when |
|---|---|
| `priceAbove(feed, usd, { inclusive? })` | a Chainlink-style `AnswerUpdated` prints above `usd` |
| `priceBelow(feed, usd, { inclusive? })` | it prints below `usd` |
| `eventSeen(contract, "ProposalExecuted(uint256)", { topic1? })` | the contract emits the event (optionally with one topic1) |
| `fieldIs(contract, sig, field, "gte", threshold)` | topic 1..3 or data word `field - 4` compares true |

## Trade

```ts
const r = await lc.buy(id, "YES", 10);   // approves tUSD on first use
if (r.queued) {
  // every order waits the market's orderDelay; if the answer lands first it is refunded
  await new Promise((ok) => setTimeout(ok, r.executableAt * 1000 - Date.now() + 1500));
  await lc.settle(r.orderId);            // { filled: true } or { refundReason: "answer landed first" }
}
await lc.sell(id, "YES", 5);
await lc.redeem(id);                      // after the market resolves
```

## Watch

```ts
const stop = lc.watch((e) => console.log(e.type, e.marketId), { marketId: 92 });
```

Reads in 999-block windows, the Unichain public RPC limit.

## Verify a close

```ts
const e = await lc.explainResolution(12);
// { verdict: "verified", checks: [{ label: "Rule holds", ok: true, got: "$3,706.47", want: "≥ $3,670.48" }, ...] }
```

Checks the origin log on Base (contract, topic0, topic1, field vs threshold, time vs deadline), the `ResolveRequested` on Lasna, the hub's `MarketResolved` and the CTF payout vector. For NO closes, `{ scan: true }` also reads every Base block between open and deadline to show no matching log existed.

## Examples and tests

```bash
bun examples/quickstart.ts
bun examples/watch.ts 92
LASTCALL_PRIVATE_KEY=0x... bun examples/trade.ts 92 YES 10
bun test   # 14 tests: spec encoding, predicate mirror, live reads, dry-run writes
```

MIT.
