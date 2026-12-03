<p align="center">
  <a href="https://lastcall-pink.vercel.app"><img src="docs/logo.svg" alt="Lastcall" width="88"></a>
</p>

<h1 align="center">Lastcall</h1>

<h4 align="center">Prediction markets that close the second the answer is on-chain.</h4>

<p align="center">
  <a href="https://reactive.network"><img src="https://img.shields.io/badge/Reactive_Network-Omni-ff5a1f?style=flat-square" alt="Reactive Network Omni"></a>
  <img src="https://img.shields.io/badge/track-Every_Second_Counts-1c1e1c?style=flat-square" alt="Track">
  <a href="JUDGE.md"><img src="https://img.shields.io/badge/live_loops-40%2F40-4ade80?style=flat-square" alt="40 of 40 live loops"></a>
  <a href="JUDGE.md"><img src="https://img.shields.io/badge/median_close-2_s-ff5a1f?style=flat-square" alt="Median close 2 s"></a>
  <a href="https://github.com/codeswithroh/lastcall/actions/workflows/ci.yml"><img src="https://github.com/codeswithroh/lastcall/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/tests-65_passing-4ade80?style=flat-square" alt="65 tests passing">
  <a href="packages/sdk"><img src="https://img.shields.io/badge/SDK_+_MCP-TypeScript-8b6cff?style=flat-square" alt="SDK and MCP server"></a>
  <img src="https://img.shields.io/badge/testnet-Base_·_Lasna_·_Unichain-3b7bff?style=flat-square" alt="Testnets">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-a4a8a5?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://lastcall-pink.vercel.app"><b>Live app</b></a> •
  <a href="#the-problem">Problem</a> •
  <a href="#key-features">Features</a> •
  <a href="#how-it-works">How it works</a> •
  <a href="#proof">Proof</a> •
  <a href="#try-it-in-two-minutes">Try it</a> •
  <a href="#build-on-it">SDK & MCP</a> •
  <a href="#run-it-locally">Run locally</a> •
  <a href="#repository">Repository</a> •
  <a href="#license">License</a>
</p>

<p align="center">
  <a href="https://lastcall-pink.vercel.app"><img src="docs/screens/hero.gif" alt="Lastcall landing page" width="100%"></a>
</p>

A Lastcall market resolves on an event that already happens on-chain, like a Chainlink price print, a governor vote or a vault deposit.

1. A Reactive contract on **Lasna** watches that event on **Base Sepolia**.
2. When the event fires, one callback stops trading on **Unichain Sepolia** and reports the payout to the **Gnosis Conditional Tokens Framework**, the CTF that Polymarket settles on.
3. Nothing off-chain is involved: no keeper bot and no admin key.

Every order waits a few seconds before it fills, and is refunded if the answer arrives first. On Omni's ~1 s blocks the whole loop takes about 2 s, so a 5 s wait is enough to stop a bot that trades after the answer, and short enough that honest traders barely notice.

## The problem

A prediction market stays open after its answer already exists somewhere on-chain. Whoever sees the answer first buys the winning side at the old price, and the pool's LPs pay for it.

We measured this with one sniper bot running against both kinds of market:

| | Instant market | Lastcall market (5 s delay) |
|---|---|---|
| Sniper buys the winning side right after the answer | 20/20 filled | **20/20 refunded** |
| Taken from LPs | **822.41 tUSD** | **0.00 tUSD** |

The usual fixes are worse in other ways:

| Approach | What goes wrong |
|---|---|
| Optimistic oracle | Hours to days before payout. The market sits open or frozen meanwhile |
| Resolver bot | A server to keep alive, and one key that can settle every market |
| Bridge or messaging | Someone still has to notice the event and send the message |
| **Reactive (Lastcall)** | Subscribes to the event, checks the rule in `react()`, closes the market in one callback |

## Key features

- **Any on-chain event is an answer.** A market names a chain, a contract, an event, one field (a topic or a data word), a comparison and a threshold. Chainlink's `AnswerUpdated` works as-is.
- **Runtime subscriptions.** When a market opens, the resolver calls `SYSTEM.subscribe()` from inside `react()`. Markets on the same event share one subscription.
- **Anti-sniping order delay.** Buys and sells queue for `orderDelay` seconds. If the answer lands first, the order is refunded. Matured orders settle in FIFO order on the next trade.
- **Deadlines without a bot.** Reactive's own Cron resolves NO after the deadline plus 20 s.
- **Receipts and retries.** The hub's `MarketResolved` event is the receipt. A close that isn't acknowledged within 45 s is sent again, up to 4 times, and the hub ignores duplicates.
- **A cheap clock.** A slow Cron tick (about every 17 min) is always on. The 10 s tick turns on only near deadlines or while a close waits for its receipt. That cut idle cost from ~120 to ~1.2 lREACT a day.
- **Standard payouts.** Positions are Gnosis CTF ERC-1155 tokens, so winners redeem with `redeemPositions` the same way as on any CTF market.
- **Autopilot: rounds with no server.** A second reactive contract opens rolling rounds (12 hours on testnet, to save fuel) on the real Chainlink ETH/USD feed on Base Sepolia. When a round closes, it takes the next print, asks a maker contract on Unichain to open a new round 0.5% above or below it, and unsubscribes until it needs a price again.
- **Verify any close in the browser.** Each resolved market links to a page that fetches the original Base log, re-runs the market's rule in JS and checks every field, the hub's receipt and the CTF payout. NO closes get a block-by-block scan for a missed answer.
- **Reactive Observatory.** One page charts every loop the network ran for Lastcall, from chain data only: close time per market, p50/p99 by day, what the resolver is subscribed to, when the 10 s Cron was on, lREACT burn and runway, and every resolve request with its receipt.
- **Portfolio.** CTF positions marked at the pool price, queued orders with a countdown and Settle, Sell, and one-click Redeem. Add `?address=0x…` to view any wallet read-only.
- **Liquidity.** Add or remove liquidity on any market, see your pool share and the 2% fees it earned, and the YES price after every fill.
- **Live activity.** Trades, queued, filled and refunded orders, and closes stream onto Overview and every market page. A market's page shows the late order that got refunded next to the close that beat it.
- **Replay theater.** Any closed market plays back block by block on three lanes (Base, Lasna, Unichain), from chain data: the answer log, `react()`, the callback, and the sniper's order arriving and getting refunded. Play, 0.25×, scrub, and share a link to one moment.
- **SDK.** [`@lastcall/sdk`](packages/sdk) wraps the hub in a typed viem client: list, quote, buy, sell, settle, redeem, open markets with `priceAbove(feed, 4000)` or `eventSeen(contract, "ProposalExecuted(uint256)")`, stream events, and `explainResolution(id)`.
- **MCP server.** [`lastcall-mcp`](packages/mcp) lets an AI agent list markets, quote, and verify any close. With a testnet key it can also open markets and trade, capped per call.
- **Embeds.** `/embed/:id` is a live market card for any page. Every market shows its snippet.
- **A dashboard you can test with.** Race lab pushes a price feed across a market's line and times every leg live. Proof lists every benchmark round with links to all three transactions.

## Screens

<table>
  <tr>
    <td width="50%"><img src="docs/screens/overview.png" alt="Overview"><br><b>Overview.</b> Autopilot rounds, close time for every round, sniper outcomes, open markets.</td>
    <td width="50%"><img src="docs/screens/market.png" alt="Market"><br><b>Market.</b> Live feed vs the market's line, odds, trade ticket with a live quote.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/race.png" alt="Race lab"><br><b>Race lab.</b> Fire an answer on Base and time the close on Unichain.</td>
    <td width="50%"><img src="docs/screens/proof.png" alt="Proof"><br><b>Proof.</b> 40 live rounds, every transaction linked.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/autopilot.png" alt="Autopilot"><br><b>Autopilot.</b> Chainlink ETH/USD against every round's line, live and closed.</td>
    <td width="50%"><img src="docs/screens/verify.png" alt="Verify"><br><b>Verify.</b> A closed market re-checked against the raw Base log, 9 of 9 checks.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/markets.png" alt="Markets"><br><b>Markets.</b> Odds, rule, delay and countdown on every card.</td>
    <td width="50%"><img src="docs/screens/create.png" alt="New market"><br><b>New market.</b> Four steps with a live preview. The delay slider marks the slowest measured close.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/observatory.png" alt="Observatory"><br><b>Observatory.</b> 75 loops measured from chain data, network health, what the resolver listens to.</td>
    <td width="50%"><img src="docs/screens/portfolio.png" alt="Portfolio"><br><b>Portfolio.</b> The benchmark sniper's wallet: 20 closed rounds, 911 tUSD to redeem.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/replay.png" alt="Replay"><br><b>Replay.</b> Market #12 at +2.1 s: the answer on Base, <code>react()</code> on Lasna, the close on Unichain, and order #3 about to be refunded.</td>
    <td width="50%"><img src="docs/screens/docs.png" alt="Docs"><br><b>Docs.</b> The close loop, SDK, MCP tools, rule format, embeds and every contract.</td>
  </tr>
</table>

## How it works

<p align="center"><img src="docs/architecture.svg" alt="Architecture: Base Sepolia origin, Reactive Lasna resolver and Autopilot, Unichain Sepolia hub, CTF and maker, and the web app, SDK, MCP server and embeds built on top" width="100%"></p>

```mermaid
sequenceDiagram
    autonumber
    participant T as Trader
    participant H as LastcallHub<br/>(Unichain Sepolia)
    participant R as LastcallResolver<br/>(Reactive Lasna)
    participant F as Price feed<br/>(Base Sepolia)
    T->>H: createMarket(rule, deadline, liquidity, delay)
    H-->>R: MarketCreated
    R->>R: SYSTEM.subscribe(rule's event)
    T->>H: buy YES (queued for 5 s)
    F-->>R: AnswerUpdated(4,100)
    R->>R: react(): does the rule hold?
    R->>H: callback resolve(YES, origin tx, log index)
    H->>H: stop trading, refund queued orders, CTF.reportPayouts
    H-->>R: MarketResolved (receipt)
    Note over R,H: No answer by the deadline: Cron resolves NO.<br/>No receipt in 45 s: the resolver sends the close again.
```

1. **Open.** `createMarket` on the hub sets the rule, prepares a CTF condition with the hub as oracle, and seeds a constant-product pool over YES/NO.
2. **Subscribe.** The resolver sees `MarketCreated` and subscribes to that market's event at runtime.
3. **Trade.** Orders queue for the market's delay, then fill at the pool price.
4. **Answer.** The first matching log before the deadline makes the resolver request `resolve(YES)`. The request carries the origin tx hash, log index and block, so anyone can check it later.
5. **No answer.** Cron resolves NO after the deadline plus 20 s of grace.
6. **Redeem.** Winners call `redeemPositions` on the CTF.

**Autopilot.** `LastcallAutopilot` on Lasna watches the hub for its own rounds (`MarketCreated` filtered on the maker as creator) and for `MarketResolved`. When a round closes, or a Cron tick finds fewer than 2 open, it subscribes to Chainlink `AnswerUpdated` on Base, takes the next print and sends `openRound(price, side)` to `AutopilotMaker` on Unichain, which seeds the new market with 200 tUSD and recycles finished rounds' liquidity. The resolver then closes the round like any other market.

## Proof

40 live rounds on Base Sepolia → Lasna → Unichain Sepolia, 0 failures. Every number below comes from block timestamps. [JUDGE.md](JUDGE.md) is generated from chain data and lists every transaction.

| Metric | Result |
|---|---|
| Answer on Base → market closed on Unichain | **p50 2 s**, p90 3 s, p99 3 s |
| Same, wall clock seen by the bot | p50 3.38 s |
| Sniper on instant markets | 20/20 filled, LPs lost 822.41 tUSD |
| Sniper on Lastcall markets | 20/20 refunded, LPs lost 0.00 tUSD |
| Sniper reaction time | sends a median 331 ms after seeing the Base receipt |

The order delay has to outlast the slowest close. Measured p99 is 3 s, so 5 s is enough. On Reactive's previous ~7 s blocks the same loop would need a delay of roughly 12 s.

An earlier deployment (v1, 42 rounds, 863.53 vs 0.00 tUSD) is kept in [`results/JUDGE-v1.md`](results/JUDGE-v1.md). v2 replaced it after we measured the resolver's idle cost.

### Deployed contracts

| Contract | Chain | Address |
|---|---|---|
| LastcallResolver (reactive) | Reactive Lasna | [`0xe7EB…504B`](https://lasna.reactscan.net/address/0xe7EB5fBc393c49162f2Bc4a0dE14622AE622504B) |
| LastcallHub (callback, CTF oracle) | Unichain Sepolia | [`0x4814…A524`](https://sepolia.uniscan.xyz/address/0x4814c84150eF734AC9d2Df3567001811F7EaA524) |
| ConditionalTokens (Gnosis, unmodified) | Unichain Sepolia | [`0x1eCE…8471`](https://sepolia.uniscan.xyz/address/0x1eCE5c961BB5E6Ba7CAFce0C5Dea8F5FDD158471) |
| TestUSD (collateral, 1,000/h faucet) | Unichain Sepolia | [`0xee1a…C630`](https://sepolia.uniscan.xyz/address/0xee1a5B5cacDb700e05f37e4B3ee70aEedA3aC630) |
| DemoFeed (emits Chainlink `AnswerUpdated`) | Base Sepolia | [`0xee1a…C630`](https://sepolia.basescan.org/address/0xee1a5B5cacDb700e05f37e4B3ee70aEedA3aC630) |
| LastcallAutopilot (reactive, opens rounds) | Reactive Lasna | [`0x1Fe0…b563`](https://lasna.reactscan.net/address/0x1Fe06D3D41c3c9C172580d91742949B0D718b563) |
| AutopilotMaker (callback, seeds rounds) | Unichain Sepolia | [`0x773E…6D2F`](https://sepolia.uniscan.xyz/address/0x773Ece73f55aE23a0789cD0BE432f9Cd84146D2F) |
| Chainlink ETH/USD aggregator (real) | Base Sepolia | [`0xa24A…e7a3`](https://sepolia.basescan.org/address/0xa24A68DD788e1D7eb4CA517765CFb2b7e217e7a3) |

## Try it in two minutes

No install needed. You need a browser wallet with a little Base Sepolia ETH.

1. Open **[lastcall-pink.vercel.app/app/race](https://lastcall-pink.vercel.app/app/race)** and connect your wallet.
2. Pick a market and press **Push the price across**. The clock starts when your Base transaction lands.
3. Watch the three nodes light up: answer on Base, `react()` on Lasna, market closed on Unichain. Each leg links to its transaction.
4. To trade, open any market. Your first order claims 1,000 tUSD from the faucet, and the ticket shows the 5 s delay before it fills.

## Build on it

**SDK** ([packages/sdk](packages/sdk)). Not on npm; install from GitHub:

```bash
pnpm add "github:codeswithroh/lastcall#main&path:/packages/sdk" viem
```

```ts
import { createLastcall, priceAbove, TESTNET } from "@lastcall/sdk";

const lc = createLastcall({ wallet });            // wallet is optional for reads
const { id } = await lc.createMarket({
  spec: priceAbove(TESTNET.base.chainlinkEthUsd, 4000),
  deadline: new Date(Date.now() + 6 * 3600_000),
  liquidity: 200,
  orderDelay: 5,
  question: "Will ETH/USD on Base Sepolia print above $4,000 in 6 hours?",
});
const r = await lc.buy(id, "YES", 10);           // queued for 5 s
lc.watch((e) => console.log(e.type), { marketId: id });
const check = await lc.explainResolution(12);     // { verdict: "verified", checks: [...] }
```

**MCP server** ([packages/mcp](packages/mcp)). Read-only by default:

```bash
claude mcp add lastcall -- bun /absolute/path/to/lastcall/packages/mcp/src/index.ts
```

Tools: `list_markets`, `get_market`, `quote`, `explain_resolution`. With `-e LASTCALL_PRIVATE_KEY=0x…` (testnet key) it adds `create_market`, `buy` and `settle_order`, each capped by `LASTCALL_MAX_TUSD`. Ask it "How did market 12 close? Check it against the chain."

**Embed** any market:

```html
<iframe src="https://lastcall-pink.vercel.app/embed/92" width="380" height="200" style="border:0;border-radius:16px"></iframe>
```

## Run it locally

Requirements: [Foundry](https://book.getfoundry.sh), [Bun](https://bun.sh), and a testnet-only key funded with Base and Unichain Sepolia ETH.

```bash
git clone --recursive https://github.com/codeswithroh/lastcall && cd lastcall
cp .env.example .env                       # add PRIVATE_KEY
```

```bash
cd contracts && forge test                 # 44 tests: unit, fuzz, invariants
```

```bash
scripts/deploy.sh                          # buys lREACT, deploys to 3 chains, wires them up
```

```bash
cd bots && bun install && bun src/seed.ts && bun src/bench.ts 40   # live benchmark
```

```bash
cd web && bun install && bun scripts/sync.ts && bun run dev        # dashboard on :5173
```

```bash
cd packages/sdk && bun install && bun test   # 14 tests, live reads + dry-run writes
cd ../mcp && bun install && bun test         # 7 tests, real server over stdio
```

## Repository

| Path | What |
|---|---|
| [`contracts/src/reactive/LastcallResolver.sol`](contracts/src/reactive/LastcallResolver.sol) | Reactive contract: runtime subscriptions, rule checks, Cron deadlines, receipts and retries |
| [`contracts/src/unichain/LastcallHub.sol`](contracts/src/unichain/LastcallHub.sol) | Markets, delayed order book over a CPMM, CTF oracle, Reactive callback |
| [`contracts/src/reactive/LastcallAutopilot.sol`](contracts/src/reactive/LastcallAutopilot.sol) | Reactive contract that opens rolling Chainlink rounds, following the feed only while it needs a price |
| [`contracts/src/unichain/AutopilotMaker.sol`](contracts/src/unichain/AutopilotMaker.sol) | Callback that opens each round, writes its question and recycles finished rounds |
| [`contracts/src/shared/Predicate.sol`](contracts/src/shared/Predicate.sol) | How a market reads its answer from one log |
| [`contracts/src/base/DemoFeed.sol`](contracts/src/base/DemoFeed.sol) | Price feed that emits Chainlink's exact `AnswerUpdated` event |
| [`contracts/src/ctf/CTF.sol`](contracts/src/ctf/CTF.sol) | Gnosis Conditional Tokens, upstream and unmodified (solc 0.5.17) |
| [`contracts/test/Lastcall.t.sol`](contracts/test/Lastcall.t.sol) | 26 tests incl. fuzzing; replays the loop with a mock system contract |
| [`contracts/test/Autopilot.t.sol`](contracts/test/Autopilot.t.sol) | 14 tests: the Autopilot loop end to end, caps, pause, callback gas |
| [`contracts/test/HubInvariant.t.sol`](contracts/test/HubInvariant.t.sol) | Invariants over 25,600 random calls: hub stays solvent, each market resolves once, refunds never exceed deposits |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | CI: forge test with submodules, gas snapshot, web build, SDK and MCP tests, Slither report |
| [`bots/src/bench.ts`](bots/src/bench.ts) | Live benchmark: fire answers, race a sniper, record every tx |
| [`bots/src/judge.ts`](bots/src/judge.ts) | Generates JUDGE.md from chain data |
| [`packages/sdk/`](packages/sdk) | `@lastcall/sdk`: typed viem client, spec builders, event stream, `explainResolution` |
| [`packages/mcp/`](packages/mcp) | `lastcall-mcp`: MCP server for AI agents (stdio) |
| [`web/`](web/) | Landing page and dashboard (Vite, React, viem). Reads chain data directly, no backend |
| [`web/src/lib/verify.ts`](web/src/lib/verify.ts) | In-browser re-check of a closed market against Base, Lasna and Unichain |
| [`web/src/lib/observatory.ts`](web/src/lib/observatory.ts) | Observatory data: resolver logs and balance history on Lasna, loop times from Base and Unichain |
| [`web/src/lib/replay.ts`](web/src/lib/replay.ts) | Replay data: one close rebuilt from Base, Lasna and Unichain blocks and logs |
| [`web/src/lib/activity.ts`](web/src/lib/activity.ts) | Activity feed: one shared poller over hub events in 999-block windows |

## Limits

- Testnet prototype: test tokens, a demo feed anyone can move (up to 30% per push), and unaudited contracts.
- A rule reads one field of one event. A ratio, such as a price from AMM reserves, needs a contract that emits the derived value.
- An answer that lands within 20 s after the deadline can still resolve YES if it reaches Reactive first. Trading has already stopped by then.
- `topic1 = 0` means "any", so a rule can't filter on a literal zero topic.
- Every event delivered to a reactive contract costs lREACT. On Dec 2 the resolver burned 24.7 lREACT a day: about two thirds went to the 10 s Cron, which runs for the last 20 minutes before each deadline (1,053 ticks that day, mostly for 2-hour Autopilot rounds), and the rest to Chainlink prints and the slow Cron. Autopilot rounds now last 12 hours, one at a time. The Observatory shows the live figure.
- On Dec 3 the burn rose again, to about 25 lREACT a day from 05:00 UTC, with no deadline near and only ~5 Chainlink prints an hour. Lasna billed the resolver 0.0156 lREACT about 75 times an hour instead of ~9. The cause isn't visible through the public RPC yet.
- The resolver never unsubscribes from a source once its markets close. Adding that needs a new resolver, and the hub accepts callbacks from one fixed resolver address, so it would also mean a new hub and new market ids.

## Built with

[Reactive Network](https://reactive.network) ([`reactive-lib`](https://github.com/Reactive-Network/reactive-lib)) · [Gnosis Conditional Tokens](https://github.com/gnosis/conditional-tokens-contracts) · [OpenZeppelin](https://github.com/OpenZeppelin/openzeppelin-contracts) · [Foundry](https://github.com/foundry-rs/foundry) · [viem](https://viem.sh) · [Vite](https://vite.dev) + [React](https://react.dev)

Built during the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon/detail).

## License

[MIT](LICENSE). The Gnosis Conditional Tokens contracts under `contracts/lib/conditional-tokens` keep their own LGPL-3.0 license.
